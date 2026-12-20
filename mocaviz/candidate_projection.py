"""Project public set 32 measurements for display, independently of class selection.

The radial likelihood matches the model 32 public replay solver, including the
d^4 Jacobian and the two-step proper-motion variance inflation. Each group is
restricted to its own components. No object is rescored or written to MOCAdb.
"""

import numpy as np
from scipy.special import erfc, gammaincinv, ndtri
from .candidate_census import STAR

TGAL = np.array(
    [
        [-0.0548755604, -0.8734370902, -0.4838350155],
        [0.4941094279, -0.4448296300, 0.7469822445],
        [-0.8676661490, -0.1980763734, 0.4559837762],
    ]
)
SEED = 20261220


def components(cursor, names):
    axes = "xyzuvw"
    cols = [x + "_cen" for x in axes]
    cols += [x + y + "_prec" for i, x in enumerate(axes) for y in axes[i:]]
    cursor.execute(
        """SELECT moca_aid,coeff_amplitude,precision_determ,"""
        + ",".join(cols)
        + """
        FROM data_banyan_sigma_models
        WHERE moca_bsmdid=32 AND ignored=0 AND moca_aid<>'FIELD'
        ORDER BY moca_aid,coeff_index"""
    )
    return pack_models(cursor.fetchall(), names)


def pack_models(rows, names):
    keys = {k: i for i, k in enumerate(names)}
    host = np.asarray([keys[r[0]] for r in rows])
    count = np.bincount(host, minlength=len(keys))
    if not count.all() or np.any(np.diff(host) < 0):
        raise ValueError("Incomplete or unordered public model list")
    start = count.cumsum() - count
    values = np.array([r[1:] for r in rows], dtype=float)
    weight = np.where(count[host] == 1, 1.0, values[:, 0])
    weight = weight / np.add.reduceat(weight, start)[host]
    det, center = values[:, 1], values[:, 2:8]
    precision = np.empty((len(host), 6, 6))
    i, j = np.triu_indices(6)
    precision[:, i, j] = precision[:, j, i] = values[:, 8:]
    if (
        not np.isfinite(precision).all()
        or not np.isfinite(center).all()
        or not np.all(np.isfinite(weight + det) & (weight > 0) & (det > 0))
    ):
        raise ValueError("Invalid group precision or weight")
    var = np.diagonal(np.linalg.inv(precision), axis1=1, axis2=2)[:, 3:]
    if not (var > 0).all():
        raise ValueError("Nonpositive intrinsic variance")
    return count, start, np.log(weight) + 0.5 * np.log(det), center, precision, var


def geometry(ra, dec, pmra, pmdec, sra, sdec):
    """Return position and velocity rays, tangential speed per pc and its variance."""
    a, d = np.deg2rad(ra), np.deg2rad(dec)
    ca, sa, cd, sd = np.cos(a), np.sin(a), np.cos(d), np.sin(d)
    ray = np.column_stack((ca * cd, sa * cd, sd)) @ TGAL.T
    east = 0.004743717361 * np.column_stack((-sa, ca, np.zeros_like(sa))) @ TGAL.T
    north = 0.004743717361 * np.column_stack((-ca * sd, -sa * sd, cd)) @ TGAL.T
    tangent = east * pmra[:, None] + north * pmdec[:, None]
    variance = (east * sra[:, None]) ** 2 + (north * sdec[:, None]) ** 2
    # BANYAN uses its historical Galactic pole for position only.
    ap = a - np.deg2rad(192.8595)
    dp = np.deg2rad(27.12825)
    sinb = np.clip(np.sin(dp) * sd + np.cos(dp) * cd * np.cos(ap), -1.0, 1.0)
    lon = np.deg2rad(122.932) - np.arctan2(cd * np.sin(ap), (sd - np.sin(dp) * sinb) / np.cos(dp))
    cosb = np.sqrt(1 - sinb**2)
    xyz = np.column_stack((cosb * np.cos(lon), cosb * np.sin(lon), sinb))
    return xyz, ray, tangent, variance


def radial(host, geometry, measurements, models):
    count, start, prior, center, precision, var = models
    n = count[host]
    off = np.r_[0, np.cumsum(n)]
    row = np.repeat(np.arange(len(n)), n)
    k = start[host[row]] + np.arange(len(row)) - off[row]
    xyz, ray, tangent, variance = (v[row] for v in geometry)
    d, ed, rv, erv = (np.nan_to_num(v[row]) for v in measurements)
    wd = (ed > 0) / np.maximum(ed, 0.001) ** 2
    wr = (erv > 0) / np.maximum(erv, 0.001) ** 2
    prec = precision[k]

    def coefficients(scale):
        o = np.column_stack((np.zeros_like(ray), ray * scale))
        g = np.column_stack((xyz, tangent * scale))
        t = center[k].copy()
        t[:, 3:] *= scale
        po, pg, pt = (np.einsum("ijk,ik->ij", prec, v) for v in (o, g, t))

        def dot(a, b):
            return np.einsum("ij,ij->i", a, b)

        oo = dot(o, po) + wr
        og = dot(o, pg)
        ot = dot(o, pt) + wr * rv
        A = dot(g, pg) + wd - og**2 / oo
        B = dot(g, pt) + wd * d - og * ot / oo
        C = dot(t, pt) + wd * d * d + wr * rv * rv - ot**2 / oo
        # Solve A d² - B d - 4 = 0 without subtracting two large terms.
        root = np.sqrt(B * B + 16 * A)
        mode = np.where(B < 0, 8 / (root - np.minimum(B, 0)), (root + B) / (2 * A))
        return A, B, C, oo, mode

    initial = coefficients(1.0)[-1]
    inflate = 1 + variance * initial[:, None] ** 2 / var[k]
    A, B, C, oo, mode = coefficients(1 / np.sqrt(inflate))
    sigma = 1 / np.sqrt(A)
    x = -B * sigma
    x2 = x * x
    f = (
        np.sqrt(np.pi / 2) * (x2 * x2 + 6 * x2 + 3) * erfc(x / np.sqrt(2))
        - np.exp(-0.5 * x2) * x * (x2 + 5)
    ) / 24
    logweight = (
        prior[k]
        - 0.5 * np.log(oo)
        - 2.5 * np.log(0.5 * A)
        + 0.5 * (x2 - C - np.log(inflate).sum(axis=1))
        + np.log(np.maximum(f, 1e-318))
    )
    if not np.isfinite(mode + sigma + logweight).all():
        raise ValueError("Invalid component density")
    return off, np.column_stack((logweight, mode, sigma))


def uniform(ids, stream):
    """SplitMix64 counters indexed by object, invariant to order, sharding and filtering."""
    x = np.asarray(ids, dtype=np.uint64) + np.uint64(
        (SEED + (stream + 1) * 0x9E3779B97F4A7C15) % (1 << 64)
    )
    x = (x ^ (x >> 30)) * np.uint64(0xBF58476D1CE4E5B9)
    x = (x ^ (x >> 27)) * np.uint64(0x94D049BB133111EB)
    return (((x ^ (x >> 31)) >> 12).astype(float) + 0.5) / 2**52


def sample_radius(ids, mode, sigma):
    # Tangent envelopes touch the target at its mode. For broad distributions,
    # bound by Gamma(5,mode/4); otherwise by a Normal centered at the mode.
    # Both are exact rejection samplers. Negative proposed radii never survive.
    mode = np.asarray(mode, dtype=float)
    sigma = np.asarray(sigma, dtype=float)
    if not (np.isfinite(mode + sigma).all() and (mode > 0).all() and (sigma > 0).all()):
        raise ValueError("Undefined radial distribution")
    ids = np.asarray(ids)
    out = np.empty_like(mode)
    idx = np.arange(len(mode))
    for i in range(128):
        if not idx.size:
            return out
        u = uniform(ids[idx], 1 + 2 * i)
        m = mode[idx]
        s = sigma[idx]
        broad = m < 2 * s
        proposed = m + s * ndtri(u)
        proposed[broad] = m[broad] * gammaincinv(5, u[broad]) / 4
        with np.errstate(invalid="ignore", divide="ignore"):
            log_accept = 4 * (np.log(proposed / m) - (proposed - m) / m)
        log_accept[broad] = -0.5 * ((proposed[broad] - m[broad]) / s[broad]) ** 2
        keep = (proposed > 0) & (np.log(uniform(ids[idx], 2 + 2 * i)) <= log_accept)
        out[idx[keep]] = proposed[keep]
        idx = idx[~keep]
    raise ArithmeticError("No conditional distance accepted")


def combine(ids, offsets, output):
    """Sample the conditional component before its radius, preserving separated modes."""
    logweight, mode, sigma = output.T
    n = np.diff(offsets)
    if (n <= 0).any() or n.sum() != len(output) or len(n) != len(ids):
        raise ValueError("Incomplete mixture")
    q = np.exp(logweight - np.repeat(np.maximum.reduceat(logweight, offsets[:-1]), n))
    prob = q / np.repeat(np.add.reduceat(q, offsets[:-1]), n)
    opt = np.add.reduceat(prob * mode, offsets[:-1])
    chosen = offsets[:-1].copy()
    multi = np.where(n > 1)[0]
    for k in np.unique(n[multi]):
        ix = multi[n[multi] == k]
        cumulative = np.cumsum(prob[chosen[ix, None] + np.arange(k)], axis=1)
        cumulative[:, -1] = 1
        chosen[ix] += (uniform(ids[ix], 0)[:, None] >= cumulative).sum(axis=1)
    return opt, sample_radius(ids, mode[chosen], sigma[chosen])


def project(rows, keys, models):
    """Project one bounded block. Do not impute observed distances or RVs."""
    ids = np.array([r[0] for r in rows], dtype=np.uint32)
    hosts = np.array([keys[r[1]] for r in rows], dtype=np.uint16)
    fresh = np.array([int(r[2]) for r in rows], dtype=np.uint8)
    obs = np.asarray([r[3:] for r in rows], dtype=float).T
    if not np.isfinite(obs[:6]).all():
        raise ValueError("Invalid public astrometry")
    for j in (6, 8):
        absent = ~np.isfinite(obs[j]) | ~np.isfinite(obs[j + 1]) | (obs[j + 1] <= 0)
        obs[j : j + 2, absent] = np.nan
    geom = geometry(*obs[:6])
    off, params = radial(hosts, geom, obs[6:], models)
    opt, draw = combine(ids, off, params)
    out = np.empty(len(rows), dtype=STAR)
    out["oid"], out["host"] = ids, hosts
    out["flags"] = fresh + 2 * np.isfinite(obs[8]) + 4 * np.isfinite(obs[6])
    out["class_id"] = 3  # pending. Never assign class 2 from missing support files.
    out["ray"], out["tan"] = geom[1:3]
    out["rv"], out["adopted"] = obs[8], obs[6]
    out["opt"], out["draw"] = opt, draw
    return out
