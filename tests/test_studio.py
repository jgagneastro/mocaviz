"""Release checks using the Passenger entry point, without database access."""
import base64
import csv
import io
import os
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from contextlib import nullcontext
from secrets import token_hex
from unittest import TestCase
from unittest.mock import patch
from urllib.parse import urlsplit

import numpy as np
from werkzeug.test import Client
from werkzeug.wrappers import Response

from app import application
from mocaviz import app as science, studio, team_access
from mocaviz.vendor.banyan_sigma import membership_probability


class StudioTests(TestCase):
    def setUp(self):
        self.client = Client(application, Response)
        self.secret = token_hex(24)
        token = base64.b64encode(("collaborators:" + self.secret).encode()).decode()
        self.headers = {"Authorization": "Basic " + token}

    def test_all_public_routes_and_languages_without_preview_or_team_links(self):
        for lang in ("en", "fr"):
            for key in ["", *studio.tools]:
                if key in team_access.TEAM_TOOLS:
                    continue
                kinds = (
                    ["", "&mode=full"]
                    if key and studio.tools[key]["kind"] == "lab"
                    else [""]
                )
                for extra in kinds:
                    with self.subTest(lang=lang, key=key, extra=extra):
                        resp = self.client.get("/" + key + "?lang=" + lang + extra)
                        self.assertEqual(resp.status_code, 200)
                        doc = resp.text
                        self.assertIn('lang="' + lang + '"', doc)
                        self.assertIn('class="mv-nav"', doc)
                        for forbidden in [
                            "127.0.0.1:8916",
                            "journal.js",
                            "/association-audit",
                            "/sublime-findings",
                            "/xyz-plotly",
                            "/wiseview-review",
                            "/gnirs-planner",
                            "/legacy-radial-velocities",
                            "/lune_aujourdhui",
                        ]:
                            self.assertFalse(forbidden in doc, forbidden)
                        if not key:
                            self.assertEqual(
                                doc.count('class="mv-tool"'),
                                len(studio.tools) - len(team_access.PRIVATE_MENU),
                            )
                            for private in team_access.PRIVATE_MENU:
                                self.assertNotIn(private, doc)

    def test_static_release_updates_immutable_urls_in_a_warm_worker(self):
        with TemporaryDirectory() as folder, patch.object(studio, "STATIC", Path(folder)):
            html = Path(folder) / "spectra.html"
            script = Path(folder) / "spectra.js"
            template = '<head></head><body><script src="static/spectra.js?v=old"></script></body>'
            html.write_text(template)
            script.write_text("first")
            first = self.client.get("/spectra").text
            self.assertIn("/static/spectra.js?v=" + sha256(b"first").hexdigest()[:12], first)
            stamp = script.stat().st_mtime + 5
            script.write_text("second")
            os.utime(script, (stamp, stamp))
            second = self.client.get("/spectra").text
            self.assertIn("/static/spectra.js?v=" + sha256(b"second").hexdigest()[:12], second)
            self.assertNotIn(sha256(b"first").hexdigest()[:12], second)
            html.write_text(template.replace("<body>", "<body>New controls"))
            os.utime(html, (stamp, stamp))
            self.assertIn("New controls", self.client.get("/spectra").text)

    def test_connection_parameters_are_never_forwarded(self):
        for key in ("", "banyan-sigma", "spherex-review", "xyz2"):
            r = self.client.get(
                "/" + key + "?lang=fr&oid=602&user=collaborators&pwd=" + self.secret
            )
            self.assertEqual(r.status_code, 302)
            self.assertEqual(urlsplit(r.location).query, "lang=fr&oid=602")
            self.assertNotIn(self.secret, r.text)

    def test_anonymous_and_invalid_roles_are_denied_on_both_mounts_even_after_login(
        self,
    ):
        with patch.object(
            team_access.planner, "connection", return_value=nullcontext()
        ), patch.object(
            science, "_load_legacy_rv_options_from_db", return_value={"options": []}
        ) as load:
            good = self.client.get(
                "/team/api/legacy-radial-velocities/options", headers=self.headers
            )
            self.assertTrue(good.json["ok"])
            self.assertIn("no-store", good.headers["Cache-Control"])
            for prefix in ("", "/js"):
                for key in (
                    "gnirs-planner",
                    "legacy-rvs",
                    "legacy_radial_velocities",
                    "mcmc-rvs",
                    "legacy-radial-velocities",
                    "static/legacy_radial_velocities.html",
                    "api/legacy-radial-velocities/options",
                    "api/legacy_radial_velocities/data",
                    "team/gnirs-planner",
                    "team/legacy-radial-velocities",
                    "team/api/legacy-radial-velocities/options",
                ):
                    path = prefix + "/" + key
                    self.assertEqual(self.client.get(path).status_code, 404, path)
                    self.assertEqual(
                        self.client.get(
                            path + "?user=collaborators&pwd=" + self.secret
                        ).status_code,
                        404,
                        path,
                    )
                    self.assertEqual(
                        self.client.get(
                            path,
                            headers={
                                "X-MOCA-User": "public",
                                "X-MOCA-Password": self.secret,
                            },
                        ).status_code,
                        404,
                        path,
                    )
            self.assertEqual(load.call_count, 1)
        with patch.object(
            team_access.planner, "connection", side_effect=PermissionError(self.secret)
        ):
            r = self.client.get("/team/", headers=self.headers)
            self.assertEqual(r.status_code, 401)
            self.assertNotIn(self.secret, r.text)
            self.assertEqual(
                self.client.get(
                    "/team/gnirs-planner", headers=self.headers
                ).status_code,
                404,
            )
            self.assertEqual(
                self.client.get(
                    "/team/api/legacy-radial-velocities/options", headers=self.headers
                ).status_code,
                404,
            )

    def test_collaborator_directory_and_screens(self):
        self.assertEqual(self.client.get("/team/").status_code, 401)
        with patch.object(
            team_access.planner, "connection", return_value=nullcontext()
        ) as check:
            for key in ("", "gnirs-planner", "legacy-radial-velocities"):
                r = self.client.get("/team/" + key + "?lang=fr", headers=self.headers)
                self.assertEqual(r.status_code, 200)
                self.assertNotIn(self.secret, r.text)
                self.assertIn("no-store", r.headers["Cache-Control"])
                if key == "gnirs-planner":
                    self.assertIn("data-workspace", r.text)
                    self.assertNotIn("<iframe", r.text)
                    self.assertIn(
                        "frame-ancestors 'none'", r.headers["Content-Security-Policy"]
                    )
                else:
                    for slug in team_access.TEAM_TOOLS:
                        self.assertIn("/team/" + slug + "?", r.text)
            self.assertEqual(check.call_count, 3)

    def test_new_data_source_does_not_inherit_privileged_settings(self):
        from mocaviz.studio_data import public_engine

        with patch.dict(
            "os.environ",
            {
                "MOCA_USERNAME": "management",
                "MOCA_PASSWORD": self.secret,
                "MOCA_DBNAME": "mocadb_private_tables",
                "MOCA_HOST": "invalid.example",
            },
        ):
            with patch.object(science, "_engine", side_effect=lambda url: url):
                d = urlsplit(public_engine())
                self.assertEqual(
                    (d.hostname, d.username, d.path), ("mocadb.ca", "public", "/mocadb")
                )
                self.assertNotEqual(d.password, self.secret)

    def test_csv_is_stateless_and_matches_the_displayed_results(self):
        body = dict(ra=10.0, dec=-10.0, pmra=30.0, pmdec=-20.0, epmra=0.1, epmdec=0.1)
        path = "/api/studio/banyan"
        csv_result = self.client.post(path + "?format=csv", json=body)
        self.assertEqual(csv_result.status_code, 200)
        self.assertIn("no-store", csv_result.headers["Cache-Control"])
        rows = list(csv.DictReader(io.StringIO(csv_result.text)))
        result = self.client.post(path, json=body).json["result"]
        self.assertEqual(len(rows), result["scored"])
        self.assertEqual(rows[0]["hypothesis"], result["top_rows"][0]["hypothesis"])
        self.assertIsNone(result["geometry"]["distance"])
        self.assertIsNone(result["geometry"]["rv"])
        self.assertTrue(result["matches"][0]["components"])

    def test_vectorized_results_match_reference_solver(self):
        table = science._banyan_sigma_hypothesis_info()["models"]
        names = np.char.strip(np.asarray(table["NAME"]).astype(str))
        subset = table[np.isin(names, ("BPMG", "ABDMG", "TWA", "FIELD", "THA"))]
        for use_dist in (False, True):
            for use_rv in (False, True):
                obs = dict(
                    ra=10.0, dec=-10.0, pmra=30.0, pmdec=-20.0, epmra=0.1, epmdec=0.1
                )
                if use_rv:
                    obs.update(use_rv=True, rv=3.0, erv=0.5)
                if use_dist:
                    obs.update(use_plx=True, plx=40.0, eplx=0.1)
                ref = membership_probability(
                    **obs, custom_models=subset.copy(), lnp_only=True
                )
                logp, diagnostics, _ = membership_probability(
                    **obs, custom_models=subset.copy(), studio=True
                )
                np.testing.assert_allclose(logp, ref[0], rtol=1e-9, atol=1e-8)
                details = membership_probability(**obs, custom_models=subset.copy())
                order = list(dict.fromkeys(np.char.strip(subset["NAME"].astype(str))))
                for j, host in enumerate(order):
                    for k, field in enumerate(("LN_P", "D_OPT", "RV_OPT")):
                        self.assertAlmostEqual(
                            diagnostics[j, k], details[host][field].iloc[0], places=6
                        )

    def test_model_file_and_manual_velocity_guidance(self):
        info = self.client.get("/api/banyan-sigma/model").json["model"]
        self.assertEqual(info["hypothesis_count"], 7997)
        self.assertEqual(info["component_count"], 12037)
        page = self.client.get("/banyan-sigma").text
        self.assertIn("10.5281/zenodo.25459045", page)
        self.assertIn("Systemic RV".lower(), page.lower())
        self.assertIn("Terzan 7", page)

    def test_measured_rv_and_distance_do_not_replace_model_predictions(self):
        # Synthetic example evaluated with the public 32.2 FITS and Python solver.
        model = science._banyan_sigma_hypothesis_info()
        logp, diagnostics, _ = membership_probability(
            ra=220.621, dec=-47.388, pmra=-27.7, pmdec=-21.3,
            epmra=0.5, epmdec=0.5, dist=126.0, edist=3.0,
            rv=-4.1, erv=1.0, use_rv=True, studio=True,
            custom_models=model["models"].copy(),
        )
        host = model["hypotheses"].index("ABDMG")
        np.testing.assert_allclose(
            diagnostics[host, 1:5],
            [129.82116973, -0.47043841, 2.83622554, 0.86510160],
            atol=1e-6, rtol=1e-7,
        )
        best = int(np.argmax(logp))
        self.assertEqual(model["hypotheses"][best], "RATZSCO17")
        self.assertAlmostEqual(np.exp(logp[best]), 0.91679712945, places=7)

    def test_planner_fallback_and_review_pages_keep_credentials_out_of_links(self):
        with science.app.test_request_context("/gnirs-planner"):
            page = team_access.planner.html_page("login.html").get_data(as_text=True)
            self.assertNotIn("<form", page)
            self.assertIn("/team/?lang=fr", page)
        for path in ("spherex-review", "spherex-autotype"):
            with self.client.get("/" + path + "?lang=fr&workspace=1") as page:
                self.assertIn('id="review-login"', page.text)
                self.assertIn('method="dialog"', page.text)
                self.assertNotIn("__spherexURLAuth", page.text)
                self.assertNotIn("credential-bearing", page.text)
            self.assertEqual(self.client.get("/" + path + "?mock=1").status_code, 302)
            with self.client.get("/" + path + "?workspace=1&mock=1") as demo:
                self.assertEqual(demo.status_code, 200)
        self.assertNotIn("mock", self.client.get("/xyz?mock=1").location)

    def test_direct_parent_lookup_only_applies_to_the_companions_layer(self):
        with patch.object(science, "_db_table_exists", return_value=True), patch.object(
            science, "_db_table_columns", return_value=set()
        ):
            sql, _ = science._companion_explorer_common_ctes(
                object(), {}, include_overlay_rows=False
            )
            self.assertIn("FROM data_distances dd", sql)
            self.assertIn("FROM data_object_ages doa", sql)
            self.assertIn("FROM calc_banyan_sigma cbs", sql)
            self.assertNotIn("STRAIGHT_JOIN data_distances dd", sql)
            self.assertIn("dd.adopted = 1", sql)
            self.assertIn("cbs.max_observables = 1", sql)
            overlays, _ = science._companion_explorer_common_ctes(
                object(), {}, include_companion_rows=False, include_overlay_rows=True
            )
            self.assertIn("STRAIGHT_JOIN data_distances dd", overlays)
