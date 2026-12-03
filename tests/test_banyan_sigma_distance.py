import unittest

import numpy as np
from astropy.table import Table

from mocaviz.app import (
    _banyan_sigma_call_kwargs,
    _banyan_sigma_distance_filter,
    _banyan_sigma_hypothesis_filter_meta,
    _banyan_sigma_hypothesis_info,
    app,
)
from mocaviz.banyan_sigma_distance import apply_spatial_distance_bounds


class BanyanSigmaDistanceTests(unittest.TestCase):
    def test_automatic_distance_filter_is_opt_in(self):
        observables = {"plx": 22.482, "eplx": 0.015}
        window, metadata = _banyan_sigma_distance_filter(observables, {}, "plx")
        self.assertIsNone(window)
        self.assertFalse(metadata["use_automatic_distance_range"])
        with app.test_client() as client, client.get("/banyan-sigma") as response:
            page = response.get_data(as_text=True)
        self.assertIn('id="bsig-limit-parallax-range" type="checkbox">', page)

    def test_automatic_distance_filter_matches_local_target_windows(self):
        cases = (
            ("plx", {"plx": 5.0, "eplx": 1.0}, [62.0, 362.0]),
            ("dist", {"dist": 40.0, "edist": 1.0}, [23.3, 75.0]),
            ("dist", {"dist": 300.0, "edist": 1.0}, [257.3, 343.3]),
            ("none", {"dist": 300.0, "edist": 1.0}, [257.3, 343.3]),
            ("none", {"plx": 5.0, "eplx": 1.0}, [62.0, 362.0]),
            ("none", {"dist": 300.0}, [0.0, 250.0]),
            ("none", {}, [0.0, 250.0]),
        )
        options = {"use_automatic_distance_range": True}
        for mode, observables, expected in cases:
            with self.subTest(mode=mode, observables=observables):
                window, metadata = _banyan_sigma_distance_filter(observables, options, mode)
                np.testing.assert_allclose(window, expected)
                self.assertEqual(metadata["source"], "automatic")

    def test_pm_only_run_prunes_on_distance_without_using_it_in_the_likelihood(self):
        observables = dict(ra=0.0, dec=0.0, pmra=2.0, pmdec=3.0, epmra=0.1, epmdec=0.1,
                           dist=40.0, edist=1.0)
        opts = {"distance_mode": "none", "use_automatic_distance_range": True}
        kwargs, used, _ = _banyan_sigma_call_kwargs(observables, opts)
        np.testing.assert_allclose(kwargs["restrained_distance_range"], [23.3, 75.0])
        self.assertNotIn("dist", kwargs)
        self.assertNotIn("DIST", used)

    def test_automatic_window_can_intersect_the_manual_window(self):
        options = {
            "use_automatic_distance_range": True,
            "use_manual_distance_range": True,
            "distance_range_min_pc": 100,
            "distance_range_max_pc": 300,
        }
        window, metadata = _banyan_sigma_distance_filter({"plx": 5.0, "eplx": 1.0}, options, "plx")
        self.assertEqual(window, [100.0, 300.0])
        self.assertEqual(metadata["source"], "automatic+manual")

    def test_previous_browser_payload_can_still_enable_the_filter(self):
        window, _ = _banyan_sigma_distance_filter({}, {"limit_parallax_5sigma": True}, "none")
        self.assertEqual(window, [0.0, 250.0])

    def test_window_keeps_the_full_association_mixture_and_the_field(self):
        models = Table({
            "NAME": ["THA", "THA ", "OTHER", "FIELD"],
            "CENTER_VEC": [[40, 0, 0, 0, 0, 0], [150, 0, 0, 0, 0, 0],
                           [400, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]],
            "COVARIANCE_MATRIX": [4**2 * np.eye(6)] * 4,
            "DISTANCE_MIN": [105.0] * 4,
            "DISTANCE_MAX": [196.0] * 4,
        })
        models["COVARIANCE_MATRIX"][-1] = 0
        apply_spatial_distance_bounds(models)
        np.testing.assert_allclose(models["DISTANCE_MIN"], [28, 28, 388, 0])
        np.testing.assert_allclose(models["DISTANCE_MAX"], [162, 162, 412, np.inf])
        eligible = (models["DISTANCE_MIN"] <= 75) & (models["DISTANCE_MAX"] >= 30)
        np.testing.assert_array_equal(eligible, [True, True, False, True])

    def test_loaded_tha_models_overlap_the_stars_distance_window(self):
        info = _banyan_sigma_hypothesis_info()
        _, metadata = _banyan_sigma_distance_filter(
            {"plx": 22.482, "eplx": 0.015}, {"use_automatic_distance_range": True}, "plx"
        )
        low, high = info["distance_bounds"]["THA"]
        self.assertLess(low, metadata["max_pc"])
        self.assertGreater(high, metadata["min_pc"])

        filtered = _banyan_sigma_hypothesis_filter_meta(info, metadata)
        self.assertGreater(filtered["tested_count"], 1)
        self.assertGreater(filtered["excluded_count"], 0)


if __name__ == "__main__":
    unittest.main()
