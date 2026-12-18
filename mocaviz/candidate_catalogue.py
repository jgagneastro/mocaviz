"""Public BSMDID 32 sample for the direct-link edition of the Space Explorer."""
from __future__ import annotations

import datetime
import fcntl
import gzip
import hashlib
import json
import math
import os
from pathlib import Path
import stat
import struct
import tempfile
import threading
import time

import pymysql
from flask import Response, abort, current_app, jsonify, send_file, request

# Initial public pilot predates the single search provenance used subsequently.
PILOT = (6388423, 6388424, 6388426, 6388427, 6388430, 6388432, 6388636, 6388637, 6388638, 6388639, 6388640, 6388641, 6388642, 6388643, 6388644, 6388645, 6388646, 6388649, 6388650, 6388652, 6388655, 6388657, 6388659, 6388660, 6388661, 6388662)
ORIGIN = "Gaia DR4 BANYAN Sigma candidate search, Dec 2026"
# Two pilot sources lack an explicit Gaia astrometric quality flag.
# Hold them out of both populations until they can be reviewed.
PILOT_HOLD = (6388426, 6388432)
HOUR = 3600
# Little-endian, 32 bytes per star. Numeric IDs, no names or query strings.
STAR = struct.Struct("<I H B B 6f")


def connect_public():
    # Dedicated public account, including in a signed-in browser or a background job.
    from .app import DEFAULT_USERNAME, DEFAULT_PASSWORD, DEFAULT_DBNAME
    if DEFAULT_DBNAME != "mocadb":
        raise RuntimeError("Public catalogue unavailable")
    return pymysql.connect(host="mocadb.ca", port=3306, user=DEFAULT_USERNAME,
                           password=DEFAULT_PASSWORD, database="mocadb", charset="utf8mb4",
                           autocommit=False, connect_timeout=8, read_timeout=180)


def hosts(c):
    c.execute("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY")
    c.execute("SELECT moca_bsmdid FROM moca_banyan_sigma_models WHERE moca_bsmdid=32")
    if c.fetchone() != (32,):
        raise LookupError("Missing public model set")
    c.execute("""SELECT DISTINCT moca_aid FROM data_banyan_sigma_models
        WHERE ignored=0 AND moca_bsmdid=32 AND moca_aid<>'FIELD' ORDER BY moca_aid""")
    return [a for a, in c.fetchall()]


def query(c):
    c.execute("""SELECT b.moca_oid,b.best_ya,
              (COALESCE(o.origin=%s,0) OR o.moca_oid IN %s),
              b.combined_rv_id IS NOT NULL,b.distance_id IS NOT NULL,
              b.x_opt,b.y_opt,b.z_opt,b.u_opt,b.v_opt,b.w_opt
          FROM calc_banyan_sigma b JOIN moca_objects o USING(moca_oid)
          WHERE b.moca_bsmdid=32 AND b.max_observables=1 AND b.ya_prob>=90
            AND b.moca_oid NOT IN %s
            AND b.best_ya IN (SELECT moca_aid FROM data_banyan_sigma_models
                WHERE moca_bsmdid=32 AND ignored=0 AND moca_aid<>'FIELD')""",
          (ORIGIN, PILOT, PILOT_HOLD))


def pack(c, names, out):
    # Never render an inferred radial velocity as a measurement. In the
    # browser, the component parallel to XYZ is removed before drawing a line.
    keys = {name: i for i, name in enumerate(names)}
    if not 0 < len(keys) < 65536:
        raise ValueError("Missing public host list")
    stamp = datetime.datetime.now(datetime.timezone.utc).isoformat()
    header = json.dumps(dict(version=1, model=32, hosts=names, date=stamp),
                        separators=(",", ":")).encode()
    header += b" " * (-len(header) % 4)
    out.write(struct.pack("<I", len(header)) + header)
    seen = set()
    buffer = bytearray()
    for oid, aid, new, rv, dist, *pos in c:
        if aid not in keys or not all(x is not None and math.isfinite(x) for x in pos):
            raise ValueError("Invalid candidate position or host")
        if oid in seen:
            raise ValueError("Ambiguous maximum-observables classification")
        seen.add(oid)
        flags = int(new) | (int(rv) << 1) | (int(dist) << 2)
        buffer.extend(STAR.pack(oid, keys[aid], flags, 0, *pos))
        if len(buffer) >= 262144:
            out.write(buffer)
            buffer.clear()
    out.write(buffer)
    if not seen:
        raise ValueError("No published candidates")
    return len(seen)


def host_revision(names):
    scope = (names, ORIGIN, PILOT, PILOT_HOLD)
    return hashlib.sha256(json.dumps(scope, separators=(",", ":")).encode()).hexdigest()[:24]


def refresh(directory, lock, log, revision):
    """Replace only a complete public snapshot. Single writer across Passenger processes."""
    tmp = directory / "building"
    try:
        with connect_public() as db:
            with db.cursor() as cursor:
                names = hosts(cursor)
                # A model was added or retired while this worker was starting.
                if host_revision(names) != revision:
                    return
            with db.cursor(pymysql.cursors.SSCursor) as cursor:
                query(cursor)
                with gzip.open(tmp, "wb", compresslevel=1) as stream:
                    pack(cursor, names, stream)
        tmp.replace(directory / "points.gz")
        (directory / "failed").unlink(missing_ok=True)
    except Exception as exc:
        log.error("Public candidate build failed (%s)", type(exc).__name__)
        tmp.unlink(missing_ok=True)
        (directory / "failed").touch()
    finally:
        lock.close()


def age(path):
    try:
        return time.time() - path.stat().st_mtime
    except FileNotFoundError:
        return math.inf


def points():
    # A long public query is shared across visitors. The first page can
    # display the model map and poll without holding a Passenger request open.
    # An indexed point references the ordered host list. Invalidate the
    # snapshot on a change in hosts or candidate eligibility, even within the hour.
    with connect_public() as db, db.cursor() as cursor:
        names = hosts(cursor)
    if not names:
        abort(503)
    revision = host_revision(names)
    directory = Path(tempfile.gettempdir()) / f"mocaviz-candidates-v2-{os.geteuid()}-{revision}"
    directory.mkdir(mode=0o700, exist_ok=True)
    st = directory.lstat()
    if st.st_uid != os.geteuid() or not stat.S_ISDIR(st.st_mode) or st.st_mode & 0o077:
        abort(503)
    path = directory / "points.gz"
    failed = directory / "failed"
    if age(path) > HOUR and age(failed) > 120:
        lock = (directory / "writer.lock").open("a")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            lock.close()
        else:
            if age(path) > HOUR:
                threading.Thread(target=refresh, args=(directory,lock,current_app.logger,revision),
                                 name="public-candidate-cache", daemon=True).start()
            else:
                lock.close()
    if age(path) > 2 * HOUR:
        return jsonify(wait=True), (503 if age(failed) < 120 else 202), {"Retry-After": "6", "Cache-Control":"no-store"}
    if request.accept_encodings["gzip"] > 0:
        res = send_file(path, mimetype="application/octet-stream", conditional=False, etag=False)
        res.headers["Content-Encoding"] = "gzip"
    else:
        with gzip.open(path, "rb") as data:
            res = Response(data.read(), mimetype="application/octet-stream")
    res.headers.update({"Vary":"Accept-Encoding","Cache-Control":"private, no-store",
                        "X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex"})
    return res
