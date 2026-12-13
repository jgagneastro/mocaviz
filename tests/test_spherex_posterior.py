"""Offline reference checks for the SPHEREx spectral-type posterior."""
import unittest

import numpy as np
from scipy.special import log_ndtr

from mocaviz import spherex_reddening as dust
from mocaviz import spherex_posterior as model
from mocaviz import spherex_review as review


def ambiguous():
    w = np.linspace(1.05, 4.9, 60)
    f = (1 + .12 * np.sin(10 * w)) / w**2
    red = f * dust.transmission(w, 1.5)
    templates = [
        dict(moca_spherex_template_id=tid, spectral_type=label, spectral_type_number=number,
             grid_type="field", wavelength_angstrom=x * 1.e4, flux_flambda=y)
        for tid, label, number, flux in [(1, "M8", 8, f), (2, "L0", 10, red)]
        for x, y in zip(w, flux)]
    rows = [dict(data_spectra_id=i, wavelength_angstrom=x * 1.e4, flux_flambda=y,
                 flux_flambda_unc=.025 * y, ignored=0) for i, (x, y) in enumerate(zip(w, red))]
    return rows, templates


class PosteriorTests(unittest.TestCase):
    def test_extinction_mixes_types_and_increases_error(self):
        rows, t = ambiguous()
        best = dict(spectral_type="L0", spectral_type_number=10.)
        off, on = [model.summarize(dict(options={"fit_reddening": flag}, best=best), rows, t, full=True)
                   for flag in (False, True)]
        self.assertEqual(off["av_grid_mag"], [0.])
        self.assertGreater(off["p_l0_plus"], .98)
        self.assertTrue(.10 < on["p_l0_plus"] < .90)
        self.assertTrue(on["candidate_l0_plus"])
        self.assertAlmostEqual(sum(on["av_probability"]), 1.)
        self.assertGreater(on["sptn_sigma"], off["sptn_sigma"])
        self.assertGreater(on["best_type_rms"], off["best_type_rms"])
        self.assertTrue(on["sptn_q16"] < on["sptn_median"] < on["sptn_q84"])
        finer = model.summarize(dict(options={}), rows, t, step=.025)
        self.assertAlmostEqual(finer["p_l0_plus"], on["p_l0_plus"], delta=.005)
        wider = model.summarize(dict(options={}), rows, t, av_scale=4)
        self.assertLess(wider["p_l0_plus"], on["p_l0_plus"])

    def test_repeated_standards_units_ignored_pixels_and_contaminants(self):
        rows, t = ambiguous()
        fit = dict(options={})
        p = model.summarize(fit, rows, t)
        rows.append(dict(rows[0], ignored=1, flux_flambda=-1.e5))
        copies = [dict(x, moca_spherex_template_id=3, flux_flambda=x["flux_flambda"]*1.e-17)
                  for x in t if x["moca_spherex_template_id"] == 1]
        p2 = model.summarize(fit, rows, t + copies)
        self.assertAlmostEqual(p["p_l0_plus"], p2["p_l0_plus"])
        galaxies = [dict(x, spectral_type="galaxy", spectral_type_number=-60.) for x in copies]
        p3 = model.summarize(fit, rows, t + galaxies)
        self.assertGreater(p3["p_galaxy"], 0)
        self.assertAlmostEqual(p3["sptn_mean"], p["sptn_mean"])
        self.assertLess(p3["p_l0_plus"], p["p_l0_plus"])
        self.assertIsNone(model.summarize(fit, rows, copies)["p_l0_plus"])
        blank = model.summarize(fit, [dict(r, flux_flambda=0.) for r in rows], t)
        self.assertFalse(blank["candidate_l0_plus"])

    def test_correlated_evidence_matches_dense_whitening(self):
        wave = np.array([1., 1.2, 1.2, 1.5, 2.]) * 1.e4
        av = np.array([0., 1., 3.])
        data = 1.e8 / wave**2
        error = .08 * data
        models = np.array([data, data[::-1]])
        cov = (.10**2 * np.outer(data, data) *
               np.exp(-np.abs(np.log(wave[:, None] / wave)) / .10))
        cov += np.diag(error**2 + (.10 * data)**2)
        chol = np.linalg.cholesky(cov)
        expected = []
        for m in models:
            screened = m * dust.transmission(wave / 1.e4, av[:, None])
            x = np.linalg.solve(chol, screened.T)
            z = (np.linalg.solve(chol, data) @ x) / np.sqrt((x*x).sum(axis=0) * 1.002)
            expected.append(.5*z*z + log_ndtr(z))
        np.testing.assert_allclose(model._log_evidence(wave, data, error, models, av), expected,
                                   rtol=1.e-11, atol=1.e-11)

    def test_submission_preview_uses_the_error_about_the_stored_type(self):
        item = review.demo_item({})
        p = item["fit"]["posterior"]
        self.assertGreaterEqual(p["best_type_rms"], 1.)
        row = review.make_spt(item, review.LANES["spiffstacker"], 0, 0, "test")
        self.assertAlmostEqual(row["spectral_type_unc"], p["best_type_rms"], places=3)
        self.assertIn(model.VERSION, row["comments"])
        red = review.make_spt(item, review.LANES["spiffstacker"], 0, 0, "test",
                              classification="good_reddened")
        self.assertGreaterEqual(red["spectral_type_unc"], 4.)
        self.assertEqual(p["scatter_subtypes"], 1.)


if __name__ == "__main__":
    unittest.main()
