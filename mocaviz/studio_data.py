"""Small projections for the linked canvas and SVG views."""
from flask import request, jsonify, abort, Response
from mocaviz import app as science, moca_session
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from collections import OrderedDict
from threading import Lock
from time import monotonic
import re, gzip


def public_engine():
    # The shared catalogue never inherits a session or server account.
    return science._engine(
        science._connection_string(
            {
                "user": "public",
                "pwd": science.DEFAULT_PASSWORD,
                "dbase": "mocadb",
                "host": "mocadb.ca",
                "port": "3306",
            }
        )
    )


def catalogue_engine():
    if moca_session.active():
        return science._engine(science._connection_string({}))
    return public_engine()


def calculation_sql(sql):
    # Only the private schema has both public and private calculations.
    return re.sub(r"/\*private:(\w+)\*/", lambda m: f" AND {m[1]}.is_public=0"
                  if moca_session.active() else "", sql)


MEMBERS = """
SELECT m.moca_oid, m.designation, m.moca_mtid, m.spectral_type, m.banyan_prob,
 m.x_pc, m.y_pc, m.z_pc,
 COALESCE(m.u_kms, IF(rv.id IS NULL,NULL,raw.u_kms)) AS u_kms,
 COALESCE(m.v_kms, IF(rv.id IS NULL,NULL,raw.v_kms)) AS v_kms,
 COALESCE(m.w_kms, IF(rv.id IS NULL,NULL,raw.w_kms)) AS w_kms,
 m.bmag-m.rmag AS bp_rp, m.gmag-m.dmod AS abs_g,
 m.prot_days, m.gaia_act,
 (SELECT 1000*MAX(w.ew_angstrom) FROM calc_equivalent_widths_combined w WHERE w.moca_oid=m.moca_oid AND w.moca_spid IN ('li','li_lowres') AND w.ignored=0/*private:w*/) AS ewli,
 (SELECT MIN(w.ew_angstrom) FROM calc_equivalent_widths_combined w WHERE w.moca_oid=m.moca_oid AND w.moca_spid IN ('ha','halpha','h_alpha') AND w.ignored=0/*private:w*/) AS ewha
FROM summary_all_members m
LEFT JOIN calc_uvw_raw raw ON raw.moca_oid=m.moca_oid AND raw.ignored=0/*private:raw*/
 AND m.u_kms IS NULL AND m.v_kms IS NULL AND m.w_kms IS NULL
LEFT JOIN calc_radial_velocities_combined rv ON rv.id=raw.combined_rv_id
 AND rv.moca_oid=m.moca_oid AND rv.ignored=0/*private:rv*/ AND rv.radial_velocity_kms IS NOT NULL
WHERE m.moca_aid=:aid AND m.moca_mtid IN ('BF','HM','CM','LM')
HAVING (x_pc IS NOT NULL AND y_pc IS NOT NULL AND z_pc IS NOT NULL)
    OR (u_kms IS NOT NULL AND v_kms IS NOT NULL AND w_kms IS NOT NULL)
    OR (bp_rp IS NOT NULL AND (abs_g IS NOT NULL OR prot_days IS NOT NULL OR gaia_act IS NOT NULL OR ewli IS NOT NULL OR ewha IS NOT NULL))
ORDER BY FIELD(m.moca_mtid,'BF','HM','CM','LM'),m.banyan_prob DESC,m.moca_oid LIMIT 10001
"""
MODEL = """
SELECT d.moca_bsmdid,d.coeff_amplitude,d.x_cen,d.y_cen,d.z_cen,d.u_cen,d.v_cen,d.w_cen,
 d.xx_covar,d.xy_covar,d.xz_covar,d.yy_covar,d.yz_covar,d.zz_covar,
 d.uu_covar,d.uv_covar,d.uw_covar,d.vv_covar,d.vw_covar,d.ww_covar
FROM data_banyan_sigma_models d JOIN moca_banyan_sigma_models b USING(moca_bsmdid)
WHERE d.moca_aid=:aid AND b.adopted=1 AND d.ignored=0
ORDER BY d.moca_bsmdid DESC,d.coeff_index
"""
OBJECT = """
SELECT mo.moca_oid,mo.designation,'Target' AS moca_mtid,s.spectral_type,NULL AS banyan_prob,
 x.x_pc,x.y_pc,x.z_pc,v.u_kms,v.v_kms,v.w_kms,
 g.phot_bp_mean_mag-g.phot_rp_mean_mag AS bp_rp,
 IF(g.parallax>0,g.phot_g_mean_mag+5*LOG10(g.parallax)-10,NULL) AS abs_g,
 r.prot_days,NULL AS gaia_act,NULL AS ewli,NULL AS ewha
FROM moca_objects mo LEFT JOIN data_spectral_types s ON s.moca_oid=mo.moca_oid AND s.adopted=1 AND s.ignored=0
LEFT JOIN calc_xyz x ON x.moca_oid=mo.moca_oid AND x.ignored=0/*private:x*/
LEFT JOIN calc_uvw_raw v ON v.moca_oid=mo.moca_oid AND v.ignored=0/*private:v*/
 AND EXISTS (SELECT 1 FROM calc_radial_velocities_combined cr
             WHERE cr.id=v.combined_rv_id AND cr.moca_oid=v.moca_oid AND cr.ignored=0/*private:cr*/ AND cr.radial_velocity_kms IS NOT NULL)
LEFT JOIN cat_gaiadr3 g ON g.moca_oid=mo.moca_oid
LEFT JOIN data_rotation_periods r ON r.moca_oid=mo.moca_oid AND r.adopted=1 AND r.ignored=0
WHERE mo.moca_oid=:oid LIMIT 1
"""
DWARFS = """
SELECT mo.moca_oid, mo.designation, s.spectral_type, s.spectral_type_number,
 j.magnitude, j.magnitude_unc, k.magnitude, k.magnitude_unc
FROM moca_objects mo
JOIN data_spectral_types s ON s.moca_oid=mo.moca_oid AND s.adopted=1 AND s.ignored=0
JOIN data_photometry j ON j.moca_oid=mo.moca_oid AND j.moca_psid='tmass_jmag' AND j.adopted=1 AND j.ignored=0
JOIN data_photometry k ON k.moca_oid=mo.moca_oid AND k.moca_psid='tmass_ksmag' AND k.adopted=1 AND k.ignored=0
WHERE s.photometric_estimate=0 AND s.spectral_type_number>=7
AND j.magnitude IS NOT NULL AND k.magnitude IS NOT NULL AND j.magnitude_unc>0 AND k.magnitude_unc>0
"""


def data_for(aid, oid, brown):
    with catalogue_engine().connect() as conn:

        def rows(sql):
            return conn.execute(text(calculation_sql(sql)), dict(aid=aid, oid=oid)).fetchall()

        if brown:
            data = rows(
                DWARFS
                + (
                    " AND mo.moca_oid=:oid LIMIT 1"
                    if oid
                    else " ORDER BY mo.moca_oid LIMIT 2501"
                )
            )
            seen = {}
            for i, n, sp, s, j, ej, k, ek in data:
                seen[i] = dict(
                    id=i,
                    n=n,
                    sp=sp,
                    j=float(j),
                    ej=float(ej),
                    ks=float(k),
                    ek=float(ek),
                    z=[float(s), float(j - k)],
                )
            return dict(d=list(seen.values())[:2500], truncated=len(seen) > 2500)
        data = rows(OBJECT if oid else MEMBERS)
        members = {}
        for r in data[:10000]:
            if r[0] in members:
                continue
            values = [float(x) if x is not None else None for x in r[4:]]
            members[r[0]] = dict(
                id=r[0],
                n=r[1],
                k=r[2],
                sp=r[3],
                b=values[0],
                v=values[4:7] + values[1:4],
                z=values[7:9],
                prot=values[9],
                activity=values[10],
                li=values[11],
                ha=values[12],
            )
        if oid:
            return dict(a=list(members.values()))
        parts = [
            {k: float(v) if v is not None else None for k, v in r._mapping.items()}
            for r in rows(MODEL)
        ]
        return dict(
            aid=aid,
            a=list(members.values()),
            components=[
                x for x in parts if x["moca_bsmdid"] == parts[0]["moca_bsmdid"]
            ],
            truncated=len(data) > 10000,
        )


# Cache at group granularity. An object link only needs a point lookup
# when its star is missing from the catalogue. Never duplicate whole
# catalogues for links with different OIDs or wait under a global lock.
cache = OrderedDict()
cache_lock = Lock()
locks = [Lock() for i in range(19)]


def cached(aid, oid, brown):
    key = (moca_session.active(), "" if oid or brown else aid, oid, brown)
    with locks[hash(key) % len(locks)]:
        with cache_lock:
            if key in cache:
                expiry, entry = cache[key]
                if expiry > monotonic():
                    cache.move_to_end(key)
                    return entry, "HIT"
                del cache[key]
        data = data_for(aid, oid, brown)
        points = data["d" if brown else "a"]
        ids = frozenset(point["id"] for point in points)
        encoded = None
        if not oid:
            raw = jsonify(ok=True, source="MOCAdb", **data).get_data()
            encoded = gzip.compress(raw, compresslevel=3, mtime=0)
        entry = (data, ids, encoded)
        with cache_lock:
            cache[key] = (monotonic() + 300, entry)
            while len(cache) > 12:
                cache.popitem(last=False)
        return entry, "MISS"


def lab():
    aid = request.args.get("asso", "BPMG").strip()
    if not re.fullmatch(r"[\w .()+/-]{1,48}", aid):
        abort(400)
    oid = request.args.get("oid", 0, type=int)
    if not 0 <= oid <= 9999999999999:
        abort(400)
    brown = request.args.get("catalog") == "dwarfs"
    (data, ids, encoded), status = cached(aid, 0, brown)
    if oid and oid not in ids:
        (target, _, _), _ = cached(aid, oid, brown)
        k = "d" if brown else "a"
        if target[k]:
            data = {**data, k: target[k] + data[k]}
            encoded = None
        else:
            data = {**data, "missing_target": True}
            encoded = None
    if encoded and request.accept_encodings["gzip"] > 0:
        result = Response(encoded, mimetype="application/json")
        result.headers["Content-Encoding"] = "gzip"
    else:
        result = jsonify(ok=True, source="MOCAdb", **data)
    result.vary.add("Accept-Encoding")
    result.headers["X-MOCA-Response-Cache"] = status
    return result


def spectrum(oid):
    with catalogue_engine().connect() as conn:
        return conn.execute(
            text(
                """SELECT m.moca_specid FROM moca_spectra m WHERE m.moca_oid=:oid AND COALESCE(m.ignored,0)=0
         AND EXISTS(SELECT 1 FROM data_spectra s WHERE s.moca_specid=m.moca_specid AND s.wavelength_angstrom IS NOT NULL
           AND s.flux_flambda IS NOT NULL AND COALESCE(s.ignored,0)=0)
         ORDER BY m.moca_specid DESC LIMIT 1"""
            ),
            dict(oid=oid),
        ).scalar()
