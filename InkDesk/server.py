"""Loopback-first authenticated LAN bridge for ComfyUI."""
from __future__ import annotations
import asyncio, ctypes, hashlib, hmac, ipaddress, json, logging, os, secrets, socket, subprocess, time
from pathlib import Path
from threading import Lock
from urllib.parse import quote
from aiohttp import web
import engine
import telemetry
DEVICES=web.AppKey('devices',dict)

HOME=Path(os.getenv('APPDATA',str(Path.home()/'AppData/Roaming')))/'HuiHuaStudio'
ROOT=Path(__file__).resolve().parent
PAIR_RATE={}

VERSION='8.0.8'
WINDOW_TITLE='绘图台 Studio '+VERSION
DESKTOP_THEME_COLORS={
    'mint':('#2B9B82', '#FFFFFF'), 'violet':('#7657D9', '#FFFFFF'),
    'blue':('#287FC2', '#FFFFFF'), 'rose':('#C84D76', '#FFFFFF'),
    'amber':('#A36A16', '#FFFFFF'), 'slate':('#55718E', '#FFFFFF'),
    'light':('#6554DC', '#FFFFFF'), 'dark':('#1A2026', '#DCE5E8'),
}

def apply_native_titlebar(theme, hwnd):
    """Tint the Windows 11 caption when the embedded page changes theme."""
    key=str(theme or 'mint').lower()
    if key not in DESKTOP_THEME_COLORS or os.name != 'nt' or not hwnd: return False
    try:
        handle=ctypes.c_void_p(hwnd)
        def colorref(hex_value):
            value=str(hex_value).lstrip('#')
            r,g,b=(int(value[i:i+2],16) for i in (0,2,4))
            return ctypes.c_uint32(r | (g<<8) | (b<<16))
        # Older Windows versions can use immersive dark mode even when
        # per-window caption and text colours are not available.
        set_attr=ctypes.windll.dwmapi.DwmSetWindowAttribute
        dark=ctypes.c_int(key=='dark')
        set_attr(handle,20,ctypes.byref(dark),ctypes.sizeof(dark))
        for attr, color in ((35,DESKTOP_THEME_COLORS[key][0]),(36,DESKTOP_THEME_COLORS[key][1])):
            value=colorref(color)
            set_attr(handle,attr,ctypes.byref(value),ctypes.sizeof(value))
        return True
    except Exception:
        return False

class DesktopApi:
    def __init__(self):
        # WebView storage becomes available only after the native window is
        # created. Mirror the palette key for its very first frame.
        self._path=HOME/'appearance.json'
        saved=engine.read_json(self._path,'mint')
        self._theme=saved if isinstance(saved,str) and saved in DESKTOP_THEME_COLORS else 'mint'
        self._hwnd=None
        self._lock=Lock()

    def _before_show(self,window):
        self._hwnd=window.native.Handle.ToInt64()
        apply_native_titlebar(self._theme,self._hwnd)

    def set_theme(self, theme):
        if not isinstance(theme,str) or theme not in DESKTOP_THEME_COLORS: return False
        with self._lock:
            if theme!=self._theme:
                try:
                    engine.write_json(self._path,theme)
                    self._theme=theme
                except OSError:
                    logging.warning('无法保存窗口主题')
            return apply_native_titlebar(theme,self._hwnd)

def local_addresses():
    found=[]
    try:
        addresses=__import__('psutil').net_if_addrs()
        for entries in addresses.values():
            for entry in entries:
                try:
                    ip=ipaddress.ip_address(entry.address.split('%')[0])
                    if ip.version==4 and ip.is_private and not ip.is_loopback and not ip.is_link_local and str(ip) not in found:
                        found.append(str(ip))
                except ValueError: pass
    except Exception: pass
    return sorted(found)

def same_lan_source(address):
    try:
        source=ipaddress.ip_address(address.split('%')[0])
        if source.version!=4 or not source.is_private or source.is_loopback or source.is_link_local:
            return False
        for rows in __import__('psutil').net_if_addrs().values():
            for row in rows:
                try:
                    local=ipaddress.ip_interface(f"{row.address.split('%')[0]}/{row.netmask}")
                    if local.version==4 and source in local.network:
                        return True
                except (ValueError,AttributeError,TypeError):
                    continue
    except Exception:
        return False
    return False

class StudioDiscovery(asyncio.DatagramProtocol):
    """Small UDP discovery responder used by the Android client.

    The HTTP API remains authenticated; this datagram only advertises the
    address and public fingerprint so the user can still confirm the pairing
    code in the desktop window. It never carries a token or other data.
    """
    def __init__(self, host):
        self.host = host
        self.transport = None

    def connection_made(self, transport):
        self.transport = transport

    def datagram_received(self, data, address):
        try:
            text = data.decode('ascii', 'strict').strip()
            parts = text.split()
            if (not self.host.core.cfg.get('lan') or not same_lan_source(address[0]) or len(parts) != 3 or
                    parts[0] != 'HUIHUA-STUDIO/1' or parts[1] != 'DISCOVER' or
                    len(parts[2]) != 32 or any(c not in '0123456789abcdef' for c in parts[2])):
                return
            reply = f'HUIHUA-STUDIO/1 HERE {parts[2]} {self.host.fingerprint}'
            if self.transport:
                self.transport.sendto(reply.encode('ascii'), (address[0], address[1]))
        except (UnicodeError, ValueError, IndexError, OSError):
            return

def owner_token(request):
    header=request.headers.get('Authorization','')
    if header.startswith('Bearer ') and header.isascii():
        candidate=header[7:]
        for token in request.app[DEVICES].values():
            if hmac.compare_digest(candidate,token): return candidate
    # A phone credential must never select the desktop response. The desktop
    # WebView sends same-origin requests to the loopback server, without Bearer.
    if (not header and request.headers.get('X-Studio')=='1' and request.remote in ('127.0.0.1','::1')
            and request.headers.get('Origin') in (None,'http://127.0.0.1:17965','http://localhost:17965')):
        return 'local'
    return ''

def api(request): return web.json_response

def json_error(message,status=400): return web.json_response({'error':str(message)[:420]},status=status)

@web.middleware
async def cors(request,handler):
    if request.method=='OPTIONS':
        response=web.Response(status=204,headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET,POST,OPTIONS','Access-Control-Allow-Headers':'Authorization,Content-Type,X-Studio','Access-Control-Max-Age':'600'})
        return response
    try:
        response=await handler(request)
    except web.HTTPException as ex:
        response=ex
    response.headers['Access-Control-Allow-Origin']='*'
    response.headers['Access-Control-Expose-Headers']='Content-Length,Content-Type'
    response.headers['X-Content-Type-Options']='nosniff'
    response.headers['Cache-Control']='no-store'
    return response

@web.middleware
async def secure(request,handler):
    path=request.path
    if request.method=='OPTIONS': return web.Response(status=204)
    if path.startswith('/api/'):
        if path in ('/api/status','/api/claim'):
            pass
        elif path in ('/api/local-status','/api/pair','/api/revoke','/api/scan','/api/config','/api/boot'):
            if owner_token(request)!='local': return json_error('仅允许电脑端操作此设置',403)
        elif not owner_token(request):
            return json_error('需要先配对此手机',401)
    elif (path.startswith('/output/') and request.remote not in ('127.0.0.1','::1')
          and not owner_token(request)):
        return json_error('需要先配对此手机',401)
    try: return await handler(request)
    except web.HTTPException: raise
    except (ValueError,KeyError,TypeError,RuntimeError) as e: return json_error(str(e) or '请求失败')
    except Exception:
        logging.exception('local API error')
        return json_error('电脑端请求失败，请检查应用日志',500)

class Host:
    def __init__(self):
        HOME.mkdir(parents=True,exist_ok=True)
        self.core=engine.Engine(HOME)
        cfg=self.core.cfg
        self.cfg_path=self.core.cfg_file
        self.secret_file=HOME/'server.key'
        if not self.secret_file.exists(): self.secret_file.write_bytes(secrets.token_bytes(32))
        try: os.chmod(self.secret_file,0o600)
        except OSError: pass
        self.secret=self.secret_file.read_bytes()
        self.devices={}
        for row in self.read_devices():
            if isinstance(row,dict) and isinstance(row.get('key'),str) and row['key']: self.devices[row.get('id','')]=row['key']
        self.enabled_until=time.monotonic()+120
        self.code=secrets.randbelow(1_000_000)
        self.shutting=False
        self.control_lock=asyncio.Lock()
        self.submitting=0
        self.http=None
        self.runner=None
        self.site=None
        self.extra_sites={}
        self.discovery_sockets={}
        self.network_task=None
        self.console_lock=asyncio.Lock()
        self.console_sample={}
        self.console_expires=0
        self.console_device=''
        self.loop=None

    def read_devices(self):
        try: return json.loads((HOME/'paired.json').read_text('utf-8'))
        except (ValueError,OSError): return []

    @property
    def paired(self): return bool(self.devices)

    @property
    def lan_addresses(self):
        # Keep discovery available on both Windows Mobile Hotspot and a phone hotspot.
        # Every non-local API still requires pairing authentication.
        return local_addresses()

    @property
    def fingerprint(self):
        return hashlib.sha256(self.secret).hexdigest()[:16].upper()

    def rotate_code(self):
        self.code=secrets.randbelow(1_000_000)
        self.enabled_until=time.monotonic()+120

    async def phone_status(self):
        # Keep the mobile schema explicit even when additional PC fields are added.
        s=await self.core.status()
        allowed=('online','device','vram','free','queue','managed')
        return {**{key:s[key] for key in allowed if key in s},'fingerprint':self.fingerprint,
                'power':bool(self.core.cfg.get('power')),'control':bool(self.core.cfg.get('control')),
                'shutting':self.shutting}

    async def local_status(self):
        s=await self.phone_status()
        addrs=self.lan_addresses if self.core.cfg.get('lan') else []
        return {**s,'root':self.core.cfg.get('root',''),'python':self.core.cfg.get('python',''),
                'extra':self.core.cfg.get('extra',''),'port':self.core.cfg.get('port',8188),
                'lan':bool(self.core.cfg.get('lan')),'addresses':[ip+':17965' for ip in addrs],
                'code':f'{self.code:06d}' if time.monotonic()<self.enabled_until else '',
                'expires':max(0,int(self.enabled_until-time.monotonic())),'paired':self.paired,
                'output':'/output'}

    async def status_response(self,request,token):
        if token=='local':
            return web.json_response(await self.local_status())
        expired='配对已失效，请在「模型工作流 → 连接管理」解除配对后重新连接'
        if not token:
            return json_error(expired,401)
        status=await self.phone_status()
        if owner_token(request)!=token:
            return json_error(expired,401)
        return web.json_response(status)

    async def idle_queue(self,allow_offline):
        """A failed or incomplete queue response is not evidence of an idle service."""
        port=self.core.cfg['port']
        try:
            queue=await self.core.req('/queue',3)
        except ValueError:
            # Power controls must also work after ComfyUI has been stopped. Only a
            # refused loopback connection, not a timeout, confirms a closed port.
            if not allow_offline or self.core.managed: return False
            try:
                _,writer=await asyncio.wait_for(asyncio.open_connection('127.0.0.1',port),3)
            except ConnectionRefusedError:
                return port==self.core.cfg['port'] and not self.core.managed
            except (OSError,TimeoutError):
                return False
            writer.close()
            return False
        return (port==self.core.cfg['port'] and isinstance(queue,dict)
                and queue.get('queue_running')==[] and queue.get('queue_pending')==[])

    async def windows_power(self,action):
        cancel=action=='cancel'
        if cancel and not self.shutting: return json_error('当前没有待取消的电源操作',409)
        args=['/a'] if cancel else ['/s' if action=='shutdown' else '/r','/t','60','/c','已配对的手机要求电源操作']
        try:
            result=await asyncio.to_thread(subprocess.run,['shutdown.exe',*args],
                creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0),stdin=subprocess.DEVNULL,
                capture_output=True,check=False,timeout=8)
        except (OSError,subprocess.TimeoutExpired):
            return json_error('无法确认电源操作结果，请查看电脑上的系统提示',502)
        if result.returncode!=0:
            label='取消电源操作' if cancel else ('关机' if action=='shutdown' else '重启')
            return json_error(f'Windows 未能{label}（错误码 {result.returncode}），请在电脑上检查',502)
        self.shutting=not cancel
        return None

    async def guarded_control(self,request,token,action):
        """Serialize power and remote stop with Studio submissions and memory release."""
        if owner_token(request)!=token: return json_error('配对已失效，请重新连接',401)
        permission='control' if action=='stop' else 'power'
        if token!='local' and not self.core.cfg.get(permission):
            return json_error('电脑端尚未允许手机执行此操作',403)
        if self.control_lock.locked(): return json_error('正在执行其他控制操作，请稍后再试',409)
        async with self.control_lock:
            if action=='cancel': return await self.windows_power(action)
            if self.shutting: return json_error('已有待执行的关机或重启，请先取消',409)
            if self.submitting or self.core.active or self.core.queue_lock.locked():
                return json_error('绘图任务正在处理，请稍后再试',409)
            async with self.core.queue_lock:
                if not await self.idle_queue(allow_offline=action!='stop') or self.core.active:
                    return json_error('绘图队列有任务或暂时无法确认队列为空，请稍后再试',409)
                if owner_token(request)!=token: return json_error('配对已失效，请重新连接',401)
                if token!='local' and not self.core.cfg.get(permission):
                    return json_error('电脑端已关闭此操作的权限',403)
                if action=='stop':
                    await self.core.stop()
                    return None
                return await self.windows_power(action)

    async def console_status(self,token):
        status=await self.core.status()
        device=str(status.get('device') or '')
        async with self.console_lock:
            if self.console_expires<=time.monotonic() or self.console_device!=device:
                self.console_sample=await asyncio.to_thread(telemetry.sample,device)
                self.console_device=device
                self.console_expires=time.monotonic()+2
            metrics=self.console_sample.copy()
        if not metrics.get('device'):
            metrics.update(device=device,vram=status.get('vram') or None,free=status.get('free'))
        allowed=token=='local' or self.core.cfg.get('control')
        metrics['canFree']=bool(allowed and status.get('online') and status.get('queue')==0
                                and not self.core.active and not self.core.queue_lock.locked() and not self.shutting)
        return metrics

    def public_status(self):
        addresses=self.lan_addresses if self.core.cfg.get('lan') else []
        return {'service':'huihua-studio','name':'绘图台 Studio','version':VERSION,
                'port':17965,'fingerprint':self.fingerprint,
                'lan':bool(self.core.cfg.get('lan') and addresses)}

    async def handle(self,request):
        r=web.AppRunner(self.web_app,access_log=None,shutdown_timeout=8)
        await r.setup()
        # Bind every current private IPv4 interface for either hotspot direction.
        hosts=['127.0.0.1'] + (self.lan_addresses if self.core.cfg.get('lan') else [])
        hosts=list(dict.fromkeys(hosts))
        started=[]
        try:
            for host in hosts:
                site=web.TCPSite(r,host,17965,backlog=32)
                await site.start()
                started.append(host)
                if host!='127.0.0.1': self.extra_sites[host]=site
            # Publish readiness only after every requested listener is live.
            self.runner=r
            self.site=started
            await self.sync_lan()
        except OSError:
            for address in hosts:
                try:
                    ss=socket.socket()
                    try: ss.bind((address,17965))
                    finally:ss.close()
                    continue
                except OSError: continue
            await r.cleanup()
            self.runner=None
            raise RuntimeError('无法启用局域网接口，请检查端口 17965 或 Windows 防火墙设置')
        return started

    async def sync_lan(self):
        """Keep listeners synced as Wi-Fi or hotspot interfaces appear and disappear."""
        if self.runner is None: return
        enabled=bool(self.core.cfg.get('lan'))
        wanted=set(self.lan_addresses) if enabled else set()
        active=set(self.extra_sites)
        for host in active-wanted:
            try: await self.extra_sites[host].stop()
            except Exception: pass
            self.extra_sites.pop(host,None)
            if self.site and host in self.site: self.site.remove(host)
        current=set(self.site or [])
        if not enabled:
            current={'127.0.0.1'}
        add=sorted(wanted-active)
        for host in add:
            site=web.TCPSite(self.runner,host,17965,backlog=32)
            try: await site.start()
            except OSError as e:
                logging.warning('LAN bind failed on %s: %s',host,e)
                raise ValueError('局域网端口开启失败；请允许绘图台 Studio 通过 Windows 防火墙')
            self.extra_sites[host]=site
            if self.site is not None and host not in self.site: self.site.append(host)
        live_lan=set(self.lan_addresses) if enabled else set()
        for host in set(self.discovery_sockets)-live_lan:
            self.discovery_sockets.pop(host).close()
        loop=asyncio.get_running_loop()
        for host in sorted(live_lan-set(self.discovery_sockets)):
            try:
                protocol=StudioDiscovery(self)
                transport,_=await loop.create_datagram_endpoint(
                    lambda protocol=protocol:protocol,local_addr=(host,17965),family=socket.AF_INET)
                self.discovery_sockets[host]=transport
            except OSError as e:
                logging.warning('LAN discovery bind failed on %s: %s',host,e)

    async def watch_lan(self):
        """Notice hotspot and Wi-Fi interface changes while Studio is open."""
        while True:
            await asyncio.sleep(2)
            try:
                await self.sync_lan()
            except Exception as exc:
                logging.warning('局域网接口同步失败：%s',exc)

    async def shutdown(self):
        if self.network_task:
            self.network_task.cancel()
            try: await self.network_task
            except asyncio.CancelledError: pass
            self.network_task=None
        for transport in self.discovery_sockets.values(): transport.close()
        self.discovery_sockets.clear()
        if self.runner: await self.runner.cleanup()
        self.extra_sites.clear()
        await self.core.close()

    async def route(self,request):
        p=request.path
        if p=='/api/status':
            token=owner_token(request)
            if token or request.headers.get('Authorization'):
                return await self.status_response(request,token)
            return web.json_response(self.public_status())
        if p=='/api/local-status':
            if request.headers.get('X-Studio')!='1' or request.remote not in ('127.0.0.1','::1'): return json_error('仅允许电脑端查看',403)
            return web.json_response(await self.local_status())
        if p=='/api/pair' and request.method=='POST':
            if request.remote not in ('127.0.0.1','::1') or request.headers.get('X-Studio')!='1': return json_error('仅允许电脑端刷新配对码',403)
            self.rotate_code()
            return web.json_response(await self.local_status())
        if p=='/api/revoke' and request.method=='POST':
            if request.remote not in ('127.0.0.1','::1') or request.headers.get('X-Studio')!='1': return json_error('仅允许电脑端撤销所有配对',403)
            self.devices.clear()
            self.rotate_code()
            engine.write_json(HOME/'paired.json',[])
            return web.json_response(await self.local_status())
        if p=='/api/claim' and request.method=='POST':
            ip=request.remote or '?'
            previous,count=PAIR_RATE.get(ip,(0,0))
            now=time.monotonic()
            if now-previous>60: previous,count=now,0
            if count>=8: return json_error('尝试次数过多，请一分钟后再试',429)
            PAIR_RATE[ip]=(previous,count+1)
            data=await request.json()
            code=str(data.get('code','')) if isinstance(data,dict) else ''
            finger=str(data.get('fingerprint','')) if isinstance(data,dict) else ''
            if len(finger)!=16 or not hmac.compare_digest(finger.upper(),self.fingerprint):
                return json_error('电脑安全指纹不一致，请核对电脑窗口',403)
            if time.monotonic()>self.enabled_until or not hmac.compare_digest(code,f'{self.code:06d}'):
                return json_error('配对码错误或已过期，请在电脑端刷新',403)
            if len(self.devices)>=12:
                return json_error('已达到手机配对上限；先解除不再使用的设备',409)
            identifier=secrets.token_hex(8)
            token=secrets.token_urlsafe(36)
            self.devices[identifier]=token
            write_json=engine.write_json
            write_json(HOME/'paired.json',[{'id':k,'key':v} for k,v in self.devices.items()])
            self.rotate_code()
            return web.json_response({'token':token,'device':identifier,'fingerprint':self.fingerprint})
        token=owner_token(request)
        if p.startswith('/api/') and p!='/api/status' and p!='/api/local-status' and not token: return json_error('请先配对此手机',401)
        if p=='/api/boot':
            return web.json_response(await self.local_status())
        if p=='/api/console' and request.method=='GET':
            metrics=await self.console_status(token)
            if owner_token(request)!=token: return json_error('配对已失效，请重新连接',401)
            return web.json_response(metrics)
        if p=='/api/scan' and request.method=='POST':
            payload=await request.json(); extra=str(payload.get('extra',''))
            installs=await asyncio.to_thread(__import__('workflows').discover,extra)
            return web.json_response({'installs':installs})
        if p=='/api/config' and request.method=='POST':
            payload=await request.json()
            cfg=self.core.cfg
            root=payload.get('root',cfg.get('root',''))
            python=payload.get('python',cfg.get('python',''))
            port=int(payload.get('port',cfg.get('port',8188)))
            extra=str(payload.get('extra',cfg.get('extra','')))
            if not 1024<=port<=65535: raise ValueError('ComfyUI 端口必须在 1024–65535 之间')
            if root:
                r=Path(root).resolve(); exe=Path(python).resolve()
                if not (r/'main.py').is_file() or not exe.is_file() or exe.name.lower()!='python.exe': raise ValueError('请从扫描结果选择正确的 ComfyUI 和 Python')
            if self.core.managed and root!=cfg.get('root'): raise ValueError('先停止由绘图台启动的 ComfyUI，再切换安装目录')
            cfg.update(root=str(Path(root).resolve()) if root else '',python=str(Path(python).resolve()) if python else '',
                       port=port,extra=extra,lan=bool(payload.get('lan',cfg.get('lan'))),
                       control=bool(payload.get('control',cfg.get('control'))),
                       power=bool(payload.get('power',cfg.get('power'))))
            engine.write_json(self.cfg_path,cfg)
            await self.sync_lan()
            self.core.metadata={}
            return web.json_response(await self.local_status())
        if p=='/api/service' and request.method=='POST':
            action=(await request.json()).get('action')
            if owner_token(request)!=token: return json_error('配对已失效，请重新连接',401)
            if action in ('start','stop','free') and token!='local' and not self.core.cfg.get('control'):
                return json_error('电脑端尚未允许手机远程控制 ComfyUI',403)
            if action=='start':
                if self.control_lock.locked() or self.shutting:
                    return json_error('正在执行控制操作，请稍后再启动服务',409)
                self.core.launch()
            elif action=='stop' and token=='local':
                await self.core.stop()
            elif action in ('stop','cancel'):
                error=await self.guarded_control(request,token,action)
                if error is not None: return error
            elif action=='free':
                if self.shutting: return json_error('电脑即将关机或重启，暂时无法释放显存',409)
                await self.core.free_memory()
                self.console_expires=0
            else: raise ValueError('无效服务操作')
            return await self.status_response(request,token)
        if p=='/api/flows': return web.json_response({'flows':await asyncio.to_thread(self.core.flows)})
        if p=='/api/flow': return web.json_response(await self.core.inspect(request.query.get('name','')))
        if p=='/api/import' and request.method=='POST':
            if request.content_type.startswith('multipart/form-data'):
                filename=''
                raw=None
                reader=await request.multipart()
                while part:=await reader.next():
                    if part.name=='filename': filename=(await part.text())[:180]
                    elif part.name=='file':
                        raw=await part.read(decode=False)
                if raw is None: raise ValueError('请选择工作流文件')
                name=self.core.add(filename,raw)
            else:
                data=await request.json()
                name=self.core.add(str(data.get('filename','')),data.get('data'))
            return web.json_response({'name':name})
        if p=='/api/upload' and request.method=='POST':
            payload=await request.json()
            return web.json_response({'name':await self.core.upload(str(payload.get('data','')))})
        if p=='/api/generate' and request.method=='POST':
            data=await request.json()
            if self.control_lock.locked() or self.shutting:
                return json_error('电脑正在执行控制操作，暂时无法提交绘图任务',409)
            self.submitting+=1
            try:
                return web.json_response({'id':await self.core.submit(str(data.get('name','')),data.get('values'),token)})
            finally:
                self.submitting-=1
        if p=='/api/job': return web.json_response(self.core.job(request.query.get('id',''),token))
        if p=='/api/cancel' and request.method=='POST':
            await self.core.cancel(str((await request.json()).get('id','')),token)
            return web.json_response({'ok':True})
        if p=='/api/history': return web.json_response({'items':self.core.history(token)})
        if p=='/api/unpair' and request.method=='POST':
            identifier=next((k for k,v in self.devices.items() if hmac.compare_digest(v,token)),None)
            if identifier:
                self.devices.pop(identifier,None);engine.write_json(HOME/'paired.json',[{'id':k,'key':v} for k,v in self.devices.items()])
            return web.json_response({'ok':True})
        if p=='/api/power' and request.method=='POST':
            if not self.core.cfg.get('power'): return json_error('手机远程电源功能尚未在电脑设置中启用',403)
            action=(await request.json()).get('action')
            if action not in ('shutdown','restart','cancel'): raise ValueError('未知的电源操作')
            error=await self.guarded_control(request,token,action)
            if error is not None: return error
            return web.json_response({'ok':True,'shutting':self.shutting})
        if p.startswith('/output/'):
            name=p.rsplit('/',1)[-1]
            if '/' in name or '\\' in name or '..' in name or name.endswith('.json'): return json_error('文件不存在',404)
            file=HOME/'output'/name
            if not file.is_file(): return json_error('文件不存在',404)
            return web.FileResponse(file,headers={'Cache-Control':'private, max-age=300'})
        if p=='/': return web.FileResponse(ROOT/'ui/index.html')
        if p=='/mark.png': return web.FileResponse(ROOT/'ui/mark.png')
        if p in ('/desk.css','/desk.js'): return web.FileResponse(ROOT/'ui'/p[1:])
        if p.startswith('/ui/'):
            part=p[len('/ui/'):]
            if '/' in part or '\\' in part or part.startswith('.'): return json_error('文件不存在',404)
            file=ROOT/'ui'/part
            if file.is_file(): return web.FileResponse(file)
            return json_error('文件不存在',404)
        if p.startswith('/tools/'):
            base=ROOT/'tools'
            file=(base/p[len('/tools/'):]).resolve()
            if file.is_relative_to(base.resolve()) and file.is_file(): return web.FileResponse(file)
            return json_error('创作工具文件不存在',404)
        if p=='/output' or p=='/favicon.ico': return web.Response(status=204)
        return json_error('没有此接口',404)

    def build_app(self):
        app=web.Application(middlewares=[cors,secure],client_max_size=34*1024*1024)
        app[DEVICES]=self.devices
        app.router.add_route('*','/{tail:.*}',self.route)
        return app

def create():
    host=Host()
    host.web_app=host.build_app()
    return host

def run():
    host=create()
    return host

if __name__=='__main__':
    import webview
    from threading import Event, Thread
    import time
    ready=Event()
    startup_error=[]
    def boot():
        async def start():
            await host.core.start()
            await host.handle(None)
            host.network_task=asyncio.create_task(host.watch_lan())
        host.loop=asyncio.new_event_loop()
        try:
            asyncio.set_event_loop(host.loop)
            host.loop.run_until_complete(start())
        except BaseException as exc:
            startup_error.append(exc)
        finally:
            ready.set()
        if host.runner is not None:
            host.loop.run_forever()
            host.loop.run_until_complete(host.shutdown())
        host.loop.close()
    host=create()
    srv=Thread(target=boot,daemon=True);srv.start()
    ready.wait(8)
    if startup_error or host.runner is None:
        reason=str(startup_error[0]) if startup_error else '端口 17965 未能绑定'
        raise SystemExit('绘图台 Studio 后端启动失败：'+reason)
    native_api=DesktopApi()
    initial_bg='#101418' if native_api._theme=='dark' else '#f6f7fb'
    window=webview.create_window(WINDOW_TITLE,url='http://127.0.0.1:17965/',width=1460,height=960,min_size=(980,700),background_color=initial_bg,js_api=native_api)
    window.events.before_show += native_api._before_show
    def on_closed():
        loop=host.loop
        if loop and loop.is_running():
            def finish(): loop.create_task(host.shutdown()).add_done_callback(lambda _: loop.stop())
            loop.call_soon_threadsafe(finish)
    window.events.closed += on_closed
    webview.settings['ALLOW_DOWNLOADS']=True
    # Reuse the same profile across new application versions and install paths.
    profile=Path(os.getenv('LOCALAPPDATA', str(HOME.parent)))/'HuiHuaStudio'/'WebView'
    webview.start(icon=str(ROOT/'studio.ico'),gui='edgechromium',debug=False,
                  private_mode=False,storage_path=str(profile))
    if host.loop and host.loop.is_running():
        host.loop.call_soon_threadsafe(host.loop.stop)
    srv.join(6)








