"""Exercise both mounts, including a session that expires after a private request."""
import json
import secrets
from unittest import TestCase
from unittest.mock import patch, MagicMock
from werkzeug.test import Client
from werkzeug.wrappers import Response
from app import application
from mocaviz import association_scenes as scenes, moca_session


class SceneAccess(TestCase):
    def setUp(self):
        self.client = Client(application, Response, use_cookies=False)

    def test_prototype_unreachable(self):
        for path in ["cells.bin", "rays/1.bin", "dr4/map.json", "../map.json"]:
            self.assertEqual(self.client.get("/published-dust/"+path).status_code,404)
        doc=self.client.get("/dust-explorer?lang=fr").text
        self.assertNotIn('data-map="dr4"',doc)
        self.assertIn('data-map="combined" aria-pressed="true"',doc)
        self.assertEqual(doc.count("data-map="),4)
        self.assertEqual(self.client.get("/scene-assets/map-checksums.json").status_code,404)

    def test_login_required_for_private_model_and_members(self):
        cookies = moca_session.MARKER+"=1; "+moca_session.COOKIE+"="+secrets.token_hex(32)
        user = {"Cookie":cookies}
        def get(path,headers=None):
            return self.client.get(path,base_url='https://dataviz.mocadb.ca',headers=headers or {})
        def fixture(*args,**kwargs):
            connection=MagicMock()
            self.assertEqual(kwargs["database"], moca_session.PRIVATE if moca_session.active() else "mocadb")
            visible=[(32,"DR4",1,"2026-12-17")]
            if moca_session.active():
                visible=[(34,"testing",1,"2026-12-17"),(33,"testing",0,"2026-12-17")]+visible
            c=connection.cursor.return_value.__enter__.return_value
            c.fetchall.side_effect=[visible,[(32,8001),(33,8106),(34,8174)]]
            return connection
        with patch.object(scenes.pymysql,'connect',side_effect=fixture), patch.object(moca_session,"configured_password",return_value=secrets.token_hex(32)),patch.object(moca_session,"check",return_value=True) as check,patch.object(scenes,'scene',return_value=scenes.encode({"groups":["private-example"]})):
            for prefix in ("","/js"):
                check.return_value=True
                url=prefix+'/api/association-scenes'
                cur=get(url,user)
                self.assertEqual([s["key"] for s in cur.json["sets"]],["34","33","32"])
                self.assertIn("no-store",get(url+'/34',user).headers['Cache-Control'])
                self.assertEqual([s["key"] for s in get(url).json["sets"]],["32"])
                for k in ("33","34"):
                    for suffix in ('','/stars'):
                        denied=get(url+'/'+k+suffix+'?id=ABDMG&mock=1&dbase=mocadb_private_tables&user=collaborators')
                        self.assertIn(denied.status_code,(403,404))
                        self.assertNotIn('private-example',denied.text)
                check.return_value=False
                self.assertEqual(get(url+'/34',user).status_code,401)
