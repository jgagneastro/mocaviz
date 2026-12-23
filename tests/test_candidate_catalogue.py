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

    def test_candidate_page_uses_new_assets_and_guide(self):
        html=Client(application, Response).get('/banyan-candidates?models=0&space=uvw').text
        for marker in ['app.js?candidates=3','candidates.css?v=3','/en/gaia-dr4-banyan-sigma-candidates']:
            self.assertIn(marker, html)

    def test_validated_class_not_just_contamination(self):
        from hashlib import sha256
        release=(b'moca_oid,best_ya,observables,class_id,expected_contamination_rate\n'
                 b'21,X,"pm,rv,plx",0,0.3\n22,X,"pm,plx",1,7.44\n23,Y,"pm,plx",0,19.99\n')
        with patch.object(catalogue,'RELEASE_SHA',sha256(release).hexdigest()):
            self.assertEqual(catalogue.read_classes(io.BytesIO(release)),{21:('X',7),23:('Y',5)})
            with self.assertRaisesRegex(ValueError,'checksum'):
                catalogue.read_classes(io.BytesIO(release+b'extra'))

    def test_no_assumed_distance_in_release_flags(self):
        from hashlib import sha256
        header = b'moca_oid,best_ya,observables,class_id,expected_contamination_rate\n'
        for obs, flags in [('pm', 1), ('pm,rv', 3), ('pm,plx', 5), ('pm,rv,plx', 7)]:
            release = header + f'21,X,"{obs}",0,0.3\n'.encode()
            with patch.object(catalogue, 'RELEASE_SHA', sha256(release).hexdigest()):
                self.assertEqual(catalogue.read_classes(io.BytesIO(release)), {21: ('X', flags)})
        for row in [b'21,X,plx,0,0.3\n', b'21,X,pm,0,20\n']:
            release = header + row
            with patch.object(catalogue, 'RELEASE_SHA', sha256(release).hexdigest()):
                with self.assertRaisesRegex(ValueError, 'Invalid high-confidence label'):
                    catalogue.read_classes(io.BytesIO(release))

    def test_only_eligible_current_rows_of_same_host_and_rv_mode(self):
        rows=[(21,'X',1,1,1),(22,'X',1,0,1),(23,'Y',1,0,1),(24,'X',0,1,1),
              (25,'Y',0,0,0),(26,'X',1,1,1),(27,'Y',1,0,1)]
        labels={'21':['X',7], '23':['Y',5], '24':['X',7], '26':['Y',7], '27':['Y',7], '28':['X',7]}
        buf=io.BytesIO()
        catalogue.pack([row+(1,2,3,4,5,6) for row in rows],['X','Y'],buf)
        for sample,expected in [('high',[21,23]),('new',[21,22,23,26,27]),('previous',[24,25]),('previous-rv',[24])]:
            with self.subTest(sample=sample):
                buf.seek(0)
                out=io.BytesIO()
                catalogue.filtered(buf,out,sample,labels)
                content=out.getvalue()
                end=4+struct.unpack_from('<I',content)[0]
                self.assertEqual(json.loads(content[4:end])['sample'],sample)
                self.assertEqual(end%4,0)
                self.assertEqual([r[0] for r in catalogue.STAR.iter_unpack(content[end:])],expected)
        with self.assertRaises(ValueError):
            catalogue.filtered(io.BytesIO(buf.getvalue()[:-1]),io.BytesIO(),'new')

    def test_subsets_expire_with_the_public_packet(self):
        import gzip
        import os
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as tmp:
            full=Path(tmp)/'points.gz'
            sub=Path(tmp)/'new.gz'
            with gzip.open(full,'wb') as f:
                catalogue.pack([(21,'X',1,0,1,1,2,3,4,5,6)],['X'],f)
            catalogue.variant(sub,full,'new',None)
            self.assertEqual(sub.stat().st_mtime_ns,full.stat().st_mtime_ns)
            os.utime(full, (1,1))
            self.assertNotEqual(sub.stat().st_mtime_ns,full.stat().st_mtime_ns)

    def test_public_route_and_cache_boundaries(self):
        import gzip
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as tmp, patch.object(catalogue, 'connect_public'), \
                patch.object(catalogue, 'hosts', return_value=['A']), \
                patch.object(catalogue, 'cache_directory', return_value=Path(tmp)):
            full=Path(tmp)/'points.gz'
            with gzip.open(full,'wb') as f:
                catalogue.pack([(21,'A',1,1,1,1,2,3,4,5,6),(22,'A',0,1,1,6,5,4,3,2,1)],['A'],f)
            index=Path(tmp)/('labels-'+catalogue.RELEASE_SHA+'.json')
            index.write_text('{"21":["A",7]}')
            high=Path(tmp)/('high'+catalogue.RELEASE_SHA+'.gz')
            catalogue.variant(high,full,'high',index)
            client=Client(application, Response)
            url='/api/banyan-candidates/points'
            self.assertEqual(client.get(url+'?sample=unchecked').status_code,400)
            with client.get(url+'?sample=high&set=34',headers={'Accept-Encoding':'gzip'}) as res:
                self.assertEqual(res.status_code,200)
                self.assertEqual(res.headers['Content-Encoding'],'gzip')
                self.assertIn('no-store',res.headers['Cache-Control'])
                packet=gzip.decompress(res.data)
                self.assertEqual(len(packet),int(res.headers['X-Catalogue-Bytes']))
                self.assertEqual(packet,gzip.decompress(high.read_bytes()))
                self.assertIn(b'"model":32',packet)
            self.assertEqual(client.get(url).data,gzip.decompress(full.read_bytes()))
            with patch.object(catalogue.threading, 'Thread') as thread:
                # Starting a new subset must not fall back to the all-stars packet.
                res=client.get(url+'?sample=new')
                self.assertEqual(res.status_code,202)
                self.assertEqual(res.json,{'wait':True})
                thread.return_value.start.assert_called_once()
                thread.call_args.kwargs['target']()
                self.assertEqual(client.get(url+'?sample=new').status_code,200)
