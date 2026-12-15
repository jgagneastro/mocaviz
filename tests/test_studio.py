"""Release checks using the Passenger entry point, without database access."""
import base64
import csv
import io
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
                logp, _, _ = membership_probability(
                    **obs, custom_models=subset.copy(), studio=True
                )
                np.testing.assert_allclose(logp, ref[0], rtol=1e-9, atol=1e-8)
