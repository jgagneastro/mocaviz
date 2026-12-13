"""Synthetic, offline checks of the two reviewer fit paths."""
import unittest

import numpy as np

from mocaviz import spherex_fit as fitting
from mocaviz import spherex_reddening as dust
from mocaviz import spherex_review as review
from mocaviz.spherex_native_fit import fit_rows_on_grid


CATALOG = {"moca_specpackid": 62}
NATIVE = {"moca_specpackid": 76, "data_reduction_pipeline": "SUBLIME3C native DR1 cube aperture extraction"}


def synthetic(av, *, signed=False):
    # Deliberately sample off the template knots. A smooth, intrinsically red
    # alternative resembles the observed slope but misses the absorption bands.
    wave = np.linspace(.78, 4.98, 80)
    intrinsic = (1.3 + .18 * np.sin(11 * wave) - .3 * np.exp(-((wave - 1.4) / .1)**2)) / wave**2
    red = (1.3 + .05 * np.cos(7 * wave)) * dust.transmission(wave, 6.) / wave**2
    templates = [
        dict(moca_spherex_template_id=tid, grid_type="field", spectral_type=spt,
             spectral_type_number=number, wavelength_angstrom=w * 1e4, flux_flambda=f)
        for tid, spt, number, model in [(1, "M4", 4, intrinsic), (2, "L5", 15, red)]
        for w, f in zip(wave, model)
    ]
    sample = wave[:-1] + .021
    flux = np.interp(sample, wave, intrinsic * wave**2) / sample**2
    flux *= 3.e-17 * dust.transmission(sample, av)
    rows = [dict(data_spectra_id=i, wavelength_angstrom=w * 1e4,
                 flux_flambda=f, flux_flambda_unc=.04 * f, ignored=0)
            for i, (w, f) in enumerate(zip(sample, flux))]
    rows[4].update(flux_flambda=1.e-12, ignored=1)
    if signed:
        rows[32].update(flux_flambda=-1.e-18, flux_flambda_unc=1.e-16)
    return rows, templates


class ForegroundTests(unittest.TestCase):
    def test_g23_against_dust_extinction_17(self):
        # G23(Rv=3.1, renorm=True)(w * astropy.units.micron)
        w = np.array([.55, .75, .9, 1., 1.025, 1.1, 1.25, 1.65, 2.2, 3.4, 4., 4.6, 5.])
        expected = [.998505968387, .652790746887, .485116354985, .395680326042,
                    .377145663351, .332974364347, .268462850325, .168177171879,
                    .103110029219, .047628664089, .036972715921, .031202397720, .028974589321]
        np.testing.assert_allclose(dust.extinction_ratio(w), expected, atol=1e-11, rtol=0)
        np.testing.assert_array_equal(dust.transmission(w, 0), np.ones_like(w))
        with self.assertRaises(ValueError):
            dust.extinction_ratio([8000., 20000.])

    def test_red_object_changes_type_and_preserves_observed_pixels(self):
        for meta in (CATALOG, NATIVE):
            rows, templates = synthetic(6., signed=True)
            off = fitting.spectrum_fit(meta, rows, templates, {"fit_reddening": False})
            on = fitting.spectrum_fit(meta, rows, templates)
            self.assertEqual(off["best"]["spectral_type"], "L5")
            self.assertNotIn("av", off["best"])
            self.assertEqual(on["best"]["spectral_type"], "M4")
            self.assertAlmostEqual(on["best"]["av"], 6., delta=.01)
            self.assertAlmostEqual(on["best"]["scale_s"] / 3.e-17, 1., delta=.002)
            self.assertLess(on["best"]["selection_score"], off["best"]["selection_score"])
            self.assertTrue(on["spectrum"]["flagged"][4])
            self.assertEqual(on["bad_pixel_ids"], [32] if meta == CATALOG else [])
            for key in ("flux", "error", "wavelength_um"):
                self.assertEqual(on["spectrum"][key], off["spectrum"][key])
            self.assertLess(on["spectrum"]["flux"][32], 0)
            for match, overlay in zip(on["matches"], on["overlays"]):
                self.assertEqual(match["av"], overlay["av"])
                self.assertGreaterEqual(match["av"], 0.)
                raw = [t for t in templates if t["moca_spherex_template_id"] == match["moca_spherex_template_id"]]
                w = np.array([t["wavelength_angstrom"] for t in raw]) / 1e4
                f = np.array([t["flux_flambda"] for t in raw])
                for prefix in ("", "curve_"):
                    x = np.array(overlay[prefix + "wavelength_um"])
                    expected = np.interp(x, w, f * w**2) / x**2 * match["scale_s"] * dust.transmission(x, match["av"])
                    np.testing.assert_allclose(overlay[prefix + "flux"], expected, rtol=1e-11, atol=0.)

    def test_screen_used_by_outlier_pass_and_preview(self):
        rows, templates = synthetic(7.5)
        rows[18]["flux_flambda"] *= 20
        fit = fitting.spectrum_fit(CATALOG, rows, templates)
        self.assertEqual(fit["bad_pixel_ids"], [18])
        self.assertAlmostEqual(fit["best"]["av"], 7.5, delta=.01)
        item = dict(fit=fit, object={"moca_specid": 2, "moca_oid": 3}, state={"spt": []})
        record = review.make_spt(item, review.LANES["spiffstacker"], 0, 0, "test")
        self.assertEqual(record["spectral_type"], "M4")
        self.assertIn("reddening=G23", record["comments"])
        self.assertIn("av_mag=7.500", record["comments"])
        self.assertIn("rv=3.1", record["comments"])

    def test_bounds_and_sub_grid_extinction(self):
        for av in (-1., 0., .23, 12.35, 50.):
            rows, templates = synthetic(av)
            for meta in (CATALOG, NATIVE):
                with self.subTest(av=av, pack=meta["moca_specpackid"]):
                    fit = fitting.spectrum_fit(meta, rows, templates[:80], {"drop_worst_n": 0})
                    self.assertAlmostEqual(fit["best"]["av"], max(0., av), delta=.01)

    def test_native_queue_uses_same_grid_without_cross_object_contamination(self):
        rows, templates = synthetic(6.)
        grid = fitting.NativeReviewGrid(templates)
        for enabled, number in ((True, 4), (False, 15), (True, 4)):
            options = {"fit_reddening": enabled}
            screen = fit_rows_on_grid(rows, grid, options, ranking_only=True)[0]
            full = fitting.native_fit_spectrum_rows(rows, grid, options)
            self.assertEqual(screen["best"]["spectral_type_number"], number)
            self.assertEqual(screen["delta_early_minus_late"], full["delta_early_minus_late"])
            self.assertEqual(full["best"]["spectral_type_number"], number)
        other, _ = synthetic(0.)
        self.assertEqual(fitting.native_fit_spectrum_rows(other, grid)["best"]["av"], 0.)

    def test_option_validation(self):
        self.assertTrue(review.fit_options({})["fit_reddening"])
        self.assertFalse(review.fit_options({"options": {"fit_reddening": False}})["fit_reddening"])
        with self.assertRaises(review.ReviewError):
            review.fit_options({"options": {"fit_reddening": "yes please"}})


if __name__ == "__main__":
    unittest.main()
