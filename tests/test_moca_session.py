"""Exercise production mounts without a database, a live cookie or external HTTP."""

import os
import re
import secrets
import unittest
from contextlib import nullcontext
from hashlib import sha256
from unittest.mock import patch

from werkzeug.test import Client
from werkzeug.wrappers import Response

from app import application
from mocaviz import app as science
from mocaviz import gnirs_planner, spectrum_compare, spherex_review, studio, studio_data
from mocaviz import moca_session as session


class WebsiteSession(unittest.TestCase):
    def setUp(self):
        self.client = Client(application, Response, use_cookies=False)
        self.password = secrets.token_hex(32)
        self.secret = secrets.token_hex(32)
        self.marker = session.MARKER + "=1"
        self.cookies = self.marker + "; " + session.COOKIE + "=" + self.secret
        self.digest = sha256(self.secret.encode()).hexdigest()
        self.live = True
        env = patch.dict(
            os.environ,
            MOCAVIZ_COLLABORATOR_PASSWORD=self.password,
            MOCA_USERNAME="management",
            MOCA_PASSWORD=secrets.token_hex(32),
            MOCA_DBNAME=session.PRIVATE,
        )
        env.start()
        self.addCleanup(env.stop)
        validate = patch.object(
            session,
            "check",
            side_effect=lambda value: self.live and value == self.digest,
        )
        self.check = validate.start()
        self.addCleanup(validate.stop)
        studio_data.cache.clear()
        self.addCleanup(studio_data.cache.clear)

    def get(self, path, cookies=None, **kwargs):
        cookie = self.cookies if cookies is None else cookies
        res = self.client.get(
            path, base_url=session.SITE, headers={"Cookie": cookie}, **kwargs
        )
        self.addCleanup(res.close)
        self.assertNotIn(self.password, str(res.headers))
        self.assertNotIn(self.password.encode(), res.data)
        if cookie:
            self.assertIn("no-store", res.headers["Cache-Control"])
        return res

    def test_initial_visit_and_forged_cookie(self):
        res = self.get("/xyz?asso=BPMG&lang=fr", self.marker)
        key = re.search(r"__Host-mocaviz=([0-9a-f]{64})", res.headers["Set-Cookie"])[1]
        self.assertIn("Secure", res.headers["Set-Cookie"])
        self.assertIn("HttpOnly", res.headers["Set-Cookie"])
        self.assertNotIn("Domain", res.headers["Set-Cookie"])
        self.assertIn(sha256(key.encode()).hexdigest(), res.text)
        self.assertNotIn(key, res.text)
        self.assertNotIn("gnirs-planner", res.text)
        for item in ("spectrum-compare", "gnirs-planner", "spherex-review"):
            first = self.get("/" + item, self.marker)
            self.assertIn(
                "connect-src 'self' https://mocadb.ca",
                first.headers["Content-Security-Policy"],
            )
            self.assertNotIn("data-moca-session", first.text)
        self.assertEqual(self.get("/api/studio/data", self.marker).status_code, 401)
        self.assertFalse(self.get("/api/session/status", self.marker).json["active"])
        self.assertFalse(
            self.get(
                "/api/session/status", self.cookies.replace(self.secret, self.digest)
            ).json["active"]
        )
        self.assertFalse(
            self.get("/api/session/status", session.COOKIE + "=" + self.secret).json[
                "active"
            ]
        )
        self.assertTrue(self.get("/api/session/status").json["active"])
        with patch.object(session, "check", return_value=None):
            self.assertEqual(self.get("/api/auth/context").status_code, 503)
        with patch.object(session, "configured_password", return_value=None):
            self.assertEqual(self.get("/api/auth/context").status_code, 503)

    def test_all_tools_both_mounts_both_languages(self):
        for prefix in ("/", "/js/"):
            for lang in ("en", "fr"):
                for slug in ("", *studio.tools):
                    modes = [""] + (
                        ["&mode=full"]
                        if studio.tools.get(slug, {}).get("kind") == "lab"
                        else []
                    )
                    for mode in modes:
                        with self.subTest(
                            prefix=prefix, slug=slug, lang=lang, mode=mode
                        ):
                            res = self.get(prefix + slug + "?lang=" + lang + mode)
                            self.assertEqual(res.status_code, 200)
                            self.assertIn("data-moca-session", res.text)
                            if not slug:
                                self.assertEqual(
                                    res.text.count('class="mv-tool"'), len(studio.tools)
                                )
                            if slug != "gnirs-planner":
                                self.assertIn("/team/gnirs-planner?", res.text)
                                self.assertIn(
                                    "/team/legacy-radial-velocities?", res.text
                                )
        for key in ("spectrum-compare", "spherex-review", "spherex-autotype"):
            res = self.get("/" + key + "?workspace=1")
            self.assertIn("data-workspace data-moca-session", res.text)
            self.assertEqual(res.status_code, 200)
        calls = self.check.call_count
        self.assertEqual(self.get("/design/session.js", "").status_code, 200)
        self.assertEqual(self.check.call_count, calls)

    def test_access_scope_and_private_catalogue(self):
        with science.app.test_request_context(
            "/api/studio/data", base_url=session.SITE, headers={"Cookie": self.cookies}
        ):
            self.assertIsNone(session.authorize())
            fake = {
                "user": "management",
                "host": "wrong.example",
                "dbase": "mocadb",
                "port": "22",
            }
            cfg = science._db_config(fake)
            self.assertEqual(
                cfg,
                {
                    "username": "collaborators",
                    "password": self.password,
                    "host": "mocadb.ca",
                    "dbname": session.PRIVATE,
                    "port": "3306",
                },
            )
            self.assertEqual(science._tfage_db_config(fake, "object"), cfg)
            self.assertEqual(science._tfage_db_config(fake, "association"), cfg)
            self.assertEqual(science._auth_context(fake)["role"], "collaborators")
            for credentials in (
                gnirs_planner.credentials,
                spectrum_compare.credentials,
                spherex_review.credentials,
            ):
                self.assertEqual(credentials()["user"], "collaborators")
                self.assertEqual(credentials()["password"], self.password)
            private_key = science._spt_db_cache_key({})
            self.assertNotIn(self.password, private_key)
            self.assertIsNone(science._shared_page_cache_path("x", private_key))
            self.assertIn(
                "raw.is_public=0", studio_data.calculation_sql(studio_data.MEMBERS)
            )
            self.assertIn(
                "x.is_public=0", studio_data.calculation_sql(studio_data.OBJECT)
            )
            with patch.object(science, "_engine", side_effect=lambda url: url):
                from urllib.parse import urlsplit

                self.assertEqual(
                    urlsplit(studio_data.catalogue_engine()).username, "collaborators"
                )
        with science.app.test_request_context(
            "/api/studio/data", base_url=session.SITE
        ):
            self.assertIsNone(session.authorize())
            self.assertEqual(science._db_config({})["username"], "public")
            self.assertNotEqual(
                private_key,
                science._spt_db_cache_key(
                    {"user": "collaborators", "dbase": session.PRIVATE, "pwd": "wrong"}
                ),
            )
            self.assertNotIn(
                "is_public", studio_data.calculation_sql(studio_data.MEMBERS)
            )

    def test_warm_caches_logout_and_team_routes(self):
        def rows(*args):
            return {"a": [{"id": 1000 if session.active() else 2}]}

        path = "/api/studio/data?asso=TWATEST"
        with patch.object(studio_data, "data_for", side_effect=rows):
            for cookie, expected in [
                ("", 2),
                (self.cookies, 1000),
                (self.cookies, 1000),
                ("", 2),
            ]:
                res = self.get(path, cookie)
                self.assertEqual(res.json["a"][0]["id"], expected)
                self.assertIn("Cookie", res.vary)
        with patch.object(
            science, "_load_legacy_rv_options_from_db", return_value={"options": []}
        ) as load:
            self.assertEqual(
                self.get("/team/api/legacy-radial-velocities/options").status_code, 200
            )
            self.assertEqual(load.call_count, 1)
            self.live = False
            self.assertEqual(
                self.get("/team/api/legacy-radial-velocities/options").status_code, 401
            )
            self.assertEqual(
                self.get("/team/api/legacy-radial-velocities/options", "").status_code,
                404,
            )
            self.assertEqual(load.call_count, 1)
        self.assertEqual(self.get(path).status_code, 401)
        self.assertFalse(self.get("/api/auth/context", "").json["private_db"])
        self.assertNotIn("gnirs-planner", self.get("/", "").text)

    def test_planner_same_origin_cookie_only_and_never_cross_site(self):
        validate = patch.object(gnirs_planner, "connection", return_value=nullcontext())
        load = patch.object(gnirs_planner, "get_catalog")
        cache = patch.object(gnirs_planner.cache, "cache_path", return_value="fixture")
        with validate as auth, load as catalog, cache:
            catalog.return_value.meta = {"status": "loaded"}
            for site, expected in (("cross-site", 403), ("same-origin", 200)):
                res = self.client.post(
                    "/team/api/gnirs/meta",
                    base_url=session.SITE,
                    json={},
                    headers={
                        "Cookie": self.cookies,
                        "Origin": "null",
                        "Sec-Fetch-Site": site,
                    },
                )
                self.assertEqual(res.status_code, expected)
                self.assertNotIn(self.password, res.text)
            self.assertEqual(auth.call_count, 1)
            self.assertEqual(res.json["status"], "loaded")

    def test_no_website_management_or_cross_site_post(self):
        for path in (
            "/api/astrometry/fit/push",
            "/api/spectral-typing/push-spectral-type",
            "/api/spherex-review/submit",
            "/team/api/legacy-radial-velocities/cache/clear",
        ):
            for origin in (session.SITE, "https://other.example"):
                with self.subTest(path=path, origin=origin):
                    res = self.client.post(
                        path,
                        base_url=session.SITE,
                        json={},
                        headers={
                            "Cookie": self.cookies,
                            "Origin": origin,
                            "X-MOCA-User": "management",
                            "X-MOCA-Password": "invalid",
                            "X-MOCA-Database": session.PRIVATE,
                        },
                    )
                    self.assertEqual(res.status_code, 403)
                    self.assertNotIn(self.password, res.text)
        with patch.object(
            spherex_review, "connection", return_value=nullcontext((None, None))
        ):
            res = self.client.post(
                "/api/spherex-review/context",
                base_url=session.SITE,
                json={},
                headers={"Cookie": self.cookies, "Origin": session.SITE},
            )
            self.assertEqual(res.status_code, 200)
            self.assertNotIn(self.password, res.text)
            self.assertFalse(res.json["can_write"])
