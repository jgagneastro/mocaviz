"""Select the SPHEREx fitter using the spectrum's reduction provenance."""

from copy import copy

import numpy as np

from . import spherex_native_fit as native
from . import spherex_reddening as dust
from .spherex_autotype_core import DEFAULT_OPTIONS, fit_spectrum


def _native_av(wave, models, flux, error):
    """Optimize native Student-t scale and foreground A(V) jointly.

    Initialize each template on a coarse grid in the observed flux units.
    Each reweighted step solves for scale and change in extinction using
    the model and its derivative. All estimates are in observed sigma units.
    """
    sigma = np.maximum(error, .1 * np.abs(flux))
    y, x = flux / sigma, models / sigma
    k = -.4 * np.log(10.) * dust.extinction_ratio(wave / 1e4)
    if np.ptp(k) < 1e-6:
        return np.zeros(len(x))
    # A candidate screen multiplies the model projected onto the data.
    coarse = np.array([0., 2., 5., 9., 15., 25., 37., dust.MAX_AV])
    scores = []
    for trial in coarse:
        m = x * np.exp(trial * k)
        a = np.maximum((m * y).sum(-1) / (m * m).sum(-1), 0.)
        scores.append(np.log1p((y - a[:, None] * m)**2 / native.NU).sum(-1))
    av = coarse[np.argmin(scores, axis=0)]
    m = x * np.exp(av[:, None] * k)
    a = np.maximum((m * y).sum(-1) / (m * m).sum(-1), 0.)
    best_av = np.zeros(len(x))
    best = np.full(len(x), np.inf)
    for _ in range(20):
        residual = y - a[:, None] * m
        loss = np.log1p(residual**2 / native.NU).sum(-1)
        improved = (a > 0) & (loss < best)
        best_av[improved], best[improved] = av[improved], loss[improved]
        weight = 1. / (native.NU + residual**2)
        xx = weight * m * m
        xy = weight * m * y
        scale = np.maximum(0., xy.sum(-1) / xx.sum(-1))
        # Center d(log transmission)/dA_V so its weighted cross term
        # with the amplitude vanishes. Limit the step for curved models.
        pivot = (xx * k).sum(-1) / xx.sum(-1)
        z = k - pivot[:, None]
        denom = scale * (xx * z**2).sum(-1)
        step = np.divide((xy * z).sum(-1), denom, out=np.zeros_like(av), where=denom > 0)
        updated = np.clip(av + np.clip(step, -5., 5.), 0., dust.MAX_AV)
        a = scale * np.exp((av - updated) * pivot)
        av = updated
        m = x * np.exp(av[:, None] * k)
    return best_av


class NativeReviewGrid(native.NativeTemplateGrid):
    """Keep the shared campaign fitter and its cached projections intrinsic."""
    _av = None

    def project(self, wave):
        models = super().project(wave)
        if self._av is None:
            return models
        return models * dust.transmission(wave / 1e4, self._av[:, None])

    def fit(self, wave, flux, error, ignored=None, options=None, *, ranking_only=False):
        if not (options or {}).get("fit_reddening", DEFAULT_OPTIONS["fit_reddening"]):
            return super().fit(wave, flux, error, ignored, options, ranking_only=ranking_only)
        wave, flux, error = (np.asarray(v, float) for v in (wave, flux, error))
        if wave.ndim != 1 or wave.shape != flux.shape or wave.shape != error.shape:
            raise ValueError("Spectrum arrays must have equal one-dimensional shapes")
        use = ((wave >= self.minimum) & (wave <= self.maximum) &
               np.isfinite(flux) & np.isfinite(error) & (error > 0))
        if ignored is not None:
            use &= ~np.asarray(ignored, bool)
        if use.sum() < 8:
            raise ValueError("Fewer than eight valid points within common template coverage")
        # A queue reuses this grid. Never leak one source's dust into the next.
        screened = copy(self)
        screened._av = _native_av(wave[use], self.project(wave[use]), flux[use], error[use])
        result = native.NativeTemplateGrid.fit(
            screened, wave, flux, error, ignored, options, ranking_only=ranking_only)
        if not ranking_only:
            av = {t["id"]: float(v) for t, v in zip(self.templates, screened._av)}
            for match in result["matches"]:
                match.update(dust.parameters(av[match["moca_spherex_template_id"]]))
        return result


def native_fit_spectrum_rows(rows, templates, options=None, **kwargs):
    grid = templates if isinstance(templates, NativeReviewGrid) else NativeReviewGrid(templates)
    settings = {**DEFAULT_OPTIONS, **(options or {})}
    result = native.fit_spectrum_rows(rows, grid, settings, **kwargs)
    if settings["fit_reddening"]:
        for overlay, match in zip(result["overlays"], result["matches"]):
            dust.attenuate_overlay(overlay, match["av"])
    return result


def is_native_cube(meta):
    return (meta.get("moca_specpackid") == 76 and
            meta.get("data_reduction_pipeline") == "SUBLIME3C native DR1 cube aperture extraction")


def spectrum_fit(meta, spectrum, templates, options=None):
    if is_native_cube(meta):
        return native_fit_spectrum_rows(spectrum, templates, options)
    return fit_spectrum(spectrum, templates, options)
