"""Reconcile a frozen set 32 snapshot against current public visibility."""

import io
import json
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
from werkzeug.test import Client
from werkzeug.wrappers import Response
from app import application
from mocaviz import candidate_catalogue as catalogue, candidate_census as census


class PublicCensus(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "viewer.npz"
        self.release = dict(record="123456", rows=9, model_sha256="a" * 64)
        self.rows = np.zeros(9, dtype=census.STAR)
        self.rows["oid"] = [1, 2, 3, 4, 5, 6, 7, 8, catalogue.PILOT_HOLD[0]]
        self.rows["flags"] = [7, 1, 2, 0, 4, 6, 6, 6, 1]
        self.rows["class_id"] = [0, 2, 0, 0, 1, 2, 0, 0, 0]
        self.rows["rv"] = np.where(self.rows["flags"] & 2, 13.0, np.nan)
        self.rows["adopted"] = np.where(self.rows["flags"] & 4, 10.0, np.nan)
        self.rows["draw"] = 11.0
        self.rows["opt"] = 10.7
        self.rows["ray"][:, 0] = 1.0
        self.rows["tan"][:, 1] = 0.4
        self.save()

    def save(self):
        np.savez_compressed(
            self.path,
            hosts=np.array(["A", "B"]),
            stars=self.rows,
            version=2,
            model=32,
            model_sha256="a" * 64,
            date="2026-12-20",
        )

    def packet(self, sample):
        # Reordered public hosts. Object 7 changed host, 8 lost its RV,
        # 6 lost public visibility, 9 is not in the released calibration,
        # and the held pilot must never return even through an old packet.
        source, out = io.BytesIO(), io.BytesIO()
        data = [
            (1, "A", 1, 1, 1),
            (2, "A", 1, 0, 0),
            (3, "A", 0, 1, 0),
            (4, "A", 0, 0, 0),
            (5, "A", 0, 0, 1),
            (7, "B", 0, 1, 1),
            (8, "A", 0, 0, 1),
            (9, "A", 1, 1, 1),
            (catalogue.PILOT_HOLD[0], "A", 1, 0, 0),
        ]
        catalogue.pack(((*row, *range(6)) for row in data), ["B", "A"], source)
        source.seek(0)
        census.subset(source, out, sample, self.path, self.release)
        out.seek(0)
        (size,) = struct.unpack("<I", out.read(4))
        meta = json.loads(out.read(size))
        self.assertEqual((meta["version"], meta["record"], meta["sample"]), (2, "123456", sample))
        rows = np.frombuffer(out.read(), dtype=census.STAR)
        self.assertTrue((rows["host"] == 1).all())
        return rows

    def test_visibility_and_subsets(self):
        for sample, ids in [
            ("new", [1, 2]),
            ("high", [1]),
            ("previous", [3, 4, 5]),
            ("previous-rv", [3]),
            ("previous-high", [3, 4]),
            ("previous-high-rv", [3]),
        ]:
            with self.subTest(sample=sample):
                rows = self.packet(sample)
                self.assertEqual(ids, rows["oid"].tolist())
                np.testing.assert_array_equal(
                    rows["class_id"], self.rows["class_id"][np.array(ids) - 1]
                )
                self.assertTrue((rows["draw"] == 11.0).all())

    def test_malformed_census(self):
        for key, bad in [
            ("flags", 10),
            ("class_id", 3),
            ("host", 2),
            ("oid", 2),
            ("draw", 0.0),
            ("rv", np.nan),
            ("tan", np.inf),
            ("ray", 0.0),
            ("adopted", -91.0),
        ]:
            with self.subTest(key=key):
                old = self.rows[key][0].copy()
                self.rows[key][0] = bad
                self.save()
                with self.assertRaises(ValueError):
                    self.packet("new")
                self.rows[key][0] = old

    def test_no_fallback_to_old_classes(self):
        client = Client(application, Response)
        with patch.object(census, "RELEASE", None), patch.object(
            catalogue, "hosts", return_value=["A"]
        ), patch.object(catalogue, "connect_public"):
            self.assertIn("data-live-members", client.get("/banyan-candidates").text)
            prefix = "/api/banyan-candidates/points?sample=previous-high"
            self.assertEqual(client.get(prefix).status_code, 400)
            self.assertEqual(client.get(prefix + "&format=2").status_code, 503)
        with patch.object(census, "RELEASE", self.release):
            self.assertIn("data-census", client.get("/banyan-candidates").text)
            self.assertNotIn("data-live-members", client.get("/banyan-candidates").text)
            self.assertNotIn("data-census", client.get("/banyan-space").text)
