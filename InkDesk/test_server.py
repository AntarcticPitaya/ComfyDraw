import asyncio
import json
import struct
import tempfile
import unittest
import zlib
from unittest.mock import AsyncMock, Mock, patch, call
from pathlib import Path

import server

class ServerTest(unittest.IsolatedAsyncioTestCase):
    phone_fields={'online','device','vram','free','queue','managed',
                  'fingerprint','power','control','shutting'}

    async def asyncSetUp(self):
        # Run on a clean checkout without discovering the developer's own installation,
        # opening a live ComfyUI websocket or writing to the user's app data.
        temp=tempfile.TemporaryDirectory(prefix='huihua-test-')
        self.addCleanup(temp.cleanup)
        base=Path(temp.name)
        self.enterContext(patch.object(server,'HOME',base/'studio'))
        self.enterContext(patch.object(Path,'home',return_value=base))
        self.enterContext(patch.object(server,'PAIR_RATE',{}))
        install=base/'ComfyUI'
        install.mkdir()
        (install/'main.py').touch()
        (install/'sample.json').write_text('{"1":{"class_type":"PreviewImage","inputs":{}}}')
        server.HOME.mkdir()
        server.engine.write_json(server.HOME/'settings.json',{'root':str(install)})
        self.host=server.create()
        self.host.core.req=AsyncMock(side_effect=ValueError('ComfyUI offline'))
        self.host.core.launch=Mock(side_effect=AssertionError('Unexpected start'))
        self.host.core.stop=AsyncMock(side_effect=AssertionError('Unexpected stop'))
        # No test may invoke a live Windows power command.
        self.power_cmd=self.enterContext(patch.object(server.subprocess,'run',side_effect=AssertionError('Unexpected command')))
        self.enterContext(patch.object(server.subprocess,'Popen',side_effect=AssertionError('Unexpected process')))
        async def no_comfy(): return {'online':False,'device':'','vram':0,'free':0,'queue':0,'managed':False}
        self.host.core.status=no_comfy
        from aiohttp.test_utils import TestClient,TestServer
        self.client=TestClient(TestServer(self.host.web_app))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()

    async def json(self,path,body=None,headers=None):
        response=await (self.client.post(path,json=body,headers=headers) if body is not None else self.client.get(path,headers=headers))
        return response,await response.json()

    @staticmethod
    def png(graph):
        def chunk(kind,data):
            body=kind+data
            return struct.pack('>I',len(data))+body+struct.pack('>I',zlib.crc32(body)&0xffffffff)
        text=json.dumps(graph).encode('utf-8')
        header=struct.pack('>IIBBBBB',1,1,8,6,0,0,0)
        pixels=zlib.compress(b'\0\0\0\0\xff')
        return (b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',header)+
                chunk(b'tEXt',b'workflow\0'+text)+chunk(b'IDAT',pixels)+chunk(b'IEND',b''))

    async def test_status_pair_and_remote_scope(self):
        response,public=await self.json('/api/status')
        self.assertEqual(response.status,200)
        self.assertEqual(set(public),{'service','name','version','port','fingerprint','lan'})
        self.assertEqual(public['service'],'huihua-studio')
        self.assertEqual(public['fingerprint'],self.host.fingerprint)
        response,local=await self.json('/api/status',headers={'X-Studio':'1'})
        self.assertEqual(response.status,200)
        self.assertEqual(len(local['fingerprint']),16)
        self.assertRegex(local['code'],r'^\d{6}$')
        self.assertTrue(Path(local['root'],'main.py').is_file())
        self.assertTrue({'python','port','addresses','extra','expires','paired','output'}<=local.keys())

        response,_=await self.json('/api/claim',{'code':local['code'],'fingerprint':'0'*16})
        self.assertEqual(response.status,403)
        response,pair=await self.json('/api/claim',{'code':local['code'],'fingerprint':local['fingerprint']})
        self.assertEqual(response.status,200)
        auth={'Authorization':'Bearer '+pair['token']}
        response,phone_status=await self.json('/api/status',headers=auth)
        self.assertEqual(response.status,200)
        self.assertEqual(set(phone_status),self.phone_fields)
        self.assertEqual(phone_status['fingerprint'],pair['fingerprint'])
        response,flows=await self.json('/api/flows',headers=auth)
        self.assertEqual(response.status,200)
        self.assertIn('基础文生图',flows['flows'])
        self.assertGreater(len(flows['flows']),1)
        image_dir=server.HOME/'output'
        image_dir.mkdir(parents=True,exist_ok=True)
        (image_dir/'paired-preview.png').write_bytes(b'paired preview')
        response=await self.client.get('/output/paired-preview.png')
        self.assertEqual(response.status,200)
        self.assertEqual(await response.read(),b'paired preview')
        response=await self.client.get('/output/paired-preview.png',headers=auth)
        self.assertEqual(response.status,200)
        self.assertEqual(await response.read(),b'paired preview')
        from types import SimpleNamespace
        async def accepted(_request): return server.web.Response(status=204)
        remote_request=SimpleNamespace(method='GET',path='/output/paired-preview.png',
            headers={},remote='192.168.1.50',app={server.DEVICES:self.host.devices})
        denied=await server.secure(remote_request,accepted)
        self.assertEqual(denied.status,401)
        remote_request.headers=auth
        response=await server.secure(remote_request,accepted)
        self.assertEqual(response.status,204)
        denied,details=await self.json('/api/config',{'power':True},auth)
        self.assertEqual(denied.status,403)
        self.assertIn('仅允许电脑端',details['error'])
        response,_=await self.json('/api/unpair',{},auth)
        self.assertEqual(response.status,200)
        denied,_=await self.json('/api/flows',headers=auth)
        self.assertEqual(denied.status,401)

    async def test_revoke_removes_phone_access_to_all_views(self):
        desktop={'X-Studio':'1','Origin':'http://127.0.0.1:17965'}
        _,claim=await self.json('/api/claim',{
            'code':f'{self.host.code:06d}','fingerprint':self.host.fingerprint})
        auth={'Authorization':'Bearer '+claim['token']}
        core=self.host.core
        core.cfg['control']=True
        core.stop=AsyncMock()
        core.req=AsyncMock(return_value={'queue_running':[],'queue_pending':[]})
        response,data=await self.json('/api/service',{'action':'stop'},auth)
        self.assertEqual(response.status,200)
        self.assertEqual(set(data),self.phone_fields)
        core.stop.assert_awaited_once()
        response,local=await self.json('/api/revoke',{},desktop)
        self.assertEqual(response.status,200)
        self.assertFalse(local['paired'])
        self.assertRegex(local['code'],r'^\d{6}$')
        self.assertEqual(self.host.read_devices(),[])
        core.status=AsyncMock()
        for path in ('/api/status','/api/flows','/api/console','/api/service'):
            with self.subTest(path=path):
                response,data=await self.json(path,{'action':'stop'} if path=='/api/service' else None,auth)
                self.assertEqual(response.status,401)
                self.assertIn('配对',data['error'])
        core.status.assert_not_called()
        core.stop.assert_awaited_once()

    async def test_power_windows_result_and_shared_cancel(self):
        self.host.devices['paired']='phone'
        auth={'Authorization':'Bearer phone'}
        core=self.host.core
        core.req=AsyncMock(return_value={'queue_running':[],'queue_pending':[]})
        response,_=await self.json('/api/power',{'action':'restart'},auth)
        self.assertEqual(response.status,403)
        self.power_cmd.assert_not_called()
        core.cfg['power']=True
        self.power_cmd.side_effect=[Mock(returncode=5),OSError(),Mock(returncode=0),
                                    Mock(returncode=2),Mock(returncode=1),Mock(returncode=0)]
        for action in ('shutdown','restart'):
            response,data=await self.json('/api/power',{'action':action},auth)
            self.assertEqual(response.status,502)
            self.assertIn('error',data)
            self.assertFalse(self.host.shutting)
        response,data=await self.json('/api/power',{'action':'restart'},auth)
        self.assertEqual(response.status,200)
        self.assertTrue(data['shutting'])
        self.assertEqual(self.power_cmd.call_args.args[0][:4],['shutdown.exe','/r','/t','60'])
        response,_=await self.json('/api/power',{'action':'shutdown'},auth)
        self.assertEqual(response.status,409)
        self.assertEqual(self.power_cmd.call_count,3)
        response,_=await self.json('/api/generate',{'values':{}},auth)
        self.assertEqual(response.status,409)
        for path in ('/api/service','/api/power'):
            response,_=await self.json(path,{'action':'cancel'},auth)
            self.assertEqual(response.status,502)
            self.assertTrue(self.host.shutting)
            self.assertEqual(self.power_cmd.call_args.args[0],['shutdown.exe','/a'])
        core.cfg['power']=False
        response,_=await self.json('/api/service',{'action':'cancel'},auth)
        self.assertEqual(response.status,403)
        response,data=await self.json('/api/service',{'action':'cancel'},{'X-Studio':'1'})
        self.assertEqual(response.status,200)
        self.assertFalse(data['shutting'])
        self.assertFalse(self.host.shutting)

    async def test_remote_stop_and_power_require_fresh_idle_queue(self):
        self.host.devices['paired']='phone'
        auth={'Authorization':'Bearer phone'}
        core=self.host.core
        core.cfg.update(control=True,power=True)
        for path,action in (('/api/service','stop'),('/api/power','shutdown'),('/api/power','restart')):
            for queue in ({'queue_running':[1],'queue_pending':[]},
                          {'queue_running':[],'queue_pending':[1]},{}):
                core.req=AsyncMock(return_value=queue)
                response,_=await self.json(path,{'action':action},auth)
                self.assertEqual(response.status,409)
                core.req.assert_awaited_once_with('/queue',3)
            core.req.reset_mock()
            core.active.add('job')
            response,_=await self.json(path,{'action':action},auth)
            self.assertEqual(response.status,409)
            core.active.clear()
            async with core.queue_lock:
                response,_=await self.json(path,{'action':action},auth)
                self.assertEqual(response.status,409)
            core.req.assert_not_called()
        self.power_cmd.assert_not_called()
        core.stop.assert_not_called()
        core.stop=AsyncMock()
        core.cfg['control']=False
        response,_=await self.json('/api/service',{'action':'stop'},{'X-Studio':'1'})
        self.assertEqual(response.status,200)
        core.stop.assert_awaited_once()

    async def test_offline_power_requires_closed_port(self):
        self.host.devices['paired']='phone'
        auth={'Authorization':'Bearer phone'}
        self.host.core.cfg['power']=True
        with patch.object(asyncio,'open_connection',new=AsyncMock(side_effect=[TimeoutError(),ConnectionRefusedError()])):
            response,_=await self.json('/api/power',{'action':'shutdown'},auth)
            self.assertEqual(response.status,409)
            self.power_cmd.assert_not_called()
            self.power_cmd.side_effect=[Mock(returncode=0),Mock(returncode=0)]
            response,data=await self.json('/api/power',{'action':'shutdown'},auth)
            self.assertEqual(response.status,200)
            self.assertTrue(data['shutting'])
            self.assertEqual(self.power_cmd.call_args.args[0][1],'/s')
            response,data=await self.json('/api/power',{'action':'cancel'},auth)
            self.assertEqual(response.status,200)
            self.assertFalse(data['shutting'])

    async def test_remote_power_excludes_submissions_and_rechecks_pairing(self):
        self.host.devices['paired']='phone'
        auth={'Authorization':'Bearer phone'}
        core=self.host.core
        core.cfg['power']=True
        async def submit(*args):
            response,_=await self.json('/api/power',{'action':'restart'},auth)
            self.assertEqual(response.status,409)
            return 'queued'
        core.submit=submit
        response,_=await self.json('/api/generate',{'values':{}},auth)
        self.assertEqual(response.status,200)
        async def queue(*args):
            for path,data in (('/api/generate',{'values':{}}),('/api/power',{'action':'restart'})):
                response,_=await self.json(path,data,auth)
                self.assertEqual(response.status,409)
            self.host.devices.clear()
            return {'queue_running':[],'queue_pending':[]}
        core.req=queue
        response,_=await self.json('/api/power',{'action':'shutdown'},auth)
        self.assertEqual(response.status,401)
        self.power_cmd.assert_not_called()

    async def test_desktop_settings_remain_local(self):
        self.host.devices['paired']='phone'
        phone={'X-Studio':'1','Authorization':'Bearer phone'}
        other={'X-Studio':'1','Origin':'https://example.org'}
        _,status=await self.json('/api/status',headers=phone)
        self.assertEqual(set(status),self.phone_fields)
        _,status=await self.json('/api/status',headers=other)
        self.assertNotIn('code',status)
        for headers in (phone,other):
            for path in ('/api/local-status','/api/boot','/api/revoke','/api/config','/api/pair','/api/scan'):
                with self.subTest(path=path,headers=headers):
                    response,_=await self.json(path,{} if path not in ('/api/local-status','/api/boot') else None,headers)
                    self.assertEqual(response.status,403)
        self.assertTrue(self.host.paired)

    async def test_revocation_during_comfy_status_check(self):
        self.host.devices['paired']='phone'
        async def revoke_during_status():
            self.host.devices.clear()
            return {'online':True,'queue':0,'device':'test'}
        self.host.core.status=revoke_during_status
        response,data=await self.json('/api/status',headers={'Authorization':'Bearer phone'})
        self.assertEqual(response.status,401)
        self.assertNotIn('device',data)

    async def test_local_pair_rotation_and_cors(self):
        response,_=await self.json('/api/pair',{},headers={'X-Studio':'1'})
        self.assertEqual(response.status,200)
        response,data=await self.json('/api/status',headers={'X-Studio':'1'})
        self.assertEqual(response.status,200)
        self.assertGreaterEqual(data['expires'],118)
        self.assertLessEqual(data['expires'],120)
        preflight=await self.client.options('/api/flows',headers={
            'Origin':'file://','Access-Control-Request-Method':'GET',
            'Access-Control-Request-Headers':'authorization',
        })
        self.assertEqual(preflight.status,204)
        self.assertIn('*',preflight.headers.get('Access-Control-Allow-Origin',''))

    async def test_single_pairing_for_workflows_and_console(self):
        response,_=await self.json('/api/console')
        self.assertEqual(response.status,401)
        response,claim=await self.json('/api/claim',{
            'code':f'{self.host.code:06d}','fingerprint':self.host.fingerprint})
        auth={'Authorization':'Bearer '+claim['token']}
        response,_=await self.json('/api/flows',headers=auth)
        self.assertEqual(response.status,200)
        core=self.host.core
        core.status=AsyncMock(return_value=dict(online=True,queue=0,device='GPU',vram=4096,free=1024))
        with patch.object(server.telemetry,'_smi',return_value=[]):
            response,metrics=await self.json('/api/console',headers=auth)
            self.assertEqual(response.status,200)
            self.assertEqual(set(metrics),{'cpu','cpuTemp','gpu','gpuTemp','vram','free',
                                           'device','uptime','processes','canFree'})
            self.assertEqual(metrics['device'],'GPU')
            self.assertEqual(metrics['free'],1024)
            self.assertIsNone(metrics['gpu'])
            self.assertFalse(metrics['canFree'])
            core.cfg['control']=True
            _,metrics=await self.json('/api/console',headers=auth)
            self.assertTrue(metrics['canFree'])
            core.status.return_value['queue']=1
            _,metrics=await self.json('/api/console',headers=auth)
            self.assertFalse(metrics['canFree'])
        await self.json('/api/unpair',{},auth)
        for path in ('/api/console','/api/flows'):
            response,_=await self.json(path,headers=auth)
            self.assertEqual(response.status,401)

    async def test_free_models_requires_control_and_empty_queue(self):
        self.host.devices['paired']='phone'
        auth={'Authorization':'Bearer phone'}
        core=self.host.core
        action={'action':'free'}
        response,_=await self.json('/api/service',action)
        self.assertEqual(response.status,401)
        response,_=await self.json('/api/service',action,auth)
        self.assertEqual(response.status,403)
        core.cfg['control']=True
        async with core.queue_lock:
            response,_=await self.json('/api/service',action,auth)
            self.assertGreaterEqual(response.status,400)
        core.req.assert_not_called()
        for queue in ({'queue_running':[1],'queue_pending':[]},
                      {'queue_running':[],'queue_pending':[1]},{}):
            core.req=AsyncMock(return_value=queue)
            response,_=await self.json('/api/service',action,auth)
            self.assertGreaterEqual(response.status,400)
            core.req.assert_awaited_once_with('/queue',3)
        core.req=AsyncMock(side_effect=[{'queue_running':[],'queue_pending':[]},b''])
        response,_=await self.json('/api/service',action,auth)
        self.assertEqual(response.status,200)
        self.assertEqual(core.req.await_args_list,[
            call('/queue',3),call('/free',timeout=8,raw=True,json={'unload_models':True,'free_memory':True})])

    def test_console_sensor_values_and_basename_only(self):
        cards=[['GPU 1','GPU-a','7','32','4000','2000'],
               ['GPU 2','GPU-b','64','48.5','8000','5000']]
        processes=[['GPU-a','1','other.exe','128'],
                   ['GPU-b','2',r'C:\private\example.exe','[N/A]'],
                   ['GPU-b','3','render.exe','42']]
        with patch.object(server.telemetry,'_smi',side_effect=[cards,processes]):
            metrics=server.telemetry.sample('cuda:0 GPU 2')
        self.assertEqual(metrics['gpu'],64)
        self.assertEqual(metrics['gpuTemp'],48.5)
        self.assertEqual(metrics['free'],5000*1024**2)
        self.assertEqual(metrics['processes'],[
            {'name':'render.exe','pid':3,'bytes':42*1024**2},
            {'name':'example.exe','pid':2,'bytes':None}])

    async def test_lan_status_and_udp_discovery_respects_toggle_and_source_network(self):
        with patch.object(server,'local_addresses',return_value=['192.168.137.1']):
            self.host.core.cfg['lan']=False
            self.assertFalse(self.host.public_status()['lan'])
            self.host.core.cfg['lan']=True
            self.assertTrue(self.host.public_status()['lan'])

        class Capture:
            def __init__(self): self.sent=[]
            def sendto(self,payload,address): self.sent.append((payload,address))

        protocol=server.StudioDiscovery(self.host)
        protocol.transport=Capture()
        nonce='a'*32
        query=f'HUIHUA-STUDIO/1 DISCOVER {nonce}'.encode('ascii')
        with patch.object(server,'same_lan_source',return_value=True):
            protocol.datagram_received(query,('192.168.137.42',45000))
        self.assertEqual(len(protocol.transport.sent),1)
        reply,address=protocol.transport.sent[0]
        self.assertIn(nonce,reply.decode('ascii'))
        self.assertIn(self.host.fingerprint,reply.decode('ascii'))
        self.assertEqual(address,('192.168.137.42',45000))

        protocol.transport.sent.clear()
        with patch.object(server,'same_lan_source',return_value=False):
            protocol.datagram_received(query,('192.168.137.42',45000))
        protocol.datagram_received(b'HUIHUA-STUDIO/1 DISCOVER nope',('192.168.137.42',45000))
        self.assertEqual(protocol.transport.sent,[])
        self.host.core.cfg['lan']=False
        with patch.object(server,'same_lan_source',return_value=True):
            protocol.datagram_received(query,('192.168.137.42',45000))
        self.assertEqual(protocol.transport.sent,[])

    async def test_local_png_import_uses_multipart(self):
        from aiohttp import FormData
        form=FormData()
        form.add_field('filename','shared-workflow.png')
        form.add_field('file',self.png({'nodes':[{'id':1,'type':'PreviewImage','inputs':{}}],'links':[]}),
                       filename='shared-workflow.png',content_type='image/png')
        response=await self.client.post('/api/import',data=form,headers={'X-Studio':'1'})
        result=await response.json()
        self.assertEqual(response.status,200,result)
        self.assertEqual(result['name'],'导入 / shared-workflow')
        response,view=await self.json('/api/flow?name='+result['name'],headers={'X-Studio':'1'})
        self.assertEqual(response.status,200,view)

if __name__=='__main__': unittest.main()
