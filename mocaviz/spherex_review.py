"""Stateless, file-free SPHEREx autotype and visual review endpoints.

Credentials are supplied per request only. Never use mocaviz's cached engines,
dotenv defaults, disk caches, local pipeline imports, or server-side plotting.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import math
import sys
import time
from contextlib import contextmanager
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

# Also covers lazy imports triggered by the first request in a fresh worker.
sys.dont_write_bytecode = True

import numpy as np
import pandas as pd
import pymysql
from mocaviz import moca_session
from flask import Blueprint, Response, jsonify, request, send_from_directory
from werkzeug.exceptions import HTTPException

from . import spectrum_quality as quality
from . import spherex_queue_metrics as metrics
from . import spherex_morphology as morphology
from .spherex_cnn_metadata import parse_comments, probability

from .spherex_autotype_core import (
    DEFAULT_OPTIONS, FIT_VERSION, _build_autotype_spectral_type_db_values, fit_spectrum,
)
from .spherex_fit import is_native_cube, spectrum_fit
from . import spherex_posterior as posterior
from .spherex_reddening import VERSION as REDDENING_VERSION
from .spherex_native_fit import VERSION as NATIVE_FIT_VERSION, SELECTION_VERSION

review = Blueprint("spherex_review", __name__)
STATIC = Path(__file__).resolve().parent / "static"
PRIVATE_DB = "mocadb_private_tables"
LANES = {
    "spiff": {
        "label": "SPIFF", "pack": 55, "table": "pcat_spherex_visual_vetting",
        "method": "spherex_autotype", "methods": ("spherex_autotype",),
    },
    "spiffstacker": {
        "label": "SPIFFStacker", "pack": 62, "table": "pcat_spherex_spiffstacker_visual_vetting",
        "method": "spiff_stacker_autotype", "methods": ("spiff_stacker_autotype",),
    },
    "sublimeaperture": {
        "label": "SUBLIMEaperture", "pack": 76, "table": "pcat_spherex_sublimeaperture_visual_vetting",
        "method": "sublimeaperture_autotype",
        "methods": ("sublimeaperture_autotype", "spherex_sublimeap_autotype"),
    },
}
CLASSIFICATIONS = [
    ("bad", "0"), ("good", "1"), ("good_candidate", "2"), ("peculiar_ucd", "3"),
    ("contaminated_ucd", "4"), ("incomplete_but_promising", "5"), ("unclear", "6"),
    ("good_plus_star", "7"), ("good_reddened", "8"), ("weird", "9"),
    ("galaxy", "g"), ("halo", "h"), ("reddened", "r"), ("snr", "s"),
    ("scatter", "c"), ("star", "t"), ("giant", "i"), ("early", "e"),
    ("late_M", "m"),
]
VIABLE_OTHER_LANE = (
    "good", "good_candidate", "peculiar_ucd", "contaminated_ucd",
    "incomplete_but_promising", "good_plus_star", "good_reddened", "weird", "late_M",
)
USABLE = set(VIABLE_OTHER_LANE)
NONPHOTOMETRIC_CLASSES = {"good", "peculiar_ucd", "contaminated_ucd", "good_reddened", "good_plus_star"}
PHOTOMETRIC_CLASSES = {"good_candidate", "incomplete_but_promising", "weird"}
WRITE_POLICY_VERSION = 2
SPECTRUM_REVIEWS = "pcat_spherex_spectrum_reviews"
SPT_FIELDS = (
    "moca_oid", "moca_specid", "moca_instid", "spectral_type", "complete_spectral_type",
    "spectral_type_number", "spectral_type_unc", "spectral_class", "quality_flag",
    "photometric_estimate", "simple_spectral_type", "wavelength_regime", "mission_name",
    "origin", "calculation_method", "suffix", "gravity_class", "ignored", "is_public",
    "rls", "comments",
)
QUEUE_FILTER_VERSION = 29
SUBLIME3C_SELECTION_PREFIX = "AUTO_SELECTION_PASS[native_nir_snr22_v1];"
SUBLIME3C_STRONG_T_PREFIX = "AUTO_SELECTION_PASS[native_nir_strongT_v1];"


def cube_pass_clause(column):
    prefixes = (SUBLIME3C_STRONG_T_PREFIX, SUBLIME3C_SELECTION_PREFIX)
    clause = " OR ".join(f"LEFT({column},%s)=%s" for _ in prefixes)
    return "(" + clause + ")", [value for p in prefixes for value in (len(p), p)]
ADOPTED_SPT_COLUMNS = {"private": "adopted", "public": "public_adopted"}
REVIEW_SAMPLES = {
    "sublime3c": "pcat_sublime_candidates_v3c",
    "sublime4": "pcat_sublime_candidates_v4",
    "sublime2": "pcat_sublime_candidates_v2",
    "sublime1": "pcat_sublime_candidates",
    "catwiseredmovers": "pcat_catwise2020_red_movers",
}
SNR_WAVELENGTH_RANGES = {"all": None, "1-5": (1, 5), "1-2.5": (1, 2.5),
                         "2-3": (2, 3), "2.5-4": (2.5, 4), "4-5": (4, 5)}
MISSING_VETTING_MODES = {"all", "lane", "spiff", "spiffstacker", "either", "both", "viable_elsewhere"}
MAX_BODY = 256 * 1024


class ReviewError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def clean(value):
    if isinstance(value, dict):
        return {str(k): clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, np.ndarray)):
        return [clean(v) for v in value]
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, (Decimal, np.floating)):
        value = float(value)
    if isinstance(value, np.integer):
        return int(value)
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if isinstance(value, np.bool_):
        return bool(value)
    return value


def canonical(value):
    return json.dumps(clean(value), sort_keys=True, separators=(",", ":"), allow_nan=False)


def fingerprint(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def integer(value, name, low=1, high=2**53 - 1):
    if isinstance(value, bool):
        raise ReviewError(f"{name} must be an integer.")
    try:
        number = float(value)
        if not math.isfinite(number) or not number.is_integer() or not low <= number <= high:
            raise ValueError()
        return int(number)
    except (TypeError, ValueError, OverflowError):
        raise ReviewError(f"{name} must be an integer between {low} and {high}.") from None


def boolean(value, default=False):
    if value is None:
        return default
    if value in (True, 1, "1", "true"):
        return True
    if value in (False, 0, "0", "false"):
        return False
    raise ReviewError("Boolean options must be true or false.")


def bounded_float(value, name, low, high):
    try:
        if isinstance(value, bool):
            raise ValueError()
        number = float(value)
        if not math.isfinite(number) or not low <= number <= high:
            raise ValueError()
        return number
    except (TypeError, ValueError):
        raise ReviewError(f"{name} must be between {low} and {high}.") from None


def data_fingerprint(meta, spectrum, templates):
    version = NATIVE_FIT_VERSION if is_native_cube(meta) else FIT_VERSION
    return fingerprint([spectrum, templates, version, REDDENING_VERSION, posterior.VERSION])


def fit_options(body):
    raw = body.get("options") or {}
    if not isinstance(raw, dict) or set(raw) - set(DEFAULT_OPTIONS):
        raise ReviewError("Unsupported fit options.")
    return {
        "fit_reddening": boolean(raw.get("fit_reddening"), DEFAULT_OPTIONS["fit_reddening"]),
        "drop_worst_n": integer(raw.get("drop_worst_n", 5), "Dropped points", 0, 100),
        "chi2_sigma_cap": bounded_float(raw.get("chi2_sigma_cap", 5), "Sigma cap", 0.1, 100),
        "nonfield_odds_k": bounded_float(raw.get("nonfield_odds_k", 500), "Non-field odds", 1, 1e9),
        "nonfield_extreme_odds_k": bounded_float(raw.get("nonfield_extreme_odds_k", 500000), "Extreme odds", 1, 1e12),
    }


def credentials():
    """Never promote website access to management or to another account."""
    if moca_session.active():
        return {**moca_session.account(), "database": moca_session.PRIVATE}
    def supplied(keys, header):
        values = [request.args[k] for k in keys if k in request.args]
        if request.headers.get(header) is not None:
            values.append(request.headers[header])
        if len(set(values)) > 1:
            raise ReviewError("Conflicting URL credentials.", 403)
        return values[0] if values else ""
    user = supplied(("user", "username"), "X-MOCA-User")
    password = supplied(("pwd", "password"), "X-MOCA-Password")
    database = supplied(("dbase", "db", "database"), "X-MOCA-Database")
    if user not in {"collaborators", "management"} or not password:
        raise ReviewError("Sign in with a collaborator or management account.", 403)
    if database != PRIVATE_DB:
        raise ReviewError("The review tools require the private database.", 403)
    if request.args.get("host", "mocadb.ca") != "mocadb.ca" or request.args.get("port", "3306") != "3306":
        raise ReviewError("These tools connect only to mocadb.ca:3306.", 403)
    return {"user": user, "password": password, "database": database}


@contextmanager
def connection(auth):
    conn = pymysql.connect(
        host="mocadb.ca", port=3306, user=auth["user"], password=auth["password"],
        database=PRIVATE_DB, ssl={"verify_mode": False, "check_hostname": False},
        charset="utf8mb4", cursorclass=pymysql.cursors.DictCursor,
        autocommit=False, connect_timeout=15, read_timeout=60, write_timeout=60,
    )
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT CURRENT_USER() AS authenticated_user FROM DUAL")
            row = cur.fetchone() or {}
            if str(row.get("authenticated_user", "")).split("@", 1)[0] != auth["user"]:
                raise ReviewError("Database authentication did not match the requested account.", 403)
            yield conn, cur
    finally:
        try:
            conn.rollback()
        finally:
            conn.close()


def require_management(auth):
    if auth["user"] != "management":
        raise ReviewError("Database changes require management access.", 403)


def seal(auth, kind, data, lifetime=900):
    payload = {"kind": kind, "expires": int(time.time()) + lifetime, "data": clean(data)}
    raw = base64.urlsafe_b64encode(canonical(payload).encode()).decode()
    # Receipts live only in the browser. Derivation avoids stored credentials,
    # shared server sessions and per-worker keys; receipts work across workers.
    key = hmac.new(auth["password"].encode(), b"mocaviz:spherex-review:v1", hashlib.sha256).digest()
    signature = hmac.new(key, raw.encode(), hashlib.sha256).hexdigest()
    token = f"{raw}.{signature}"
    if len(token) > MAX_BODY - 256:
        raise ReviewError("This operation's undo/preview state exceeds the interactive request limit.")
    return token


def unseal(auth, token, kind):
    if not isinstance(token, str) or len(token) > MAX_BODY:
        raise ReviewError("Invalid or expired review receipt.", 409)
    try:
        raw, signature = token.rsplit(".", 1)
        key = hmac.new(auth["password"].encode(), b"mocaviz:spherex-review:v1", hashlib.sha256).digest()
        expected = hmac.new(key, raw.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(expected, signature):
            raise ValueError()
        payload = json.loads(base64.urlsafe_b64decode(raw))
        if payload["kind"] != kind or payload["expires"] < time.time():
            raise ValueError()
        return payload["data"]
    except (ValueError, KeyError, TypeError):
        raise ReviewError("Invalid or expired review receipt. Reload the object.", 409) from None


def lane_for(body):
    key = body.get("lane", "spiffstacker")
    if not isinstance(key, str) or key not in LANES:
        raise ReviewError("Choose spiff, spiffstacker, or sublimeaperture.")
    return key, LANES[key]


def rows(cur, sql, params=()):
    cur.execute(sql, params)
    return list(cur.fetchall())


def snapshot(cur, lane, oid, *, lock=False, specid=None, canonical=True):
    suffix = " FOR UPDATE" if lock else ""
    if specid is None:
        raise ReviewError("A spectrum ID is required for a review.")
    if canonical or lock:
        vet = rows(cur, f"SELECT id, classification, sources, modified_timestamp FROM {SPECTRUM_REVIEWS} "
                   "WHERE moca_specid=%s AND review_kind='quality'" + suffix, (specid,))
    else:
        source = quality.reviews_sql(lane['table'], lane['pack'], False)
        vet = rows(cur, f"SELECT v.id,v.classification,v.sources,v.modified_timestamp FROM {source} q "
                        f"JOIN {lane['table']} v ON v.moca_oid=q.moca_oid WHERE q.moca_specid=%s", (specid,))
    fields = ", ".join(f"`{key}`" for key in SPT_FIELDS)
    placeholders = ",".join(["%s"] * len(lane["methods"]))
    spt = rows(cur, f"SELECT id, {fields}, modified_timestamp FROM data_spectral_types "
               f"WHERE moca_oid=%s AND moca_specid=%s AND calculation_method IN ({placeholders}) ORDER BY id" + suffix,
               (oid, specid, *lane["methods"]))
    spectra = rows(cur, "SELECT moca_specid, ignored, modified_timestamp FROM moca_spectra "
                   "WHERE moca_oid=%s AND moca_specpackid=%s AND moca_specid=%s" + suffix, (oid, lane["pack"], specid))
    return clean({"vet": vet, "spt": spt, "spectra": spectra})


def adopted_spt_column(source):
    if not isinstance(source, str) or source not in ADOPTED_SPT_COLUMNS:
        raise ReviewError("Choose private-adopted or public-adopted spectral types.")
    return ADOPTED_SPT_COLUMNS[source]


def spectrum_metadata(cur, specid, oid=None, lane=None, *, adopted_spt_source="private"):
    column = adopted_spt_column(adopted_spt_source)
    conditions, params = ["s.moca_specid=%s", "mo.ignored=0"], [specid]
    if oid is not None:
        conditions.append("s.moca_oid=%s")
        params.append(oid)
    if lane is not None:
        conditions.append("s.moca_specpackid=%s")
        params.append(lane["pack"])
    meta = rows(cur, f"""
        SELECT s.moca_specid, s.moca_oid, s.moca_specpackid, s.ignored, s.median_snr_per_pix, s.data_reduction_pipeline,
               mo.designation, mo.ra, mo.\x60dec\x60, mo.origin AS object_origin,
               COALESCE(NULLIF(TRIM(st.spectral_type), ''), NULLIF(TRIM(st.complete_spectral_type), '')) AS adopted_spectral_type,
               COALESCE(NULLIF(TRIM(st.moca_pid), ''), NULLIF(TRIM(st.origin), '')) AS adopted_spectral_type_reference,
               '{adopted_spt_source}' AS adopted_spt_source,
               (SELECT MAX(p2.visual_nn_good_probability) FROM pcat_sublime_candidates_v2 p2
                WHERE p2.moca_oid=s.moca_oid AND p2.visual_nn_good_probability BETWEEN 0 AND 1) AS sublime2_cnn_probability
        FROM moca_spectra s JOIN moca_objects mo ON mo.moca_oid=s.moca_oid
        LEFT JOIN data_spectral_types st ON st.id=(SELECT MAX(a.id) FROM data_spectral_types a
            WHERE a.moca_oid=mo.moca_oid AND a.{column}=1 AND a.ignored=0)
        WHERE {' AND '.join(conditions)}
    """, tuple(params))
    if not meta:
        raise ReviewError("Spectrum not found for an active object" +
                          (" in the selected lane." if lane else ". Check the spectrum ID."), 404)
    return meta[0]


def spectrum_lane(meta):
    return next((key for key, lane in LANES.items() if lane["pack"] == meta["moca_specpackid"]), None)


def dataset(cur, lane, oid, specid, *, adopted_spt_source="private"):
    meta = spectrum_metadata(cur, specid, oid, lane, adopted_spt_source=adopted_spt_source)
    spectrum = rows(cur, """
        SELECT id AS data_spectra_id, wavelength_angstrom, flux_flambda, flux_flambda_unc, ignored
        FROM data_spectra WHERE moca_specid=%s ORDER BY wavelength_angstrom, id LIMIT 10001
    """, (specid,))
    if len(spectrum) > 10000:
        raise ReviewError("The spectrum exceeds this interactive tool's size limit.")
    return meta, spectrum, template_rows(cur)


def template_rows(cur):
    templates = rows(cur, """
        SELECT t.moca_spherex_template_id, t.spectral_type, t.spectral_type_number, t.grid_type,
               dt.wavelength_angstrom, dt.flux_flambda
        FROM moca_spherex_templates t JOIN data_spherex_templates dt
          ON dt.moca_spherex_template_id=t.moca_spherex_template_id
        WHERE t.ignored=0 AND dt.ignored=0 AND dt.flux_flambda>0
          AND dt.wavelength_angstrom IS NOT NULL
          AND t.spectral_type IS NOT NULL AND t.spectral_type_number IS NOT NULL
        ORDER BY t.moca_spherex_template_id, dt.wavelength_angstrom LIMIT 200001
    """)
    if len(templates) > 200000:
        raise ReviewError("The spectrum/template grid exceeds this interactive tool's size limit.")
    return templates


def stored_spectral_cnn(state, specid):
    candidates = [row for row in state["spt"] if row.get("moca_specid") == specid]
    latest = max(candidates, key=lambda row: row["id"]) if candidates else None
    cnn = parse_comments(latest.get("comments")) if latest else None
    return {"spectral_cnn_probability": cnn["probabilities"]["good"] if cnn else None,
            "spectral_cnn": cnn, "spectral_cnn_spt_id": latest["id"] if cnn else None}


def spectral_cnn_sql(lane):
    # Method names are trusted server constants, never request values. The latest
    # exact-spectrum autotype may be ignored pending its first visual review.
    methods = ",".join("'" + method + "'" for method in lane["methods"])
    key = "spectral_cnn_good_probability"
    pattern = ("(^|;)[[:space:]]*" + key + "=[[:space:]]*[+]?"
               "([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?[[:space:]]*(;|$)")
    value = ("CAST(NULLIF(TRIM(SUBSTRING_INDEX(SUBSTRING_INDEX("
             f"REGEXP_SUBSTR(cnn_fit.comments, '{pattern}'), '=', -1), ';', 1)), '') AS DECIMAL(30,17))")
    version = "(^|;)[[:space:]]*spectral_cnn_metadata_version=1[[:space:]]*(;|$)"
    return (f"(SELECT CASE WHEN REGEXP_SUBSTR(cnn_fit.comments, '{version}')<>'' AND "
            f"{value} BETWEEN 0 AND 1 THEN {value} END FROM data_spectral_types cnn_fit "
            "WHERE cnn_fit.moca_oid=s.moca_oid AND cnn_fit.moca_specid=s.moca_specid "
            f"AND cnn_fit.calculation_method IN ({methods}) ORDER BY cnn_fit.id DESC LIMIT 1)")


def combined_cnn_probability(spectral, catalog):
    """Mean of the available valid probabilities; zero counts as available."""
    available = [value for value in (probability(spectral), probability(catalog)) if value is not None]
    return sum(available) / len(available) if available else None


def analyze(cur, body):
    _, lane = lane_for(body) if body.get("lane") is not None else (None, None)
    oid = integer(body["moca_oid"], "moca_oid") if body.get("moca_oid") is not None else None
    specid = integer(body.get("moca_specid"), "moca_specid")
    source = body.get("adopted_spt_source", "private")
    adopted_spt_column(source)
    meta, spectrum, templates = dataset(cur, lane, oid, specid, adopted_spt_source=source)
    key = spectrum_lane(meta)
    state = snapshot(cur, LANES[key], meta["moca_oid"], specid=specid, canonical=body.get("_canonical",True)) if key else {"vet": [], "spt": [], "spectra": [meta]}
    meta.update(stored_spectral_cnn(state, specid))
    meta["sublime3c_morphology"] = morphology.metadata(cur, specid, rows)
    options = fit_options(body)
    fit, warning = None, None
    try:
        fit = spectrum_fit(meta, spectrum, templates, options)
        quality_label = state["vet"][0]["classification"] if state["vet"] else None
        posterior.attach(fit, spectrum, templates, quality_label)
    except ValueError as exc:
        warning = str(exc)
    return clean({
        "lane": key, "read_only": key is None or not body.get("_canonical",True), "object": meta, "state": state, "revision": fingerprint(state),
        "data_revision": data_fingerprint(meta, spectrum, templates), "fit": fit,
        "raw_spectrum": spectrum, "warning": warning,
    })


def stored_chi2_sql(column):
    """Complete numeric comment fields, in the same priority as WiseView.

    REGEXP_SUBSTR avoids treating missing/malformed values as zero or matching
    reduced_chi2 inside a differently named metric. Only trusted SQL is passed.
    """
    expressions = []
    for key in ("robust_reduced_chi2_10pct_cap", "reduced_chi2_10pct_cap", "reduced_chi2"):
        pattern = ("(^|;)[[:space:]]*" + key + "=[[:space:]]*[+]?"
                   "([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?[[:space:]]*(;|$)")
        expressions.append("CAST(NULLIF(TRIM(SUBSTRING_INDEX(SUBSTRING_INDEX("
                           f"REGEXP_SUBSTR({column}, '{pattern}'), '=', -1), ';', 1)), '') AS DECIMAL(30,10))")
    return "COALESCE(" + ",".join(expressions) + ")"


def priority_queue_cursor(after, order, *, mixed=False):
    keys = {"moca_oid", "spectral_subtype", "snr_1_2"}
    if order in metrics.CNN_ORDERS:
        keys.add("cnn_bin")
    if order in metrics.GALACTIC_ORDERS:
        keys.add("galactic_bin")
    if mixed:
        keys.add("moca_specid")
    if not isinstance(after, dict) or set(after) != keys:
        raise ReviewError("Invalid priority queue cursor. Reload the queue.")
    cursor = {
        "moca_oid": integer(after["moca_oid"], "Queue cursor object ID"),
        "spectral_subtype": None if after["spectral_subtype"] is None else
            integer(after["spectral_subtype"], "Queue cursor rounded subtype", -100, 100),
        "snr_1_2": None if after["snr_1_2"] is None else
            bounded_float(after["snr_1_2"], "Queue cursor S/N", -sys.float_info.max, sys.float_info.max),
    }
    if mixed:
        cursor["moca_specid"] = integer(after["moca_specid"], "Queue cursor spectrum ID")
    if "cnn_bin" in keys:
        cursor["cnn_bin"] = integer(after["cnn_bin"], "Queue cursor CNN bin", 0, 1)
    if "galactic_bin" in keys:
        cursor["galactic_bin"] = integer(after["galactic_bin"], "Queue cursor Galactic latitude bin", 0, 3)
    return cursor


def priority_after_sql(cursor):
    """Lexicographic keyset: optional latitude bin, CNN, subtype, SNR, object ID."""
    sql, values = "s.moca_oid>%s", [cursor["moca_oid"]]
    for column, value in (("s.sort_snr_1_2", cursor["snr_1_2"]),
                          ("s.sort_subtype", cursor["spectral_subtype"])):
        if value is None:
            sql = f"({column} IS NULL AND {sql})"
        else:
            sql = f"({column} IS NULL OR {column}<%s OR ({column}=%s AND {sql}))"
            values = [value, value, *values]
    sql = f"(s.sort_cnn_bin>%s OR (s.sort_cnn_bin=%s AND {sql}))"
    values = [cursor["cnn_bin"], cursor["cnn_bin"], *values]
    if "galactic_bin" in cursor:
        sql = f"(s.sort_galactic_bin>%s OR (s.sort_galactic_bin=%s AND {sql}))"
        values = [cursor["galactic_bin"], cursor["galactic_bin"], *values]
    return sql, values


def snr_bounds(body, name, label):
    lower, upper = (body.get(f"{bound}_{name}") for bound in ("min", "max"))
    lower = bounded_float(lower, f"Minimum {label}", 0, 1e9) if lower not in (None, "") else None
    upper = bounded_float(upper, f"Maximum {label}", 0, 1e9) if upper not in (None, "") else None
    if lower is not None and upper is not None and lower > upper:
        raise ReviewError(f"Maximum {label} must be at least the minimum.")
    return lower, upper


def queue(cur, body, *, count_only=False, management=False):
    source = body.get("adopted_spt_source", "private")
    adopted_spt_column(source)
    if body.get("moca_specid") not in (None, ""):
        meta = spectrum_metadata(cur, integer(body["moca_specid"], "moca_specid"), adopted_spt_source=source)
        if count_only:
            return {"total": 1}
        key = spectrum_lane(meta)
        return {"items": [meta], "lane": key, "read_only": key is None,
                "has_more": False, "next_after": None}
    if body.get("review_sample") == "unresolved":
        if not body.get("_canonical",True):
            raise ReviewError("The re-vetting queue opens after the spectrum-review migration.",409)
        selected = body.get("lane", "all")
        allowed = {key: lane["pack"] for key, lane in LANES.items() if management or not lane.get("private_rls")}
        if selected != "all" and selected not in allowed:
            raise ReviewError("Choose an available review lane.")
        packs = list(allowed.values()) if selected == "all" else [allowed[selected]]
        slots = ",".join(["%s"] * len(packs))
        source = f" FROM spherex_review_revet_queue q JOIN moca_objects o USING(moca_oid) WHERE q.moca_specpackid IN ({slots})"
        if count_only:
            return rows(cur, "SELECT COUNT(*) AS total" + source, tuple(packs))[0]
        after = integer(body.get("after") or 0, "Previous spectrum ID", 0)
        limit = integer(body.get("limit", 100), "Queue batch size", 1, 500)
        records = rows(cur, "SELECT q.moca_oid,q.moca_specid,q.moca_specpackid,o.designation" + source
                       + " AND q.moca_specid>%s ORDER BY q.moca_specid LIMIT %s", (*packs,after,limit+1))
        names = {pack: name for name, pack in allowed.items()}
        for row in records:
            row["lane"] = names[row["moca_specpackid"]]
        return {"items": records[:limit], "has_more": len(records)>limit,
                "next_after": records[limit-1]["moca_specid"] if len(records)>limit else None,
                "queue_filter_version": QUEUE_FILTER_VERSION, "lane": selected}
    if body.get("lane") == "all":
        return mixed_queue(cur, body, count_only=count_only, management=management)
    key, lane = lane_for(body)
    return queue_in_lane(cur, body, key, lane, count_only=count_only)


def mixed_queue(cur, body, *, count_only, management):
    lanes = {key: lane for key, lane in LANES.items() if management or not lane.get("private_rls")}
    if count_only:
        return {"total": sum(queue_in_lane(cur, body, key, lane, count_only=True, mixed=True)["total"]
                             for key, lane in lanes.items())}
    order = queue_order(body)
    limit = integer(body.get("limit", 100), "Queue batch size", 1, 500)
    band = queue_snr_band(body)
    min_points, point_band = queue_point_cut(body)
    min_snr, max_snr = snr_bounds(body, "snr", "spectrum median S/N")
    after = body.get("after")
    priority_cursor = plain_cursor = None
    if after not in (None, 0):
        if order in metrics.PRIORITY_ORDERS:
            priority_cursor = priority_queue_cursor(after, order, mixed=True)
        else:
            keys = {"moca_oid", "moca_specid"}
            if order.startswith("spt_"):
                keys.add("spectral_type_number")
            if not isinstance(after, dict) or set(after) != keys:
                raise ReviewError("Invalid mixed-lane queue cursor. Reload the queue.")
            plain_cursor = {
                "moca_oid": integer(after["moca_oid"], "Queue cursor object ID"),
                "moca_specid": integer(after["moca_specid"], "Queue cursor spectrum ID"),
            }
            if "spectral_type_number" in after:
                value = after["spectral_type_number"]
                plain_cursor["sort_spt"] = None if value is None else bounded_float(
                    value, "Queue cursor spectral type", -100, 100)

    # Rank together so a high-S/N spectrum always precedes spectra in lower bins,
    # even when the spectra come from different lanes or belong to the same object.
    candidates = []
    selection = {**body, "after": None}
    for key, lane in lanes.items():
        candidates.extend(queue_in_lane(cur, selection, key, lane, mixed=True))
    if plain_cursor is not None:
        after_key = metrics.plain_key(plain_cursor, order)
        candidates = [row for row in candidates if metrics.plain_key(row, order) > after_key]

    records = metrics.page(cur, candidates, minimum=min_snr, maximum=max_snr,
                           wavelength_range=SNR_WAVELENGTH_RANGES[band], order=order,
                           cursor=priority_cursor, limit=limit, read=rows,
                           min_points=min_points, point_range=SNR_WAVELENGTH_RANGES[point_band])
    if records:
        ids = [row["moca_specid"] for row in records]
        details = rows(cur, f"""SELECT s.moca_specid,mo.designation,s.median_snr_per_pix
            FROM moca_spectra s JOIN moca_objects mo ON mo.moca_oid=s.moca_oid
            WHERE s.moca_specid IN ({','.join(['%s'] * len(ids))})""", tuple(ids))
        by_id = {row["moca_specid"]: row for row in details}
        for row in records:
            row.update(by_id.get(row["moca_specid"], {}))
    result = queue_result(records, order, limit, mixed=True)
    result["lane"] = "all"
    return result


def queue_order(body):
    order = body.get("queue_order", "oid_asc")
    orders = metrics.PRIORITY_ORDERS | {"spt_desc", "spt_asc", "oid_asc", "oid_desc"}
    if not isinstance(order, str) or order not in orders:
        raise ReviewError("Choose a valid queue order.")
    return order


def queue_snr_band(body):
    band = body.get("snr_wavelength_range", "all")
    if not isinstance(band, str) or band not in SNR_WAVELENGTH_RANGES:
        raise ReviewError("Choose a valid spectrum S/N wavelength range.")
    return band


def queue_point_cut(body):
    band = body.get("point_wavelength_range", "all")
    if not isinstance(band, str) or band not in SNR_WAVELENGTH_RANGES:
        raise ReviewError("Choose a valid data-point wavelength range.")
    minimum = body.get("min_spectrum_points")
    if minimum not in (None, ""):
        minimum = integer(minimum, "Minimum spectrum data points")
    else:
        minimum = None
    return minimum, band


def exclude_known_sql(oid):
    return f"""NOT EXISTS (
            SELECT 1 FROM data_spectral_types known WHERE known.moca_oid={oid}
            AND known.ignored=0 AND known.photometric_estimate=0 AND known.spectral_type_number>=0
            AND (known.is_public=1 OR known.public_adopted=1 OR known.calculation_method IS NULL OR known.calculation_method NOT IN
                ('spherex_autotype','spiff_stacker_autotype','sublimeaperture_autotype','spherex_sublimeap_autotype'))
        )"""


def aperture_review_queries(oid=None, labels=(), *, source=None):
    """Select reviewed OIDs from each table in the SUBLIME aperture lane."""
    sources = (
        (source or LANES["sublimeaperture"]["table"], "classification", ""),
        (REVIEW_SAMPLES["sublime4"], "spectral_review", ""),
        ("pcat_moshpit_candidates", "spectral_review", "origin='moshpit/native_dr1'"),
    )
    result = []
    for table, column, origin in sources:
        conditions = [origin] if origin else []
        if oid is not None:
            conditions.append(f"moca_oid={oid}")
        if labels:
            conditions.append(f"{column} IN ({','.join(['%s'] * len(labels))})")
        elif column == "spectral_review":
            # A candidate row exists before its first review. A dedicated vetting row already counts.
            conditions.append("spectral_review IS NOT NULL")
        where = " WHERE " + " AND ".join(conditions) if conditions else ""
        result.append(f"SELECT moca_oid FROM {table}{where}")
    return result


def aperture_review_clause(oid, classification=None, *, candidate_column=None, source=None):
    """SQL and parameters for a missing review or a matching label in the aperture family."""
    labels = (classification,) if classification else ()
    queries = aperture_review_queries(oid, labels, source=source)
    operator, joiner = ("EXISTS", " OR ") if labels else ("NOT EXISTS", " AND ")
    checks = [f"{operator} ({query})" for query in queries]
    params = list(labels) * len(queries)
    if candidate_column:
        # A MOSHPIT spectrum can receive a review before its OID is assigned.
        checks.append(f"{candidate_column} = %s" if labels else f"{candidate_column} IS NULL")
        params.extend(labels)
    return "(" + joiner.join(checks) + ")", params


def sublime4_aperture_exists(alias):
    # A reprocessed benchmark spectrum gets an immutable revision. Select the
    # exact currently published bytes for this candidate and OID.
    return f"""EXISTS (SELECT 1 FROM pcat_sublime_candidates_v4 c4
        WHERE c4.moca_oid={alias}.moca_oid
        AND {alias}.spectrum_name IN (CONCAT('SUBLIME4_',c4.id,'_DR1_QR3'),
            CONCAT('SUBLIME4_',c4.id,'_DR1_QR3_',LEFT(SHA2(c4.spectrum_json,256),16)))
        AND LOCATE(SHA2(c4.spectrum_json,256),{alias}.comments)>0)"""


def queue_in_lane(cur, body, key, lane, *, count_only=False, mixed=False):
    adopted_column = adopted_spt_column(body.get("adopted_spt_source", "private"))
    psf_mode = body.get("sublime3c_psf_morphology", "all")
    if not isinstance(psf_mode, str) or psf_mode not in morphology.MODES:
        raise ReviewError("Choose a valid SUBLIME3C PSF morphology filter.")
    order = queue_order(body)
    cnn_source = body.get("cnn_priority_source", "combined")
    if cnn_source not in ("combined", "spectral", "sublime2"):
        raise ReviewError("Choose combined, spectral or SUBLIME2 CNN priority.")
    galactic_order = order in metrics.GALACTIC_ORDERS
    cnn_order = order in metrics.CNN_ORDERS
    priority_order = order in metrics.PRIORITY_ORDERS
    rank_pixels = priority_order and not count_only
    type_order = order.startswith("spt_") or priority_order
    after = None if count_only else body.get("after")
    cursor_oid = 0
    cursor_spt = None
    priority_cursor = None
    cursor_specid = 0
    if after not in (None, 0):
        if priority_order:
            priority_cursor = priority_queue_cursor(after, order, mixed=True)
        else:
            fields = {"moca_oid", "moca_specid"}
            if type_order:
                fields.add("spectral_type_number")
            if not isinstance(after, dict) or set(after) != fields:
                raise ReviewError("Reload the queue to use spectrum-specific pagination.")
            cursor_oid = integer(after["moca_oid"], "Queue cursor object ID")
            cursor_specid = integer(after["moca_specid"], "Queue cursor spectrum ID")
            if type_order and after["spectral_type_number"] is not None:
                cursor_spt = bounded_float(after["spectral_type_number"], "Queue cursor spectral type", -100, 100)
    limit = None if count_only else integer(body.get("limit", 100), "Queue batch size", 1, 500)
    classification = body.get("vetting_classification")
    if classification not in (None, "") and (
        not isinstance(classification, str) or classification not in dict(CLASSIFICATIONS)
    ):
        raise ReviewError("Choose a valid current spectral vetting classification.")
    pending = boolean(body.get("pending_only"), not classification)
    missing = body.get("missing_vetting", "lane" if pending else "all")
    if not isinstance(missing, str) or missing not in MISSING_VETTING_MODES:
        raise ReviewError("Choose a valid missing spectral-vetting scope.")
    canonical = body.get("_canonical", True)
    def review_source(config):
        return quality.reviews_sql(config['table'], config['pack'], canonical)
    review_join = (f"LEFT JOIN {SPECTRUM_REVIEWS} v ON v.moca_specid=s.moca_specid AND v.review_kind='quality'"
                   if canonical else f"LEFT JOIN {review_source(lane)} v ON v.moca_specid=s.moca_specid")
    active_only = missing != "all"
    conditions = ["mo.ignored=0"]
    params = [lane["pack"]]
    if classification:
        conditions.append("v.classification=%s")
        params.append(classification)
    adopted_join = ""
    type_projection = ""
    if type_order and not count_only:
        adopted_join = f"""LEFT JOIN data_spectral_types adopted ON adopted.id=(
            SELECT MAX(a.id) FROM data_spectral_types a WHERE a.moca_oid=s.moca_oid
              AND a.{adopted_column}=1 AND a.ignored=0 AND a.spectral_type_number IS NOT NULL)"""
        type_projection = ",adopted.spectral_type_number AS sort_spt"
        if rank_pixels:
            type_projection += ",ROUND(adopted.spectral_type_number,0) AS sort_subtype"
        if rank_pixels and cnn_order:
            catalog_cnn = """(SELECT MAX(p2.visual_nn_good_probability)
                FROM pcat_sublime_candidates_v2 p2 WHERE p2.moca_oid=s.moca_oid
                AND p2.visual_nn_good_probability BETWEEN 0 AND 1)"""
            if cnn_source == "combined":
                # Fetch each probability once; combine before coarse grouping and
                # pagination. Repeated SQL expressions would repeat both lookups.
                type_projection += ("," + spectral_cnn_sql(lane) + " AS sort_spectral_cnn_probability," +
                                    catalog_cnn + " AS sort_catalog_cnn_probability")
            else:
                cnn_probability = spectral_cnn_sql(lane) if cnn_source == "spectral" else catalog_cnn
                type_projection += ",CASE WHEN " + cnn_probability + ">=0.8 THEN 0 ELSE 1 END AS sort_cnn_bin"
            if galactic_order:
                # Match the latitude filter's private-reference coordinates.
                # MIN rank is deterministic if multiple reference rows exist.
                type_projection += """,COALESCE((SELECT MIN(CASE WHEN ABS(g.gb)>15 THEN 0
                    WHEN ABS(g.gb)>10 THEN 1 ELSE 2 END) FROM calc_galactic_coordinates g
                    WHERE g.moca_oid=s.moca_oid AND g.adopt_as_reference=1
                    AND g.gb BETWEEN -90 AND 90),3) AS sort_galactic_bin"""
        if cursor_oid:
            if cursor_spt is None:
                conditions.append("adopted.spectral_type_number IS NULL AND (s.moca_oid,s.moca_specid)>(%s,%s)")
                params.extend((cursor_oid,cursor_specid))
            else:
                comparison = "<" if order == "spt_desc" else ">"
                conditions.append("(adopted.spectral_type_number IS NULL OR adopted.spectral_type_number" + comparison +
                                  "%s OR (adopted.spectral_type_number=%s AND (s.moca_oid,s.moca_specid)>(%s,%s)))")
                params.extend((cursor_spt,cursor_spt,cursor_oid,cursor_specid))
    elif cursor_oid:
        op = "<" if order == "oid_desc" else ">"
        conditions.append(f"(s.moca_oid{op}%s OR (s.moca_oid=%s AND s.moca_specid>%s))")
        params.extend((cursor_oid,cursor_oid,cursor_specid))
    if boolean(body.get("public_ucd_only")) or body.get("review_sample") == "public-ucd":
        conditions.append("""EXISTS (
            SELECT 1 FROM data_spectral_types candidate
            WHERE candidate.moca_oid=s.moca_oid AND candidate.public_adopted=1
              AND candidate.photometric_estimate=1 AND candidate.ignored=0
              AND candidate.spectral_type_number>=7
        )""")
    if not classification:
        conditions.append(quality.displayable_sql())
    elif active_only:
        conditions.append("(s.ignored=0 OR LOWER(v.classification) IN ("+quality.labels_sql(quality.USABLE)+"))")
    if missing in {"lane", "viable_elsewhere"}:
        conditions.append("v.moca_specid IS NULL")
    elif missing != "all":
        absent = {key: f"NOT EXISTS (SELECT 1 FROM {review_source(LANES[key])} missing_{key} WHERE missing_{key}.moca_oid=s.moca_oid)"
                  for key in ("spiff", "spiffstacker")}
        if key in absent:
            absent[key] = "v.moca_specid IS NULL"
        if missing in absent:
            conditions.append(absent[missing])
        else:
            operator = "OR" if missing == "either" else "AND"
            clauses = [absent['spiff'], absent['spiffstacker']]
            if missing == "both":
                clauses.append("v.moca_specid IS NULL" if key == "sublimeaperture" else aperture_review_clause("s.moca_oid",source=review_source(LANES["sublimeaperture"])+" aperture")[0])
            conditions.append("(" + (" " + operator + " ").join(clauses) + ")")
    spectrum_source, order_oid = "moca_spectra s", "s.moca_oid"
    source_params = []
    if missing == "viable_elsewhere":
        placeholders = ",".join(["%s"] * len(VIABLE_OTHER_LANE))
        matches = [
            f"SELECT q.moca_oid FROM {review_source(other)} q WHERE q.classification IN ({placeholders})"
            for other_key, other in LANES.items() if other_key not in (key, "sublimeaperture")
        ]
        if key != "sublimeaperture":
            matches.extend(aperture_review_queries(labels=VIABLE_OTHER_LANE,source=review_source(LANES["sublimeaperture"])+" aperture"))
        # Start with viable reviews to avoid scanning spectra for unrelated objects.
        candidates = " UNION ".join(matches)
        spectrum_source = f"({candidates}) viable JOIN moca_spectra s ON s.moca_oid=viable.moca_oid"
        order_oid = "viable.moca_oid"
        source_params = list(VIABLE_OTHER_LANE * len(matches))
    if body.get("moca_oids"):
        raw = body["moca_oids"]
        if not isinstance(raw, list) or len(raw) > 500:
            raise ReviewError("Provide at most 500 object IDs.")
        ids = [integer(v, "moca_oid") for v in raw]
        conditions.append("s.moca_oid IN (" + ",".join(["%s"] * len(ids)) + ")")
        params.extend(ids)
    if body.get("min_wiseview_score") not in (None, ""):
        if isinstance(body["min_wiseview_score"], bool):
            raise ReviewError("Minimum WiseView score must be a number between -1 and 6.")
        score = bounded_float(body["min_wiseview_score"], "Minimum WiseView score", -1, 6)
        conditions.append("EXISTS (SELECT 1 FROM pcat_wiseview_visual_vetting motion WHERE motion.moca_oid=s.moca_oid AND motion.classification_integer >= %s)")
        params.append(score)
    sample = body.get("review_sample", "all")
    if not isinstance(sample, str) or sample not in {"all", "public-ucd", *REVIEW_SAMPLES}:
        raise ReviewError("Choose a valid review sample.")
    if boolean(body.get("no_wiseview_score")):
        if body.get("min_wiseview_score") not in (None, ""):
            raise ReviewError("Clear the minimum WiseView score to select objects without scores.")
        conditions.append("NOT EXISTS (SELECT 1 FROM pcat_wiseview_visual_vetting motion WHERE motion.moca_oid=s.moca_oid AND motion.classification_integer IS NOT NULL)")
    detection_conditions, detection_params = [], []
    min_detection, max_detection = snr_bounds(body, "sublime2_snr", "SUBLIME2 detection S/N")
    if min_detection is not None:
        detection_conditions.append("detection.detection_snr>=%s")
        detection_params.append(min_detection)
    if max_detection is not None:
        detection_conditions.append("detection.detection_snr<=%s")
        detection_params.append(max_detection)
    if body.get("min_cnn_probability") not in (None, ""):
        detection_conditions.append("detection.visual_nn_good_probability>=%s")
        detection_params.append(bounded_float(body["min_cnn_probability"], "Minimum SUBLIME2 CNN probability", 0, 1))
    # These catalogs have no moca_oid index. Materialize DISTINCT object IDs
    # once, rather than rescanning the catalog in a dependent EXISTS per spectrum.
    high_priority = sample == "sublime3c" and boolean(body.get("sublime3c_priority_high_only"))
    catalogs = []
    if sample in REVIEW_SAMPLES and not (sample == "sublime2" and detection_conditions):
        catalog = f"SELECT DISTINCT moca_oid FROM {REVIEW_SAMPLES[sample]} WHERE moca_oid IS NOT NULL"
        catalog_params = []
        if sample == "sublime3c" and (high_priority or boolean(body.get("sublime3c_selection_pass_only"))):
            # Exact versioned prefix: LIKE would treat version underscores as wildcards.
            # DISTINCT allows repeated detections when at least one current pass exists.
            clause, catalog_params = cube_pass_clause("status")
            catalog += " AND " + clause
            if high_priority:
                catalog += " AND visual_nn_classification=%s"
                catalog_params.append("priority_high_motion_v1")
        catalogs.append((catalog, catalog_params))
    if detection_conditions:
        catalogs.append(("SELECT DISTINCT moca_oid FROM pcat_sublime_candidates_v2 detection WHERE moca_oid IS NOT NULL AND " +
                         " AND ".join(detection_conditions), detection_params))
    for number, (catalog, catalog_params) in enumerate(catalogs):
        alias = f"selected_catalog_{number}"
        if spectrum_source == "moca_spectra s":
            spectrum_source = f"({catalog}) {alias} JOIN moca_spectra s ON s.moca_oid={alias}.moca_oid"
        else:
            spectrum_source += f" JOIN ({catalog}) {alias} ON {alias}.moca_oid=s.moca_oid"
        source_params.extend(catalog_params)
    # Package 76 also contains earlier survey reductions of the same objects.
    # Resolve the native spectrum by its candidate ID, even for a known OID.
    native_four = sample == "sublime4" and key == "sublimeaperture"
    if native_four:
        conditions.append(sublime4_aperture_exists("s"))
    if sample == "sublime3c" and (psf_mode != "all" or high_priority):
        spectrum_source += " " + morphology.join_sql()
        if psf_mode != "all":
            conditions.append("(" + morphology.status_sql() + ")" + ("<>%s" if psf_mode == "not_pass" else "=%s"))
            params.append("pass" if psf_mode == "not_pass" else psf_mode)
        if high_priority:
            conditions.append("s3c_psf.visual_nn_classification=%s")
            params.append("priority_high_motion_v1")
        if high_priority or boolean(body.get("sublime3c_selection_pass_only")):
            # Both requirements must describe the same detection.
            clause, values = cube_pass_clause("s3c_psf.status")
            conditions.append(clause)
            params.extend(values)
    if body.get("min_abs_galactic_latitude") not in (None, ""):
        conditions.append("EXISTS (SELECT 1 FROM calc_galactic_coordinates gal WHERE gal.moca_oid=s.moca_oid AND gal.adopt_as_reference=1 AND ABS(gal.gb)>=%s)")
        params.append(bounded_float(body["min_abs_galactic_latitude"], "Minimum absolute Galactic latitude", 0, 90))
    if body.get("min_spectral_cnn_probability") not in (None, ""):
        conditions.append(spectral_cnn_sql(lane) + ">=%s")
        params.append(bounded_float(body["min_spectral_cnn_probability"], "Minimum spectral CNN probability", 0, 1))
    if body.get("max_reduced_chi2") not in (None, ""):
        # Use the latest non-ignored stored fit of this exact spectrum/lane.
        # Unrelated reductions or older successful fits cannot admit an object.
        methods = ",".join(["%s"] * len(lane["methods"]))
        conditions.append("(SELECT " + stored_chi2_sql("fit.comments") +
                          " FROM data_spectral_types fit WHERE fit.moca_oid=s.moca_oid AND fit.moca_specid=s.moca_specid"
                          f" AND fit.calculation_method IN ({methods}) AND fit.ignored=0 ORDER BY fit.id DESC LIMIT 1)<=%s")
        params.extend(lane["methods"])
        params.append(bounded_float(body["max_reduced_chi2"], "Maximum stored reduced chi squared", 0, 1e9))
    band = queue_snr_band(body)
    min_points, point_band = queue_point_cut(body)
    min_snr, max_snr = snr_bounds(body, "snr", "spectrum median S/N")
    adopted_conditions = []
    if body.get("min_sptn") not in (None, ""):
        adopted_conditions.append("d.spectral_type_number>=%s")
        params.append(bounded_float(body["min_sptn"], "Minimum spectral-type number", -60, 40))
    pids = body.get("adopted_spt_moca_pids", [])
    if not isinstance(pids, list) or len(pids) > 500 or any(
        not isinstance(pid, str) or not pid.strip() or len(pid) > 255 for pid in pids
    ):
        raise ReviewError("Provide at most 500 adopted-type moca_pid values, each 1–255 characters.")
    if pids:
        pids = list(dict.fromkeys(pid.strip() for pid in pids))
        adopted_conditions.append("d.moca_pid IN (" + ",".join(["%s"] * len(pids)) + ")")
        params.extend(pids)
    if adopted_conditions:
        conditions.append(f"EXISTS (SELECT 1 FROM data_spectral_types d WHERE d.moca_oid=s.moca_oid"
                          f" AND d.{adopted_column}=1 AND d.ignored=0 AND " + " AND ".join(adopted_conditions) + ")")
    if boolean(body.get("exclude_duplicates")):
        conditions.append("NOT EXISTS (SELECT 1 FROM pcat_duplicated_vetting duplicate WHERE duplicate.potential_duplicated_moca_oid=s.moca_oid AND duplicate.classification='y')")
    if boolean(body.get("no_known")):
        conditions.append(exclude_known_sql("s.moca_oid"))
    selection = f"""
        FROM {spectrum_source} JOIN moca_objects mo ON mo.moca_oid=s.moca_oid
        {review_join}
        {adopted_join}
        WHERE s.moca_specpackid=%s AND {' AND '.join(conditions)}
    """
    params = [*source_params, *params]
    projection = "s.moca_oid,s.moca_specid,mo.designation,s.median_snr_per_pix,v.classification" + type_projection
    if mixed and not count_only:
        metadata = f"s.moca_oid,s.moca_specid,v.classification,'{key}' AS lane" + type_projection
        candidates = rows(cur, f"SELECT {metadata} {selection}", tuple(params))
        set_combined_priority(candidates, order, cnn_source)
        return candidates
    if min_snr is not None or max_snr is not None or min_points is not None or rank_pixels:
        # Finish catalog/quality selection before touching pixels. Keeping these
        # as separate read-only statements prevents derived-CTE expansion and
        # repeated selection inside MariaDB's window-ranking query.
        metadata = "s.moca_specid" if count_only else "s.moca_oid,s.moca_specid" + type_projection
        candidates = rows(cur, f"SELECT {metadata} {selection}", tuple(params))
        if rank_pixels:
            set_combined_priority(candidates, order, cnn_source)
        wavelength_range = SNR_WAVELENGTH_RANGES[band]
        point_range = SNR_WAVELENGTH_RANGES[point_band]
        if count_only:
            eligible = metrics.eligible_ids(cur, [row['moca_specid'] for row in candidates],
                min_snr, wavelength_range, rows, maximum=max_snr, min_points=min_points, point_range=point_range)
            return {"total": len(eligible)}
        records = metrics.page(cur, candidates, minimum=min_snr, maximum=max_snr, wavelength_range=wavelength_range,
            order=order, cursor=priority_cursor, limit=limit, read=rows, min_points=min_points, point_range=point_range)
        if records:
            ids = [row['moca_specid'] for row in records]
            details = rows(cur, f"""SELECT s.moca_oid,s.moca_specid,mo.designation,s.median_snr_per_pix,v.classification
                FROM moca_spectra s JOIN moca_objects mo ON mo.moca_oid=s.moca_oid
                {review_join}
                WHERE s.moca_specid IN ({','.join(['%s']*len(ids))})""", tuple(ids))
            by_id = {row['moca_specid']:row for row in details}
            for row in records:row.update(by_id[row['moca_specid']])
    else:
        if type_order:
            order_oid = "sort_spt IS NULL,sort_spt " + ("DESC" if order == "spt_desc" else "ASC") + ",s.moca_oid ASC"
        elif order == "oid_desc":
            order_oid += " DESC"
        if count_only:
            return rows(cur, f"SELECT COUNT(*) AS total {selection}", tuple(params))[0]

        records = rows(cur, f"SELECT {projection} {selection} ORDER BY {order_oid},s.moca_specid LIMIT %s",
                       (*params, limit + 1))
    return queue_result(records, order, limit, mixed=True)


def set_combined_priority(candidates, order, cnn_source):
    if order not in metrics.CNN_ORDERS or cnn_source != "combined":
        return
    for row in candidates:
        combined = combined_cnn_probability(row.pop("sort_spectral_cnn_probability"),
                                            row.pop("sort_catalog_cnn_probability"))
        row["sort_cnn_probability"] = combined
        row["sort_cnn_bin"] = 0 if combined is not None and combined >= 0.8 else 1


def queue_result(records, order, limit, *, mixed=False):
    next_after = None
    if len(records) >= limit:
        last = records[limit - 1]
        if order in metrics.PRIORITY_ORDERS:
            next_after = {"moca_oid": last["moca_oid"],
                          "spectral_subtype": last["sort_subtype"], "snr_1_2": last["sort_snr_1_2"]}
            if order in metrics.CNN_ORDERS:
                next_after["cnn_bin"] = last["sort_cnn_bin"]
            if order in metrics.GALACTIC_ORDERS:
                next_after["galactic_bin"] = last["sort_galactic_bin"]
        elif order.startswith("spt_"):
            next_after = {"moca_oid": last["moca_oid"], "spectral_type_number": last["sort_spt"]}
        else:
            next_after = {"moca_oid": last["moca_oid"]} if mixed else last["moca_oid"]
        if mixed:
            next_after["moca_specid"] = last["moca_specid"]
    return {"items": records[:limit], "has_more": len(records) > limit, "queue_filter_version": QUEUE_FILTER_VERSION,
            "next_after": next_after}


def visibility(body):
    if "is_public" not in body:
        raise ReviewError("Select the visibility of new spectral-type measurements.")
    public = integer(body["is_public"], "is_public", 0, 1)
    rls = "public" if public else str(body.get("rls") or "").strip()
    if not rls or len(rls) > 20 or any(c not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.:+-" for c in rls):
        raise ReviewError("Private writes require an RLS name of at most 20 characters.")
    return public, rls


def classification_flags(classification):
    """The user-validated spectral-type policy; unspecified photometric flags stay unchanged."""
    flags = {"ignored": int(classification not in USABLE)}
    if classification in NONPHOTOMETRIC_CLASSES:
        flags["photometric_estimate"] = 0
    elif classification in PHOTOMETRIC_CLASSES:
        flags["photometric_estimate"] = 1
    return flags


def make_spt(item, lane, ignored, public, rls, *, classification=None):
    if not item["fit"]:
        raise ReviewError("A valid autotype fit is required to write a spectral type.")
    existing_methods = {row["calculation_method"] for row in item["state"]["spt"]}
    method = next((value for value in lane["methods"] if value in existing_methods), lane["method"])
    best = dict(item["fit"]["best"])
    provenance_note = None
    if item["fit"].get("fit_version") == NATIVE_FIT_VERSION:
        # The legacy empirical peculiarity calibration does not apply to this objective.
        best["red_chi2_10pct"] = None
        provenance_note = ("native_fit_version=" + NATIVE_FIT_VERSION +
                           "; delta_early_minus_late=" + str(item["fit"].get("delta_early_minus_late")))
    values = _build_autotype_spectral_type_db_values(
        moca_oid=item["object"]["moca_oid"], moca_specid=item["object"]["moca_specid"],
        best_row=pd.Series(best), code_name="mocaviz/spherex_review.py",
        calculation_method=method, ignored_value=ignored,
        provenance_note=provenance_note,
        cnn_result=item["object"].get("spectral_cnn"),
    )
    row = dict(zip(SPT_FIELDS, values))
    if item["fit"].get("posterior"):
        p = dict(item["fit"]["posterior"])
        # A new or replacement review may differ from the previously saved label.
        if classification is not None:
            posterior.set_scatter(p, best, classification == "good_reddened")
        row["spectral_type_unc"] = p["best_type_rms"]
        row["comments"] += f"; type_posterior={p['version']}; av_prior={p['prior']}"
        if p["av_scale_mag"] is not None:
            row["comments"] += f"; av_prior_scale={p['av_scale_mag']:g}"
        if p["p_l0_plus"] is not None:
            row["comments"] += f"; p_l0_plus={p['p_l0_plus']:.6g}"
        if p.get("sptn_median") is not None:
            row["comments"] += (f"; sptn_q16={p['sptn_q16']:.2f}; sptn_median={p['sptn_median']:.2f}"
                                f"; sptn_q84={p['sptn_q84']:.2f}; sptn_scatter={p['scatter_subtypes']:g}")
    row.update(is_public=public, rls=rls)
    flags = classification_flags(classification)
    if "photometric_estimate" in flags:
        row["photometric_estimate"] = flags["photometric_estimate"]
    else:
        # Replacing a rejected/legacy fit does not change its photometric status.
        previous = next((value for value in reversed(item["state"]["spt"])
                         if value.get("calculation_method") == method), {})
        if "photometric_estimate" in previous:
            row["photometric_estimate"] = previous["photometric_estimate"]
    return clean(row)


def prepare(cur, body, auth):
    item = analyze(cur, body)
    if item["read_only"]:
        raise ReviewError("This spectrum is outside the supported review packages. Viewing and fitting are read-only.", 403)
    if item["revision"] != body.get("revision") or item["data_revision"] != body.get("data_revision"):
        raise ReviewError("The spectrum or classification changed. Reload it before submitting.", 409)
    action = body.get("action")
    if action not in {"classify", "upsert_spt", "bad_pixels"}:
        raise ReviewError("Unknown review action.")
    key, lane = item["lane"], LANES[item["lane"]]
    public, rls = visibility(body)
    classification = body.get("classification")
    if action == "classify" and classification not in dict(CLASSIFICATIONS):
        raise ReviewError("Unknown quality classification.")
    replace = boolean(body.get("allow_replace"))
    if (action == "classify" and item["state"]["vet"] or action == "upsert_spt" and item["state"]["spt"]) and not replace:
        raise ReviewError("A stored result already exists. Enable replacement to review it again.", 409)
    operations = []
    if action == "classify":
        sources = str(body.get("sources") or "mocaviz").strip()
        if len(sources) > 255:
            raise ReviewError("Sources must be at most 255 characters.")
        operations.append({"table": SPECTRUM_REVIEWS, "operation": "upsert", "rows": [
            {"moca_specid": item["object"]["moca_specid"], "classification": classification, "sources": sources},
        ]})
        flags = classification_flags(classification)
        ignored = flags["ignored"]
        if item["state"]["spt"]:
            updates = []
            for row in item["state"]["spt"]:
                changed = {field: value for field, value in flags.items() if row.get(field) != value}
                if changed:
                    updates.append({"id": row["id"], **changed})
            if updates:
                operations.append({"table": "data_spectral_types", "operation": "update", "rows": updates})
        elif item["fit"]:
            operations.append({"table": "data_spectral_types", "operation": "insert", "rows": [
                make_spt(item, lane, ignored, public, rls, classification=classification),
            ]})
    elif action == "upsert_spt":
        classification = item["state"]["vet"][0]["classification"] if item["state"]["vet"] else None
        operations.append({"table": "data_spectral_types", "operation": "upsert", "rows": [
            make_spt(item, lane, classification_flags(classification)["ignored"], public, rls,
                     classification=classification),
        ]})
    else:
        if not item["fit"] or not item["fit"]["bad_pixel_ids"]:
            raise ReviewError("No newly flagged pixels to write.")
        operations.append({"table": "data_spectra", "operation": "update", "rows": [
            {"id": row_id, "ignored": 1} for row_id in item["fit"]["bad_pixel_ids"]
        ]})
    if action in {"classify", "upsert_spt"}:
        ignored = classification_flags(classification)["ignored"]
        updates = [{"moca_specid": row["moca_specid"], "ignored": ignored}
                   for row in item["state"]["spectra"] if row["ignored"] != ignored]
        if updates:
            operations.append({"table": "moca_spectra", "operation": "update", "rows": updates})
    plan = {
        "write_policy_version": WRITE_POLICY_VERSION,
        "lane": key, "moca_oid": item["object"]["moca_oid"],
        "moca_specid": item["object"]["moca_specid"], "revision": item["revision"],
        "data_revision": item["data_revision"], "operations": operations,
        "action": action, "is_public": public, "rls": rls,
    }
    return {"plan": plan, "receipt": seal(auth, "plan", plan),
            "dry_run": True, "warning": item["warning"],
            "row_counts": {op["table"]: len(op["rows"]) for op in operations}}


def upsert(cur, table, values, update_fields):
    columns = list(values)
    sql = f"INSERT INTO \x60{table}\x60 (" + ",".join(f"\x60{k}\x60" for k in columns) + ") VALUES (" + ",".join(["%s"] * len(columns)) + ")"
    if update_fields:
        sql += " ON DUPLICATE KEY UPDATE " + ",".join(f"\x60{k}\x60=VALUES(\x60{k}\x60)" for k in update_fields)
    cur.execute(sql, tuple(values[k] for k in columns))


def changelog(cur, auth, oid, operations, public, rls, undo=False):
    count = sum(len(op["rows"]) for op in operations)
    cur.execute("""
        INSERT INTO moca_changelog
        (\x60user\x60, modified_tables, nrows_modified, user_description, is_public, rls)
        VALUES (%s,%s,%s,%s,%s,%s)
    """, (auth["user"], ", ".join(op["table"] for op in operations), count,
          f"mocaviz/spherex_review.py: {'undo' if undo else 'review'} for moca_oid={oid}",
          public, rls))


def lock_object(cur, oid):
    records = rows(cur, "SELECT moca_oid FROM moca_objects WHERE moca_oid=%s AND ignored=0 FOR UPDATE", (oid,))
    if not records:
        raise ReviewError("The object is no longer active.", 404)


def lock_source_pixels(cur, specid):
    # Only the selected spectrum, never the shared template grid.
    selected = rows(cur, "SELECT id FROM data_spectra WHERE moca_specid=%s ORDER BY id LIMIT 10001 FOR UPDATE", (specid,))
    if len(selected) > 10000:
        raise ReviewError("The selected spectrum exceeds the interactive size limit.")


def submit(conn, cur, auth, body):
    plan = unseal(auth, body.get("receipt"), "plan")
    if plan.get("write_policy_version") != WRITE_POLICY_VERSION:
        raise ReviewError("The classification flag policy changed. Reload this object and preview it again.", 409)
    if plan.get("lane") == "moshpit":
        from .spherex_moshpit import apply_review
        return apply_review(conn, cur, auth, plan)
    _, lane = lane_for(plan)
    oid, specid = plan["moca_oid"], plan["moca_specid"]
    lock_object(cur, oid)
    before = snapshot(cur, lane, oid, lock=True, specid=specid)
    lock_source_pixels(cur, specid)
    meta, spectrum, templates = dataset(cur, lane, oid, specid)
    if fingerprint(before) != plan["revision"] or data_fingerprint(meta, spectrum, templates) != plan["data_revision"]:
        raise ReviewError("Another review or spectrum update changed this object. Reload it.", 409)
    pixel_before = []
    for op in plan["operations"]:
        table = op["table"]
        for row in op["rows"]:
            if table == SPECTRUM_REVIEWS:
                upsert(cur, table, row, ("classification", "sources"))
            elif table == "data_spectral_types":
                if op["operation"] == "update":
                    fields = [field for field in ("ignored", "photometric_estimate") if field in row]
                    if not fields or set(row) - {"id", *fields}:
                        raise ReviewError("Invalid spectral-type flag update.")
                    placeholders = ",".join(["%s"] * len(lane["methods"]))
                    cur.execute("UPDATE data_spectral_types SET " + ",".join(f"`{field}`=%s" for field in fields) +
                                " WHERE id=%s AND moca_oid=%s AND calculation_method IN (" + placeholders + ")",
                                (*[row[field] for field in fields], row["id"], oid, *lane["methods"]))
                else:
                    upsert(cur, table, row, [k for k in row if k not in {"moca_oid", "calculation_method"}])
            elif table == "moca_spectra":
                cur.execute("UPDATE moca_spectra SET ignored=%s WHERE moca_specid=%s AND moca_oid=%s AND moca_specpackid=%s",
                            (row["ignored"], row["moca_specid"], oid, lane["pack"]))
            elif table == "data_spectra":
                existing = next((v for v in spectrum if v["data_spectra_id"] == row["id"]), None)
                if existing is None:
                    raise ReviewError("A flagged pixel disappeared.", 409)
                pixel_before.append({"id": row["id"], "ignored": existing["ignored"]})
                cur.execute("UPDATE data_spectra SET ignored=1 WHERE id=%s AND moca_specid=%s", (row["id"], specid))
            else:
                raise ReviewError("Invalid write plan.")
    changelog(cur, auth, oid, plan["operations"], plan["is_public"], plan["rls"])
    after = snapshot(cur, lane, oid, specid=specid)
    _, after_spectrum, _ = dataset(cur, lane, oid, specid)
    undo = {
        "write_policy_version": WRITE_POLICY_VERSION,
        "lane": plan["lane"], "moca_oid": oid, "moca_specid": specid,
        "before": before, "after": after, "pixels": pixel_before,
        "after_data": fingerprint(after_spectrum),
        "operations": plan["operations"], "is_public": plan["is_public"], "rls": plan["rls"],
    }
    receipt = seal(auth, "undo", undo, lifetime=24 * 3600)
    conn.commit()
    return {"submitted": True, "undo_receipt": receipt}


def undo(conn, cur, auth, body):
    saved = unseal(auth, body.get("receipt"), "undo")
    if saved.get("lane") == "moshpit":
        from .spherex_moshpit import apply_review
        return apply_review(conn, cur, auth, saved, undo=True)
    if saved.get("write_policy_version") != WRITE_POLICY_VERSION:
        raise ReviewError("This Undo predates spectrum-specific reviews.", 409)
    _, lane = lane_for(saved)
    oid, specid = saved["moca_oid"], saved["moca_specid"]
    lock_object(cur, oid)
    current = snapshot(cur, lane, oid, lock=True, specid=specid)
    lock_source_pixels(cur, specid)
    _, spectrum, _ = dataset(cur, lane, oid, specid)
    if fingerprint(current) != fingerprint(saved["after"]) or fingerprint(spectrum) != saved["after_data"]:
        raise ReviewError("The database changed after this review. Undo would overwrite newer work.", 409)
    before = saved["before"]
    changed_tables = {op["table"] for op in saved["operations"]}
    if SPECTRUM_REVIEWS in changed_tables:
        if before["vet"]:
            row = before["vet"][0]
            cur.execute(f"UPDATE {SPECTRUM_REVIEWS} SET classification=%s, sources=%s WHERE moca_specid=%s AND review_kind='quality'",
                        (row["classification"], row["sources"], specid))
        else:
            cur.execute(f"DELETE FROM {SPECTRUM_REVIEWS} WHERE moca_specid=%s AND review_kind='quality'", (specid,))
    if "data_spectral_types" in changed_tables:
        previous = {r["id"]: r for r in before["spt"]}
        for row in current["spt"]:
            if row["id"] not in previous:
                cur.execute("DELETE FROM data_spectral_types WHERE id=%s AND moca_oid=%s", (row["id"], oid))
        for row in previous.values():
            # Deliberately omit DB-worker-managed adoption flags and timestamps.
            fields = list(SPT_FIELDS)
            cur.execute("UPDATE data_spectral_types SET " + ",".join(f"\x60{k}\x60=%s" for k in fields) + " WHERE id=%s AND moca_oid=%s",
                        (*[row[k] for k in fields], row["id"], oid))
    if "moca_spectra" in changed_tables:
        for row in before["spectra"]:
            cur.execute("UPDATE moca_spectra SET ignored=%s WHERE moca_specid=%s AND moca_oid=%s",
                        (row["ignored"], row["moca_specid"], oid))
    for row in saved["pixels"]:
        cur.execute("UPDATE data_spectra SET ignored=%s WHERE id=%s AND moca_specid=%s",
                    (row["ignored"], row["id"], specid))
    changelog(cur, auth, oid, saved["operations"], saved["is_public"], saved["rls"], undo=True)
    conn.commit()
    return {"undone": True}


def demo_item(body):
    source = body.get("adopted_spt_source", "private")
    adopted_spt_column(source)
    oid = integer(body.get("moca_oid", 1001), "moca_oid")
    lane, config = lane_for(body) if body.get("lane", "spiffstacker") is not None else (None, None)
    specid = integer(body.get("moca_specid", oid + 10000), "moca_specid")
    wavelengths = np.linspace(8000, 50000, 90)
    flux = 1e-17 * (1.3 + np.sin(wavelengths / 3500) * 0.3)
    spectrum = [
        {"data_spectra_id": i + 1, "wavelength_angstrom": w, "flux_flambda": f,
         "flux_flambda_unc": f * 0.08, "ignored": 0}
        for i, (w, f) in enumerate(zip(wavelengths, flux))
    ]
    templates = [
        {"moca_spherex_template_id": t + 1, "spectral_type": (f"L{t + 3}" if t < 7 else f"T{t - 7}"),
         "spectral_type_number": t + 13, "grid_type": "field",
         "wavelength_angstrom": w, "flux_flambda": f * (1 + t * 0.15 * np.cos(w / 5000))}
        for t in range(10) for w, f in zip(wavelengths, flux)
    ]
    return clean({
        "lane": lane, "read_only": lane is None, "object": {"moca_oid": oid, "moca_specid": specid,
            "moca_specpackid": config["pack"] if config else None,
            "adopted_spt_source": source,
            "designation": f"Demonstration {oid}", "ra": 93.4382457, "dec": -64.9139227,
            "median_snr_per_pix": 12.5, "sublime2_cnn_probability": 0.93,
            "spectral_cnn_probability": 0.87, "spectral_cnn": None, "ignored": 0},
        "state": {"vet": [], "spt": [], "spectra": []}, "revision": "demo", "data_revision": "demo",
        "fit": posterior.attach(fit_spectrum(spectrum, templates, fit_options(body)), spectrum, templates),
        "raw_spectrum": spectrum, "warning": "Synthetic demo data. Database writes are disabled.",
    })


@review.after_request
def private_response(response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Content-Security-Policy"] = "frame-ancestors 'self'"
    return response


@review.get("/spherex-autotype")
@review.get("/spherex-review")
def page():
    return send_from_directory(STATIC, "spherex_review.html")


def local_unwise_request():
    if request.remote_addr not in {"127.0.0.1", "::1"} or request.host.split(":")[0] not in {"127.0.0.1", "localhost"}:
        return False
    return not any(name.lower() == "forwarded" or name.lower().startswith(("x-forwarded-", "tailscale-"))
                   for name in request.headers.keys())


@review.post("/local-unwise/available")
def available_unwise_gifs():
    from .local_unwise import cached_preview

    if not local_unwise_request():
        return Response(status=404)
    if request.content_length is None or request.content_length > 4096:
        return Response(status=400)
    body = request.get_json(silent=True)
    ids = body.get("ids") if isinstance(body, dict) else None
    if not isinstance(ids, list) or len(ids) > 50:
        return Response(status=400)
    return jsonify(ids=[key for key in ids if isinstance(key, (int, str)) and cached_preview(key)])


@review.get("/local-unwise/<preview_id>.gif")
def local_unwise_gif(preview_id):
    from .local_unwise import cached_preview

    if not local_unwise_request():
        return Response(status=404)
    preview = cached_preview(preview_id)
    if preview is None:
        return Response(status=404, headers={"Cache-Control": "no-store"})
    path, _ = preview
    return send_from_directory(path.parent, path.name, mimetype="image/gif", max_age=300)


@review.get("/spherex-review-wiseview")
def motion_frame():
    from . import spherex_motion as motion
    try:
        prefix = request.script_root + request.path.rsplit("/", 1)[0]
        return Response(motion.frame_html(prefix), mimetype="text/html")
    except Exception:
        return Response("WiseView is unavailable. Use Reload motion & cutout to retry.", status=503, mimetype="text/plain")


@review.post("/api/spherex-review/<operation>")
def api(operation):
    from . import spherex_moshpit as moshpit, spherex_motion as motion
    motion_writes = {"motion-preview", "motion-submit", "motion-undo"}
    try:
        if not request.is_json:
            raise ReviewError("Provide an application/json request.", 415)
        raw_body = request.stream.read(MAX_BODY + 1)
        if len(raw_body) > MAX_BODY:
            raise ReviewError("Review request is too large.", 413)
        try:
            body = json.loads(raw_body)
        except (ValueError, UnicodeError):
            raise ReviewError("Invalid JSON request.") from None
        if not isinstance(body, dict):
            raise ReviewError("Provide a JSON object.")
        mock = boolean(body.get("mock"))
        if operation not in {"context", "queue", "queue-count", "analyze", "preview", "submit", "undo", "motion-context", *motion_writes}:
            raise ReviewError("Unknown review operation.", 404)
        if mock:
            if moshpit.requested(body):
                raise ReviewError("MOSHPIT spectra require the private reviewer.", 403)
            if operation in {"preview", "submit", "undo", *motion_writes}:
                raise ReviewError("Demo results cannot be written to MOCAdb.", 403)
            if operation == "context":
                result = {"role": "demo", "can_write": False, "lanes": LANES, "classifications": CLASSIFICATIONS}
            elif operation == "motion-context":
                result = {"object": {key: body.get(key) for key in ("lane", "moca_oid", "moca_specid")},
                          "review": None, "revision": "demo", "choices": motion.choices(), "motion_policy_version": motion.VERSION}
            elif operation == "queue-count":
                result = {"total": 1 if body.get("moca_specid") not in (None, "") else 6}
            elif operation == "queue":
                if body.get("moca_specid") not in (None, ""):
                    specid = integer(body["moca_specid"], "moca_specid")
                    result = {"items": [{"moca_oid": 1001, "moca_specid": specid, "designation": "Demonstration 1001"}],
                              "lane": None, "read_only": True, "has_more": False, "next_after": None}
                else:
                    items = [{"moca_oid": n, "moca_specid": n + 10000, "designation": f"Demonstration {n}"}
                             for n in range(1001, 1007)]
                    if body.get("lane") == "all":
                        demo_lanes = ("spiff", "spiffstacker", "sublimeaperture")
                        for index, item in enumerate(items):
                            item["lane"] = demo_lanes[index % len(demo_lanes)]
                    result = {"items": items, "has_more": False, "next_after": None}
            else:
                result = demo_item(body)
        else:
            auth = credentials()
            native_input = moshpit.requested(body)
            if native_input and auth["user"] != "management":
                raise ReviewError("MOSHPIT spectra require management access.", 403)
            if operation in {"preview", "submit", "undo", *motion_writes}:
                require_management(auth)
            with connection(auth) as (conn, cur):
                if operation == "context":
                    result = {"role": auth["user"], "can_write": auth["user"] == "management",
                              "lanes": LANES, "classifications": CLASSIFICATIONS}
                elif native_input and operation in {"queue", "queue-count"}:
                    result = moshpit.queue(cur, body, operation == "queue-count")
                elif native_input and operation == "analyze":
                    result = moshpit.analyze(cur, body)
                elif native_input and operation == "preview":
                    result = moshpit.prepare(cur, auth, body)
                elif operation in {"queue", "queue-count"}:
                    body["_canonical"] = quality.has_spectrum_reviews(cur)
                    result = queue(cur, body, count_only=operation == "queue-count", management=auth["user"] == "management")
                elif operation == "analyze":
                    body["_canonical"] = quality.has_spectrum_reviews(cur)
                    result = analyze(cur, body)
                elif operation == "motion-context":
                    result = motion.context(cur, body)
                elif operation == "motion-preview":
                    result = motion.prepare(cur, auth, body)
                elif operation == "motion-submit":
                    result = motion.submit(conn, cur, auth, body)
                elif operation == "motion-undo":
                    result = motion.undo(conn, cur, auth, body)
                elif operation == "preview":
                    result = prepare(cur, body, auth)
                elif operation == "submit":
                    result = submit(conn, cur, auth, body)
                else:
                    result = undo(conn, cur, auth, body)
        if operation in {"context", "queue", "queue-count"}:
            result["queue_filter_version"] = QUEUE_FILTER_VERSION
        if operation == "context":
            result["write_policy_version"] = WRITE_POLICY_VERSION
            result["motion_policy_version"] = motion.VERSION
        return jsonify({"ok": True, **clean(result)})
    except ReviewError as exc:
        return jsonify(ok=False, error=str(exc)), exc.status
    except HTTPException as exc:
        return jsonify(ok=False, error=exc.name), exc.code
    except pymysql.MySQLError as exc:
        code = exc.args[0] if exc.args else None
        if code in {1044, 1045, 1142}:
            message, status = "Credentials were rejected or lack permission for this operation.", 403
        elif code in {1205, 1213}:
            message, status = "The database is busy. Reload this object and try again.", 409
        else:
            message, status = "Database request failed. Reload to check its state before retrying; no submission is assumed successful.", 503
        # Do not log/return raw DB exceptions (may contain SQL, user or password).
        return jsonify(ok=False, error=message), status
    except Exception:
        # No traceback or request logging; these routes must not persist credentials.
        return jsonify(ok=False, error="Review request failed. Reload the object and try again."), 500
