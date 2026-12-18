"""Public candidate transport and scope tests, without network access."""
import io
import json
import struct
from unittest import TestCase
from unittest.mock import MagicMock, patch

from werkzeug.test import Client
from werkzeug.wrappers import Response
from app import application
from mocaviz import candidate_catalogue as catalogue, studio, moca_session


class PublicCandidates(TestCase):
    def test_direct_only(self):
        self.assertNotIn('banyan-candidates', studio.tools)
        client = Client(application, Response)
        for url in ('/banyan-candidates','/banyan-candidates?lang=fr&set=34&private=1'):
            res = client.get(url)
            self.assertEqual(res.status_code, 200)
            self.assertIn('data-candidates', res.text)
            self.assertEqual(res.headers['X-Robots-Tag'],'noindex')
        self.assertNotIn('data-candidates',client.get('/banyan-space').text)
        self.assertNotIn('banyan-candidates',client.get('/').text)
        self.assertEqual(client.get('/api/banyan-candidates/34').status_code,404)

    def test_public_scope(self):
        with patch.object(catalogue.pymysql,'connect') as conn, patch.object(moca_session,'active',return_value=True):
            catalogue.connect_public()
            self.assertEqual(conn.call_args.kwargs['database'],'mocadb')
        cursor=MagicMock()
        catalogue.query(cursor)
        sql, args = cursor.execute.call_args.args
        for condition in ('b.moca_bsmdid=32','b.max_observables=1','b.ya_prob>=90','JOIN moca_objects'):
            self.assertIn(condition,sql)
        self.assertEqual(len(set(args[1])),26)
        self.assertIn('b.moca_oid NOT IN %s', sql)
        self.assertEqual(set(args[2]), {6388426, 6388432})
        self.assertTrue(set(args[2]) <= set(args[1]))

        self.assertIn('b.best_ya IN (SELECT moca_aid FROM data_banyan_sigma_models',sql)
        self.assertIn('ignored=0',sql)

    def test_model_retirement_invalidates_snapshot(self):
        before = catalogue.host_revision(['ABDMG','PISMG','TWA'])
        after = catalogue.host_revision(['ABDMG','TWA'])
        self.assertNotEqual(before,after)
        self.assertNotEqual(after,catalogue.host_revision(['TWA','ABDMG']))
        self.assertEqual(after,catalogue.host_revision(['ABDMG','TWA']))

    def test_candidate_quality_change_invalidates_snapshot(self):
        current = catalogue.host_revision(['ABDMG', 'TWA'])
        with patch.object(catalogue, 'PILOT_HOLD', ()):
            self.assertNotEqual(current, catalogue.host_revision(['ABDMG', 'TWA']))

    def test_encoding(self):
        rows=[(21,'HYA',0,0,1,1,2,3,4,5,6),(22,'CHYA',1,1,1,1,2,3,4,5,6)]
        buf=io.BytesIO()
        self.assertEqual(catalogue.pack(rows,['HYA','CHYA'],buf),2)
        data=buf.getvalue()
        size=struct.unpack_from('<I',data)[0]
        self.assertEqual(json.loads(data[4:4+size])['model'],32)
        self.assertEqual(size%4,0)
        self.assertEqual(catalogue.STAR.unpack_from(data,size+4)[:3],(21,0,4))
        self.assertEqual(catalogue.STAR.unpack_from(data,size+36)[:3],(22,1,7))
        for bad in [rows*2, [], [(11,'X',0,0,0,1,2,3,4,5,6)],[(11,'HYA',0,0,0,1,None,3,4,5,6)]]:
            with self.assertRaises(ValueError):
                catalogue.pack(bad,['HYA','CHYA'],io.BytesIO())
