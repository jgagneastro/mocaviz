import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import pandas as pd

from mocaviz import app as app_module


ROOT = Path(__file__).resolve().parents[1]
STATIC_DIR = ROOT / "mocaviz" / "static"


class SpectralTypingOverlapTests(unittest.TestCase):
    def setUp(self):
        self.client = app_module.app.test_client()

    def test_log_wavelength_overlap_uses_comparison_coverage(self):
        wavelength = np.exp(np.linspace(0.0, 1.0, 101))
        comparison = pd.DataFrame({"wv": wavelength})
        standard = pd.DataFrame({"wv": wavelength[10:91]})

        overlap = app_module._spt_log_wavelength_overlap_percent(
            comparison,
            standard,
            [(1.0, float(np.e))],
        )

        self.assertAlmostEqual(overlap, 80.0, places=10)

    def test_log_wavelength_overlap_equally_averages_window_percentages(self):
        broad_window = np.exp(np.linspace(0.0, 2.0, 201))
        narrow_window = np.exp(np.linspace(3.0, 4.0, 101))
        comparison = pd.DataFrame({
            "wv": np.concatenate([broad_window, narrow_window]),
        })
        standard = pd.DataFrame({
            "wv": np.concatenate([broad_window[100:], narrow_window]),
        })

        overlap = app_module._spt_log_wavelength_overlap_percent(
            comparison,
            standard,
            [
                (1.0, float(np.exp(2.0))),
                (float(np.exp(3.0)), float(np.exp(4.0))),
            ],
        )

        self.assertAlmostEqual(overlap, 75.0, places=10)

    def test_t0_beta_window_mean_clears_default_threshold(self):
        comparison_ranges = [
            (0.860588, 1.345588),
            (1.44823, 1.79823),
            (2.01318, 2.39818),
        ]
        standard_ranges = [
            (1.015588, 1.345588),
            (1.46323, 1.79323),
            (2.01318, 2.38818),
        ]
        comparison = pd.DataFrame({
            "wv": np.concatenate([
                np.geomspace(start, stop, 101)
                for start, stop in comparison_ranges
            ]),
        })
        standard = pd.DataFrame({
            "wv": np.concatenate([
                np.geomspace(start, stop, 101)
                for start, stop in standard_ranges
            ]),
        })

        overlap = app_module._spt_log_wavelength_overlap_percent(
            comparison,
            standard,
            app_module.SPT_DEFAULT_NORM_REGIONS,
        )
        expected = np.mean([
            100.0 * np.log(standard_stop / standard_start)
            / np.log(comparison_stop / comparison_start)
            for (comparison_start, comparison_stop), (standard_start, standard_stop)
            in zip(comparison_ranges, standard_ranges, strict=True)
        ])

        self.assertAlmostEqual(overlap, expected, places=10)
        self.assertGreater(overlap, 80.0)

    def test_overlap_parser_defaults_and_clamps_to_percent_range(self):
        self.assertEqual(
            app_module._spt_min_log_wavelength_overlap_percent({}),
            30.0,
        )
        self.assertEqual(
            app_module._spt_min_log_wavelength_overlap_percent(
                {"min_overlap": "-5"}
            ),
            0.0,
        )
        self.assertEqual(
            app_module._spt_min_log_wavelength_overlap_percent(
                {},
                {"min_log_wavelength_overlap_percent": 120},
            ),
            100.0,
        )

    def test_overlap_gates_ranking_without_renormalizing_the_score(self):
        wv = np.geomspace(1.0, 2.0, 101)
        comparison = pd.DataFrame({"wv": wv, "spn": 1.0})
        regions = [(1.0, 2.0)]
        for percent, limit, eligible in [(78, 30, True), (78, 80, False),
                                         (30, 30, True), (29, 30, False)]:
            with self.subTest(percent=percent, limit=limit):
                template = pd.DataFrame({"wv": wv[:percent + 1], "spn": 0.9})
                coverage = app_module._spt_log_wavelength_overlap_percent(comparison, template, regions)
                self.assertAlmostEqual(coverage, percent)
                stats = app_module._spt_fit_statistics(
                    comparison, template, regions,
                    overlap_percent=coverage, min_overlap_percent=limit,
                )
                self.assertEqual(stats["chi2_n_bins"], percent + 1)
                self.assertEqual(stats["chi2_dof"], percent)
                self.assertEqual(stats["chi2_eligible"], eligible)
                score, other = ("reduced_chi2", "diagnostic_reduced_chi2")
                if not eligible:
                    score, other = other, score
                self.assertAlmostEqual(stats[score], 10 * (percent + 1) / percent)
                self.assertIsNone(stats[other])

    def test_holes_missing_windows_and_nonfinite_flux_are_not_fitted_bins(self):
        comparison = pd.DataFrame({"wv": np.arange(10.), "spn": 1.0})
        comparison.loc[3:5, "spn"] = 1000.
        template = pd.DataFrame({"wv": [1., 2., 3., 5., 6., 7.],
                                 "spn": [0.9, 0.9, np.nan, np.nan, 0.9, 0.9]})
        for options, dof in [
            ({}, 3),
            ({"av_values": [0., None], "rv_fixed": True}, 2),
            ({"av_values": [1., None], "rv_fixed": False}, 1),
            ({"cloud_values": [0., None], "cloud_alpha_fixed": True}, 2),
            ({"cloud_values": [1., None], "cloud_alpha_fixed": False}, 1),
        ]:
            with self.subTest(options=options):
                stats = app_module._spt_fit_statistics(
                    comparison, template, [(1., 7.), (8., 9.)],
                    overlap_percent=40, min_overlap_percent=30, **options,
                )
                self.assertEqual(stats["chi2_n_bins"], 4)
                self.assertEqual(stats["chi2_dof"], dof)
                self.assertAlmostEqual(stats["reduced_chi2"], 40 / dof)

    def test_saturated_window_cannot_return_perfect_score(self):
        frame = pd.DataFrame({"wv": [1., 1.1], "spn": [1., 1.]})
        stats = app_module._spt_fit_statistics(
            frame, frame, [(1., 1.1)], overlap_percent=100, min_overlap_percent=30,
            av_values=[0.0], rv_fixed=True,
        )
        self.assertFalse(stats["chi2_eligible"])
        self.assertEqual(stats["chi2_dof"], 0)
        self.assertIsNone(stats["reduced_chi2"])
        self.assertIsNone(stats["diagnostic_reduced_chi2"])
        self.assertEqual(stats["chi2_exclusion_reason"], "insufficient_degrees_of_freedom")

    def test_mock_compare_excludes_template_below_requested_overlap(self):
        grid_payload = app_module._mock_spt_grid_payload(
            standards_source=app_module.SPT_STANDARDS_SOURCE_MOCA,
            only_field_objects=True,
        )
        template = grid_payload["gridData"][0]
        template_specid = int(template["moca_specid"])
        short_grid_payload = {
            **grid_payload,
            "gridData": [template],
            "gridSpectra": [
                row
                for row in grid_payload["gridSpectra"]
                if int(row["moca_specid"]) == template_specid
                and float(row["wv"]) <= 1.5
            ],
            "meta": {
                **grid_payload["meta"],
                "standard_count": 1,
                "spectrum_row_count": 1,
            },
        }

        with patch.object(
            app_module,
            "_mock_spt_grid_payload",
            return_value=short_grid_payload,
        ):
            excluded = self.client.post(
                "/api/spectral-typing/compare?mock=1",
                json={
                    "specid": 450,
                    "only_field": True,
                    "min_overlap": 80,
                },
            ).get_json()
            included = self.client.post(
                "/api/spectral-typing/compare?mock=1",
                json={
                    "specid": 450,
                    "only_field": True,
                    "min_overlap": 0,
                },
            ).get_json()

        self.assertTrue(excluded["ok"])
        self.assertEqual(excluded["meta"]["min_log_wavelength_overlap_percent"], 80.0)
        self.assertEqual(excluded["meta"]["chi2_standard_count"], 0)
        self.assertFalse(excluded["entries"][0]["chi2_eligible"])
        self.assertIsNone(excluded["entries"][0]["reduced_chi2"])
        self.assertLess(excluded["entries"][0]["log_wavelength_overlap_percent"], 80)

        self.assertTrue(included["ok"])
        self.assertEqual(included["meta"]["chi2_standard_count"], 1)
        self.assertTrue(included["entries"][0]["chi2_eligible"])
        self.assertIsNotNone(included["entries"][0]["reduced_chi2"])
        self.assertAlmostEqual(excluded["entries"][0]["diagnostic_reduced_chi2"],
                               included["entries"][0]["reduced_chi2"])
        self.assertEqual(excluded["entries"][0]["chi2_exclusion_reason"],
                         "insufficient_log_wavelength_overlap")

    def test_page_exposes_and_persists_overlap_slider(self):
        html = (STATIC_DIR / "spectral_typing.html").read_text(encoding="utf-8")
        source = (STATIC_DIR / "spectral_typing.js").read_text(encoding="utf-8")

        self.assertIn(
            'id="spt-min-overlap" type="range" min="0" max="100" value="30"',
            html,
        )
        self.assertIn("Minimum mean log-wavelength overlap", html)
        self.assertIn("sptDefaultMinLogWavelengthOverlapPercent = 30", source)
        self.assertIn('params.set("min_overlap"', source)
        self.assertIn(
            "min_overlap: minimumLogWavelengthOverlapPercent()",
            source,
        )
        self.assertIn(
            'sptEl["spt-min-overlap"].addEventListener("change"',
            source,
        )


if __name__ == "__main__":
    unittest.main()
