"""Tests for the current public view between frozen calibration releases."""

import gzip
import json
from pathlib import Path
import struct
import tempfile
from unittest import TestCase
from unittest.mock import patch

import numpy as np
from werkzeug.test import Client
from werkzeug.wrappers import Response
from app import application
from mocaviz import candidate_catalogue as cat, candidate_live as live
from mocaviz import candidate_census as census, candidate_projection as projection


def records():
    # Equal-density, width 5 pc components on a sightline, with weight ratio 4:1.
    g = projection.geometry(*[np.array([v]) for v in (30.0, 40.0, 0.0, 0.0, 0.001, 0.001)])[0][0]
    mat = np.diag([0.04, 0.04, 0.04, 1.0, 1.0, 1.0])
    models = projection.pack_models(
        [
            ("A", weight, 0.04**3, *(d * g), 0.0, 0.0, 0.0, *mat[np.triu_indices(6)])
            for weight, d in [(4.0, 90.0), (1.0, 140.0)]
        ],
        ["A"],
    )
    inputs = [
        (1, "A", 1, 30.0, 40.0, 0.0, 0.0, 0.001, 0.001, 100.0, 0.1, None, None),
        (2, "A", 1, 30.0, 40.0, 0.0, 0.0, 0.001, 0.001, 120.0, 9.0, 1.0, 0.1),
        (3, "A", 1, 30.0, 40.0, 0.0, 0.0, 0.001, 0.001, 130.0, 8.0, None, None),
        (4, "A", 0, 30.0, 40.0, 0.0, 0.0, 0.001, 0.001, None, None, 1.0, 0.1),
        (5, "A", 0, 30.0, 40.0, 0.0, 0.0, 0.001, 0.001, None, None, None, None),
        (6, "A", 1, 30.0, 40.0, 0.0, 0.0, 0.001, 0.001, 100.0, 8.0, None, None),
    ]
    return inputs, models


class PublicProjection(TestCase):
    def test_all_masks_and_filter_invariance(self):
        inputs, models = records()
        a = projection.project(inputs, {"A": 0}, models)
        b = projection.project(inputs[::-1], {"A": 0}, models)
        self.assertEqual(a.tobytes(), b[::-1].tobytes())
        self.assertEqual(list(a["flags"]), [5, 7, 5, 2, 0, 5])
        self.assertTrue(np.isnan(a["rv"][0]) and np.isnan(a["adopted"][-2]))
        self.assertTrue(np.all(a["draw"] > 0))
        self.assertAlmostEqual(a["opt"][0], 100.0, places=2)
        self.assertTrue((a["class_id"] == live.PENDING).all())

    def test_unassigned_stars_are_never_class_two(self):
        a = projection.project(records()[0], {"A": 0}, records()[1])
        labels = {1: (0, 5, 0), 2: (0, 7, 1), 3: (0, 5, 2), 4: (0, 2, 0), 6: (0, 7, 0)}
        self.assertEqual(list(live.select(a, "high", labels)["oid"]), [1])
        self.assertEqual(list(live.select(a, "new", labels)["class_id"]), [0, 1, 2, 3])
        self.assertEqual(list(live.select(a, "previous", labels)["class_id"]), [3, 3])
        self.assertEqual(list(live.select(a, "previous-rv", labels)["oid"]), [4])
        labels[1] = (1, 5, 0)
        self.assertEqual(len(live.select(a, "high", labels)), 0)

    def test_current_and_frozen_routes_are_distinct(self):
        client = Client(application, Response)
        inputs, models = records()
        with tempfile.TemporaryDirectory() as tmp, patch.object(cat, "connect_public"), patch.object(
            cat, "hosts", return_value=["A"]
        ), patch.object(cat, "cache_directory", return_value=Path(tmp)), patch.object(
            census, "RELEASE", None
        ):
            d = Path(tmp)
            with (d / "live3.bin").open("wb") as out:
                live.header(out, dict(model=32, hosts=["A"], version=2, pending=True))
                out.write(projection.project(inputs, {"A": 0}, models).tobytes())
            labels = d / ("classes-" + cat.RELEASE_SHA + ".json")
            labels.write_text('{"1":["A",5,0],"2":["A",7,1],"3":["A",5,2]}')
            url = "/api/banyan-candidates/points?format=3&sample="
            for k, ids in [
                ("high", [1]),
                ("new", [1, 2, 3, 6]),
                ("previous", [4, 5]),
                ("previous-rv", [4]),
            ]:
                path = d / ("live3-" + k + "-" + cat.RELEASE_SHA + ".gz")
                live.variant(path, d / "live3.bin", k, labels)
                with client.get(
                    url + k + "&set=34&private=1", headers={"Accept-Encoding": "gzip"}
                ) as res:
                    self.assertEqual(res.status_code, 200)
                    data = gzip.decompress(res.data)
                    (size,) = struct.unpack_from("<I", data)
                    info = json.loads(data[4 : 4 + size])
                    self.assertEqual((info["model"], info["sample"]), (32, k))
                    self.assertTrue(info["pending"])
                    self.assertEqual(
                        list(np.frombuffer(data, offset=4 + size, dtype=live.STAR)["oid"]), ids
                    )
            self.assertEqual(client.get(url + "previous-high").status_code, 400)
            with patch.object(census, "RELEASE", {"record": 123}):
                self.assertEqual(client.get(url + "high").status_code, 400)
