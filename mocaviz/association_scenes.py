"""BANYAN Space and Traceback, using the website session and MOCAdb views."""
from __future__ import annotations

import datetime
import gzip
import hashlib
import json
import math
import threading
from collections import OrderedDict, defaultdict
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

import numpy as np
import pymysql
from flask import Blueprint, Response, abort, g, request, send_from_directory
from scipy.spatial import cKDTree
from scipy.special import ndtri
from scipy.stats import qmc

from . import moca_session

pages = Blueprint("scenes", __name__)
ROOT = Path(__file__).resolve().parent / "scenes"
ROUTES = {"banyan-space": "index.html", "traceback": "traceback.html", "dust-explorer": "dust.html"}
# The desktop viewer and the public editions use the same density conventions.
PALETTE = [
    "52dfd2",
    "ff876d",
    "b5a1ff",
    "ffd05c",
    "65baff",
    "f180be",
    "9ce96b",
    "fda854",
    "65ddff",
    "fe698d",
    "8b99ff",
    "e4ed7b",
    "50e5a1",
    "d389ff",
    "ffa1a8",
    "7ef4ef",
]
RGB = np.array([list(bytes.fromhex(h)) for h in PALETTE], float) / 255
DIFFERENCE = np.linalg.norm(RGB[:, None] - RGB, axis=2)
CLOUD = ndtri(qmc.Sobol(3, seed=1605).random_base2(12))
UPPER = np.triu_indices(3)


def colour_groups(groups):
    """Choose a consistent color per group, separating neighbors in both spaces."""
    count = len(groups)

    def neighbours(models):
        centers = np.array([g["center"] for g in models])
        radius = np.array([g["radius"] for g in models])
        dist, idx = cKDTree(centers).query(
            centers, k=list(range(1, min(48, count) + 1))
        )
        return idx, (radius[:, None] + radius[idx]) / np.maximum(dist, 0.01)

    idx, penalty = neighbours(groups)
    if all(g.get("kinematic") for g in groups):
        other, overlap = neighbours([g["kinematic"] for g in groups])
        idx, penalty = np.hstack((idx, other)), np.hstack((penalty, overlap))
    penalty = np.minimum(penalty, 4) ** 0.75
    chosen = np.full(count, -1, int)
    for i in np.argsort(-penalty.sum(1), kind="stable"):
        neighbor = chosen[idx[i]]
        seen = neighbor >= 0
        # Keep a little variety among isolated groups as well.
        offset = i * 7 % len(PALETTE)
        if np.any(seen):
            gaps = DIFFERENCE[neighbor[seen]] / penalty[i, seen, None]
            score = gaps.min(0) + 0.012 * gaps.mean(0).clip(max=3)
            offset = int((np.argmax(np.roll(score, -offset)) + offset) % len(PALETTE))
        chosen[i] = offset
        groups[i]["color"] = "#" + PALETTE[offset]


def covariance(comp):
    xx, xy, xz, yy, yz, zz = comp[-6:]
    return [[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]]


@lru_cache(maxsize=80000)
def mixture(components):
    """One 3D marginal of a GMM. Levels enclose 68% and 95% of integrated probability in 3-D.

    Drop the common (2 pi)^(-3/2) factor in both the thresholds and renderer.
    """
    raw = np.asarray(components, float)
    w = raw[:, 0]
    mu = raw[:, 1:4]
    cov = np.array([covariance(c) for c in components])
    if len(w) > 20:
        raise ValueError("Renderer supports at most twenty components")
    if not np.isfinite(raw).all() or min(w) <= 0 or abs(w.sum() - 1) > 0.002:
        raise ValueError(f"Invalid mixture weights or coordinates: {w}")
    w /= w.sum()
    eig = np.linalg.eigvalsh(cov)
    if eig.min() <= 0:
        raise ValueError("Non-positive marginal covariance")
    center = w @ mu
    widths = np.sqrt(eig[:, -1])
    delta = mu - center
    offset = np.linalg.norm(delta, axis=1)
    # Total covariance includes both internal widths and component separation.
    total_cov = np.einsum("i,ijk->jk", w, cov) + (delta.T * w) @ delta
    axes = np.sqrt(np.linalg.eigvalsh(total_cov))
    # Use the mixture rms to frame a group. Unlike a bounding box, a very
    # low-weight tail cannot dominate a zoom to a narrow cluster core.
    radius = np.sqrt(w @ (offset**2 + widths**2))
    norm = w / np.sqrt(np.prod(eig, axis=1))
    if len(w) == 1:
        levels = norm[0] * np.exp(
            -0.5 * np.array([3.5058823557681795, 7.814727903251179])
        )
    else:
        draws = (
            mu[:, None] + CLOUD @ np.linalg.cholesky(cov).transpose(0, 2, 1)
        ).reshape(-1, 3)
        density = np.zeros(len(draws))
        for m, inv, peak in zip(mu, np.linalg.inv(cov), norm):
            dx = draws - m
            density += peak * np.exp(-0.5 * np.einsum("ij,ij->i", dx @ inv, dx))
        order = np.argsort(density)
        mass = np.cumsum(np.repeat(w / len(CLOUD), len(CLOUD))[order])
        levels = density[order[np.searchsorted(mass, [0.32, 0.05])]]
    # Outside this union even the sum of all kernels falls below the 95% level.
    outer = widths * np.sqrt(2 * np.maximum(0, np.log(norm * len(w) / levels[1])))
    bound = np.max(offset + outer)
    return {
        "center": center.tolist(),
        "axes": axes.tolist(),
        "radius": float(radius),
        "bound": float(bound),
        "levels": levels.tolist(),
        "kernels": raw.tolist(),
    }


@dataclass
class GroupModel:
    """Keep both marginal kernels of a component paired with its weight."""

    spatial: list[tuple] = field(default_factory=list)
    velocities: list[tuple] = field(default_factory=list)
    velocity_covariances: list[tuple] = field(default_factory=list)
    cross: list[tuple] = field(default_factory=list)  # Rows X, Y, Z and columns U, V, W
    fit_count: int | None = None
    retained_rvs: int | None = None

    def validate_joint(self):
        """The conditional velocity and tangent map both need positive 6D kernels."""
        joint = np.empty((len(self.spatial), 6, 6))
        joint[:, :3, :3] = [covariance(k) for k in self.spatial]
        joint[:, 3:, 3:] = [covariance(c) for c in self.velocity_covariances]
        joint[:, :3, 3:] = np.asarray(self.cross).reshape(len(joint), 3, 3)
        joint[:, 3:, :3] = joint[:, :3, 3:].transpose(0, 2, 1)
        if not np.isfinite(joint).all():
            raise ValueError("Incomplete XYZUVW covariance")
        np.linalg.cholesky(joint)

    def kinematic(self):
        return mixture(
            tuple(
                (xyz[0], *v, *cov)
                for xyz, v, cov in zip(
                    self.spatial,
                    self.velocities,
                    self.velocity_covariances,
                )
            )
        )

    def motion(self):
        # Use all components and normalize the tabulated weights as in mixture().
        # An incomplete UVW centroid cannot describe the full association.
        weights = [c[0] for c in self.spatial]
        total = math.fsum(weights)
        uvw = None
        if (
            total > 0
            and len(weights) == len(self.velocities)
            and all(
                len(v) == 3 and all(x is not None and math.isfinite(x) for x in v)
                for v in self.velocities
            )
        ):
            uvw = [
                math.fsum(w * v for w, v in zip(weights, axis)) / total
                for axis in zip(*self.velocities)
            ]
        result = {"uvw": uvw}
        if self.retained_rvs is not None:
            result["retainedRVs"] = self.retained_rvs
        return result



def page(slug):
    lang = "fr" if request.args.get("lang") == "fr" else "en"
    doc = (ROOT / ROUTES[slug]).read_text(encoding="utf-8")
    doc = doc.replace('lang="en"', 'lang="'+lang+'"', 1)
    nav = f'<nav class="mv-nav"><a href="/?lang={lang}">‹ MoCAViz</a>'
    if slug != "dust-explorer":
        info = "traceback-explorer" if slug == "traceback" else "gaia-dr4-banyan-sigma-models"
        title = "Méthode" if lang == "fr" else "Methods"
        nav += f'<a href="https://mocadb.ca/{lang}/{info}" rel="noopener" target="_blank">{title}</a>'
    if moca_session.active():
        from .studio import tools, team_access
        from html import escape
        doc=doc.replace("<html ", "<html data-moca-session ",1)
        label = "Autres outils" if lang=="fr" else "Other tools"
        nav+=f'<details><summary>{label}</summary><div>'
        for name,item in tools.items():
            if name == slug:
                continue
            path = "/team/" if name in team_access.TEAM_TOOLS else "/"
            title = escape(item["title"][int(lang=="fr")])
            nav+=f'<a href="{path}{name}?lang={lang}">{title}</a>'
        nav+="</div></details>"
    nav += '</nav>'
    doc = doc.replace("</head>", '<link href="/scene-assets/navigation.css" rel="stylesheet"></head>')
    doc = doc.replace("</body>", nav + "</body>")
    res = Response(doc,mimetype="text/html")
    res.headers["Content-Security-Policy"] = "frame-ancestors 'self' https://mocadb.ca https://www.mocadb.ca"
    return res


@pages.get("/scene-assets/<name>")
def assets(name):
    if Path(name).suffix not in {".js", ".css", ".svg"}:
        abort(404)
    return send_from_directory(ROOT, name, max_age=900)


def database():
    # Deliberately ignore all client-supplied connection parameters and roles.
    from .app import _db_config
    if not getattr(g, "moca_dynamic", False):
        abort(403)
    private = moca_session.active()
    cfg = _db_config({})
    if cfg["dbname"] != (moca_session.PRIVATE if private else "mocadb"):
        abort(403)
    db = pymysql.connect(host=cfg["host"], user=cfg["username"], password=cfg["password"],
                         database=cfg["dbname"], port=int(cfg["port"]), connect_timeout=7,
                         read_timeout=55, charset="utf8mb4", autocommit=False)
    return db, private


def visible(cursor, private):
    visibility = "" if private else "WHERE moca_bsmdid <= 32"
    cursor.execute(f"""SELECT moca_bsmdid,model_name,adopted,DATE(created_timestamp)
            FROM moca_banyan_sigma_models {visibility} ORDER BY adopted DESC,moca_bsmdid DESC""")
    return {int(s):dict(key=str(s),name=n or f"BSMDID {s}",adopted=bool(int(a or 0)),
                        date=str(d or "—")) for s,n,a,d in cursor.fetchall()}


def manifest(c, releases):
    c.execute("""SELECT moca_bsmdid, COUNT(DISTINCT moca_aid)
                 FROM data_banyan_sigma_models WHERE ignored=0 AND moca_aid<>'FIELD'
                 GROUP BY moca_bsmdid""")
    counts = dict(c.fetchall())
    return dict(sets=[dict(row,count=counts[k]) for k,row in releases.items() if counts.get(k)],
                snapshot=datetime.datetime.now(datetime.timezone.utc).isoformat())


# Reference stars are from the released archive. Their measurements are never
# read from a private training file. Use one eligibility rule in both queries.
ROSTER = """
 FROM mechanics_banyan_sigma_model_inputs i JOIN moca_objects o ON o.moca_oid=i.moca_oid
 WHERE i.moca_bsmdid=23 AND i.flag='included'
 AND i.x_pc IS NOT NULL AND i.y_pc IS NOT NULL AND i.z_pc IS NOT NULL
 AND i.ra IS NOT NULL AND i.`dec` IS NOT NULL AND i.parallax IS NOT NULL
 AND i.parallax_unc>0 AND i.pmra IS NOT NULL AND i.pmdec IS NOT NULL
 AND i.pmra_unc>0 AND i.pmdec_unc>0"""
HAS_RV = """(i.radial_velocity IS NOT NULL AND COALESCE(i.radial_velocity_unc,0)>0
 AND i.u_kms IS NOT NULL AND i.v_kms IS NOT NULL AND i.w_kms IS NOT NULL)"""


def counts(c,private):
    c.execute(f"SELECT i.moca_aid,COUNT(*),SUM({HAS_RV})" + ROSTER
              + (" AND o.ignored=0" if private else "") + " GROUP BY i.moca_aid")
    return {aid:(int(n),int(v)) for aid,n,v in c.fetchall()}


def members(c,private,k,aid):
    c.execute("SELECT 1 FROM data_banyan_sigma_models WHERE moca_bsmdid=%s AND moca_aid=%s AND ignored=0 LIMIT 1",(k,aid))
    if not c.fetchone():
        abort(404)
    c.execute(f"""SELECT i.moca_oid,i.x_pc,i.y_pc,i.z_pc,
                i.ra,i.`dec`,i.parallax,i.parallax_unc,i.pmra,i.pmra_unc,i.pmdec,i.pmdec_unc,
                {HAS_RV},i.u_kms,i.v_kms,i.w_kms,i.radial_velocity,i.radial_velocity_unc"""
              + ROSTER + (" AND o.ignored=0" if private else "") + " AND i.moca_aid=%s ORDER BY i.moca_oid,i.id",(aid,))
    rows, observations = [], []
    for row in c:
        oid,x,y,z,*rest = row
        ra,de,p,ep,ma,ea,md,ed,rv,u,v,w,r,er = rest
        rows.append([str(oid),x,y,z]+([u,v,w] if rv else []))
        observations.append([ra,de,p,ep,ma,ea,md,ed,0,0,0,False,r if rv else None,er if rv else None])
    return dict(rows=rows, observations=observations)


def render(rows,info,stars):
    groups = []
    source = defaultdict(GroupModel)
    for aid,amplitude,n,*v in rows:
        group = source[aid]
        group.fit_count = int(n) if n else None
        group.spatial.append((float(amplitude or 1), *map(float,v[:9])))
        group.velocities.append(tuple(map(float,v[9:12])))
        group.velocity_covariances.append(tuple(map(float,v[12:18])))
        group.cross.append(tuple(map(float,v[18:])))
    invalid=[]
    for aid, group in source.items():
        try:
            model = mixture(tuple(group.spatial))
            kin = group.kinematic()
            group.validate_joint()
        except (ValueError, np.linalg.LinAlgError):
            invalid.append(aid)
            continue
        name,age = info.get(aid,(aid,None))
        n,moving = stars.get(aid,(0,0))
        groups.append(dict(id=aid, name=name or aid, age=float(age) if age and age>0 else None,
                           source="archive" if n else None, total=n,n=n,nUVW=moving,
                           n_defining_members=group.fit_count,kinematic=kin,cross=group.cross,
                           **model,**group.motion()))
    if groups:
        colour_groups(groups)
    return dict(groups=groups,invalid=invalid)


def encode(data):
    return gzip.compress(json.dumps(data,separators=(",",":"),allow_nan=False,
                         ensure_ascii=False,default=float).encode(),compresslevel=3,mtime=0)


_lock = threading.RLock()
_scenes = OrderedDict()


def scene(c,private,k, *, candidates=False):
    c.execute("""SELECT moca_aid,coeff_amplitude,ROUND(EXP(ln_nobj)),
    x_cen,y_cen,z_cen,xx_covar,xy_covar,xz_covar,yy_covar,yz_covar,zz_covar,
    u_cen,v_cen,w_cen,uu_covar,uv_covar,uw_covar,vv_covar,vw_covar,ww_covar,
    xu_covar,xv_covar,xw_covar,yu_covar,yv_covar,yw_covar,zu_covar,zv_covar,zw_covar
    FROM data_banyan_sigma_models WHERE ignored=0 AND moca_aid<>'FIELD' AND moca_bsmdid=%s
    ORDER BY moca_aid,coeff_index""",(k,))
    rows=c.fetchall()
    c.execute("""SELECT a.moca_aid,a.name,MAX(d.age_myr) FROM moca_associations a
         LEFT JOIN data_association_ages d ON d.moca_aid=a.moca_aid AND d.adopted=1 AND d.ignored=0
         GROUP BY a.moca_aid,a.name ORDER BY a.moca_aid""")
    info={a:(n,d) for a,n,d in c.fetchall()}
    stars={} if candidates else counts(c,private)
    # Only reuse numerical rendering work when this caller's complete query
    # produces the same rows. In particular a revoked login cannot hit its cache.
    key=(private,k,hashlib.sha256(repr((rows,info,stars)).encode()).digest())
    with _lock:
        if key not in _scenes:
            _scenes[key]=encode(render(rows,info,stars))
            if len(_scenes)>4:
                _scenes.popitem(last=False)
        _scenes.move_to_end(key)
        return _scenes[key]


@pages.get("/api/association-scenes")
@pages.get("/api/association-scenes/<int:k>")
@pages.get("/api/association-scenes/<int:k>/stars")
def data(k=None):
    db, private = database()
    try:
        with db.cursor() as c:
            c.execute("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY")
            allowed=visible(c,private)
            if k is None:
                blob=encode(manifest(c,allowed))
            elif k not in allowed:
                abort(404)
            elif request.path.endswith("/stars"):
                aid=request.args.get("id","")
                if not 0<len(aid)<=70 or aid.upper()=="FIELD":
                    abort(400)
                blob=encode(members(c,private,k,aid))
            else:
                blob=scene(c,private,k)
    finally:
        db.close()
    compress=request.accept_encodings["gzip"]>0
    res=Response(blob if compress else gzip.decompress(blob),mimetype="application/json")
    if compress:
        res.headers["Content-Encoding"]="gzip"
    res.headers["Vary"]="Cookie, Accept-Encoding"
    res.headers["Cache-Control"]="private, no-store"
    res.headers["X-Content-Type-Options"]="nosniff"
    return res


# Public textures only. Fail closed on substitution, missing paths or bad bytes.
# No request headers, cookies or user data are forwarded to the static host.
MAP_FILES = json.loads((ROOT / "map-checksums.json").read_text())
SOURCE = "https://mocaviz-dust.dreamylarch12.chatgpt.site/"


@pages.get("/scene-assets/dust/<name>")
def dust_assets(name):
    if Path(name).suffix not in {".js", ".css", ".svg"}:
        abort(404)
    return send_from_directory(ROOT / "dust", name, max_age=900)


@lru_cache(maxsize=12)
def _texture(name):
    from urllib.request import urlopen
    with urlopen(SOURCE + name, timeout=18) as src:
        data = src.read(16*1024*1024)
    if hashlib.sha256(data).hexdigest() != MAP_FILES[name]:
        raise ValueError("unexpected public map texture")
    return data


@pages.get("/published-dust/<path:name>")
def texture(name):
    if name not in MAP_FILES:
        abort(404)
    try:
        body = _texture(name)
    except (ValueError, OSError):
        abort(502)
    mime = {".json":"application/json",".bin":"application/octet-stream",".jpg":"image/jpeg"}
    res = Response(body, mimetype=mime[Path(name).suffix])
    res.set_etag(MAP_FILES[name])
    res.headers["Cache-Control"] = "public, max-age=86400"
    return res.make_conditional(request)

# Direct URL only. Keep this edition out of the public and team tool menus.
@pages.get("/banyan-candidates")
def public_candidates():
    res = page("banyan-space")
    doc = res.get_data(as_text=True)
    from . import candidate_census
    marker = "data-candidates data-census" + ("" if candidate_census.RELEASE else " data-live-members")
    doc = doc.replace("<html ", f"<html {marker} ", 1)
    doc = doc.replace("BANYAN Space Explorer", "BANYAN Candidate Explorer")
    doc = doc.replace(">Space Explorer</span>", ">Candidate Explorer</span>")
    doc = doc.replace("gaia-dr4-banyan-sigma-models", "gaia-dr4-banyan-sigma-candidates")
    doc = doc.replace("app.js?arms=1", "app.js?candidates=3")
    doc = doc.replace("</head>", '<meta name="robots" content="noindex"><link rel="stylesheet" href="/scene-assets/candidates.css?v=3"></head>')
    res.set_data(doc)
    res.headers["X-Robots-Tag"] = "noindex"
    res.headers["Cache-Control"] = "private, no-store"
    return res


@pages.get("/api/banyan-candidates/models")
def candidate_models():
    from .candidate_catalogue import connect_public, hosts
    with connect_public() as db, db.cursor() as c:
        if not hosts(c):
            abort(404)
        blob = scene(c,False,32,candidates=True)
    zipped = request.accept_encodings["gzip"] > 0
    res = Response(blob if zipped else gzip.decompress(blob),mimetype="application/json")
    if zipped:
        res.headers["Content-Encoding"] = "gzip"
    res.headers.update({"Vary":"Accept-Encoding", "Cache-Control":"private, no-store",
                        "X-Robots-Tag":"noindex"})
    return res


@pages.get("/api/banyan-candidates/points")
def candidate_points():
    from .candidate_catalogue import points
    return points()
