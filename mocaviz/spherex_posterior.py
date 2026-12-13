"""Spectral-type inference on the whole grid, independent of plot/rank cuts."""
from collections import Counter

import numpy as np
from scipy.special import log_ndtr, logsumexp, ndtr
from scipy.optimize import brentq
from scipy.ndimage import median_filter

from . import spherex_reddening as dust
from .spherex_native_fit import NativeTemplateGrid

VERSION = "spex_marginal_v1"
AV_SCALE = 1.
LATE_THRESHOLD = .10


def av_prior(enabled, scale=AV_SCALE, step=.1):
    """Trapezoidal masses for a half-Cauchy prior truncated at MAX_AV."""
    if not enabled:
        return np.zeros(1), np.ones(1)
    if not np.isfinite(scale) or scale <= 0 or not .005 <= step <= 1:
        raise ValueError("Invalid A_V prior scale or integration step")
    av = np.linspace(0., dust.MAX_AV, round(dust.MAX_AV / step) + 1)
    mass = 1. / (1. + (av / scale)**2)
    mass[[0, -1]] *= .5
    return av, mass / mass.sum()


def _log_evidence(wave, data, error, models, av, scatter=.10, corr=.10, length=.10):
    """Integrate a positive amplitude under a common correlated Gaussian model.

    An exponential covariance in ln(lambda) has a scalar Markov representation.
    Whiten both the data and every trial shape with the same innovations filter.
    Accumulate inner products without forming a pixel x template x A_V cube.
    """
    n = len(wave)
    continuum = median_filter(data * wave**2, size=5, mode="nearest") / wave**2
    envelope = np.maximum(np.abs(continuum), .02 * np.median(np.abs(continuum)))
    excess = np.maximum(0., np.abs(data - continuum) - 3. * np.hypot(error, .15 * envelope))
    variance = error**2 + (scatter * envelope)**2 + excess**2
    h = corr * envelope
    rho = np.exp(-np.diff(np.log(wave), prepend=np.log(wave[0])) / length)
    # State, variance of the smooth residual, and weighted inner products.
    cross = np.zeros((len(models), len(av)))
    norm = np.zeros_like(cross)
    estimate, expected, var = np.zeros_like(cross), 0., 1.
    k = -.4 * np.log(10.) * dust.extinction_ratio(wave / 1e4)
    for i in range(n):
        estimate *= rho[i]
        expected *= rho[i]
        var = 1. + (var - 1.) * rho[i]**2
        v = variance[i] + h[i]**2 * var
        dy = data[i] - h[i] * expected
        dm = models[:, i, None] * np.exp(k[i] * av) - h[i] * estimate
        cross += dm * (dy / v)
        norm += dm * dm / v
        gain = h[i] * var / v
        estimate += gain * dm
        expected += gain * dy
        var *= variance[i] / v
    # Each whitened template has unit length. A broad shared half-normal prior
    # on total S/N removes arbitrary flux units and template normalization.
    tau2 = 100. * n
    z = cross / np.sqrt(norm * (1. + 1. / tau2))
    # Common factors, including the data norm and prior determinant, cancel.
    return .5 * z**2 + log_ndtr(z)


def infer(rows, templates, options=None, *, av_scale=AV_SCALE, step=.1):
    """Return marginal masses for each template and A_V on a common pixel mask."""
    grid = templates if isinstance(templates, NativeTemplateGrid) else NativeTemplateGrid(templates)
    settings = options or {}
    data = np.asarray([[r.get(k) for k in ("wavelength_angstrom", "flux_flambda", "flux_flambda_unc")]
                       for r in rows if not r.get("ignored")], float).reshape((-1, 3))
    w, y, e = data.T
    use = np.isfinite(data).all(axis=1) & (e > 0) & (w >= grid.minimum) & (w <= grid.maximum)
    w, y, e = data[use][np.argsort(w[use], kind="stable")].T
    if len(w) < 3 or w[0] == w[-1]:
        return None
    av, mass = av_prior(settings.get("fit_reddening", True), av_scale, step)
    logp = _log_evidence(w, y, e, grid.project(w), av)
    # Split a type/grid's prior among its empirical realizations. All galaxy
    # labels share a contaminant bucket regardless of their numeric sentinel.
    kind, number, odds, keys = [], [], [], []
    for t in grid.templates:
        stellar = "galaxy" not in str(t["spectral_type"]).lower()
        family = str(t.get("grid_type") or "").strip().lower()
        spt = float(t["spectral_type_number"])
        kind.append(stellar)
        number.append(spt)
        keys.append((spt, family) if stellar else ("galaxy",))
        odds.append(1. if family == "field" else
                    settings.get("nonfield_extreme_odds_k", 500000.) if family in
                    {"extreme subdwarfs", "extremely low gravity"} else
                    settings.get("nonfield_odds_k", 500.))
    counts = Counter(keys)
    prior = 1. / (np.array(odds) * [counts[k] for k in keys])
    logp += np.log(mass)[None, :] + np.log(prior / prior.sum())[:, None]
    total = logsumexp(logp)
    logbf = float(total + np.log(2.) - .5 * np.log1p(100. * len(w)))
    return np.array(kind), np.array(number), av, np.exp(logp - total), len(w), logbf


def _quantiles(x, mass):
    """Interpolate through cell centers, including a point mass at zero when off."""
    if len(x) == 1:
        return [float(x[0])] * 3
    center = np.cumsum(mass) - .5 * mass
    return np.interp([.16, .5, .84], center / mass.sum(), x).tolist()


def set_scatter(p, best, reddened=False):
    """Convolve the discrete stellar posterior with within-type scatter.

    The one-number error for a stored template is RMS about that specific
    label. This includes disagreement between the fit and the posterior.
    """
    if not p or not p.get("types"):
        return
    types = np.array([item["sptn"] for item in p["types"]])
    prob = np.array([item["probability"] for item in p["types"]])
    prob /= prob.sum()
    # Coarse empirical allowances, chosen from comparison to published types.
    # A high-confidence screen receives the wider allowance even before review.
    wide = reddened or p["av_q16"] >= 1.
    sigma = 4. if wide else 1.
    mu = float(prob @ types)
    variance = float(prob @ (types - mu)**2)
    def quantile(q):
        return float(brentq(lambda x: prob @ ndtr((x - types) / sigma) - q,
                            types.min() - 10 * sigma, types.max() + 10 * sigma))
    p.update(scatter_subtypes=sigma, sptn_mean=mu, grid_sigma=variance**.5,
             sptn_sigma=(variance + sigma**2)**.5, sptn_q16=quantile(.16),
             sptn_median=quantile(.50), sptn_q84=quantile(.84), best_type_rms=None)
    if best and "galaxy" not in str(best.get("spectral_type")).lower():
        p["best_type_rms"] = (variance + sigma**2 + (mu - float(best["spectral_type_number"]))**2)**.5


def summarize(fit, rows, templates, *, av_scale=AV_SCALE, reddened=False,
              threshold=LATE_THRESHOLD, full=False, step=.1):
    """Compute model probabilities before any display or candidate cut."""
    if not 0 < threshold <= 1:
        raise ValueError("L0+ probability threshold must be in (0, 1]")
    grid = templates if isinstance(templates, NativeTemplateGrid) else NativeTemplateGrid(templates)
    settings = fit["options"]
    result = infer(rows, grid, settings, av_scale=av_scale, step=step)
    if result is None:
        return None
    stellar, numbers, av, weights, n, logbf = result
    weights /= weights.sum()
    mass = weights.sum(axis=1)
    late = stellar & (numbers >= 10.)
    p_late = float(np.clip(mass[late].sum(), 0., 1.))
    p_galaxy = float(np.clip(mass[~stellar].sum(), 0., 1.))
    bracket = bool(late.any() and (stellar & ~late).any())
    signal = n >= 8 and logbf >= np.log(10.)
    enabled = bool(settings.get("fit_reddening", True))
    p = dict(version=VERSION, prior="half-Cauchy" if enabled else "fixed zero",
             av_scale_mag=float(av_scale) if enabled else None, av_max_mag=dust.MAX_AV if enabled else 0.,
             n_pixels=int(n), p_galaxy=p_galaxy, p_l0_plus=p_late if bracket else None,
             log_bf_signal=logbf, signal_supported=bool(signal), candidate_threshold=float(threshold),
             candidate_l0_plus=bool(signal and bracket and p_late >= threshold and p_galaxy < .5),
             types=[], best_type_rms=None)
    if full:
        p["av_grid_mag"] = av.tolist()
        p["av_probability"] = weights.sum(axis=0).tolist()
        p["templates"] = [
            dict(id=int(t["id"]), label=t["spectral_type"], probability=float(mass[i]),
                 av_quantiles=_quantiles(av, weights[i]) if mass[i] > 1.e-100 else None)
            for i, t in enumerate(grid.templates)]
    if mass[stellar].sum() < 1.e-12:
        return p
    conditional = weights[stellar] / mass[stellar].sum()
    p["av_q16"], p["av_median"], p["av_q84"] = _quantiles(av, conditional.sum(axis=0))
    for value in np.unique(numbers[stellar]):
        by_av = conditional[numbers[stellar] == value].sum(axis=0)
        weight = float(by_av.sum())
        if weight > 1.e-100:
            p["types"].append(dict(sptn=float(value), probability=weight,
                                   av_quantiles=_quantiles(av, by_av)))
    p["types"].sort(key=lambda t: -t["probability"])
    set_scatter(p, fit.get("best"), reddened)
    return p


def attach(fit, rows, templates, classification=None):
    """Annotate a full reviewer fit without changing its overlay or ranking."""
    fit["posterior"] = summarize(fit, rows, templates, reddened=classification == "good_reddened")
    return fit
