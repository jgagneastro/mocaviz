import unittest

import numpy as np
from astropy.table import Table

from mocaviz.app import (
    _banyan_sigma_distance_filter,
    _banyan_sigma_hypothesis_filter_meta,
    _banyan_sigma_hypothesis_info,
    app,
)
from mocaviz.banyan_sigma_distance import apply_spatial_distance_bounds


class BanyanSigmaDistanceTests(unittest.TestCase):
    def test_parallax_distance_filter_is_opt_in(self):
        observables = {"plx": 22.482, "eplx": 0.015}
        window, metadata = _banyan_sigma_distance_filter(observables, {}, "plx")
        self.assertIsNone(window)
        self.assertFalse(metadata["limit_parallax_5sigma"])
        with app.test_client() as client, client.get("/banyan-sigma") as response:
            page = response.get_data(as_text=True)
        self.assertIn('id="bsig-limit-parallax-range" type="checkbox">', page)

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
            {"plx": 22.482, "eplx": 0.015}, {"limit_parallax_5sigma": True}, "plx"
        )
        low, high = info["distance_bounds"]["THA"]
        self.assertLess(low, metadata["max_pc"])
        self.assertGreater(high, metadata["min_pc"])

        filtered = _banyan_sigma_hypothesis_filter_meta(info, metadata)
        self.assertGreater(filtered["tested_count"], 1)
        self.assertGreater(filtered["excluded_count"], 0)


if __name__ == "__main__":
    unittest.main()
