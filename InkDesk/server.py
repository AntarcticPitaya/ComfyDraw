"""Loopback-first authenticated LAN bridge for ComfyUI."""
from __future__ import annotations
import asyncio, ctypes, errno, hashlib, hmac, ipaddress, json, logging, math, os, secrets, socket, subprocess, time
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

VERSION='8.0.9'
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
        elif path in ('/api/local-status','/api/pair','/api/revoke','/api/revoke-device',
                      '/api/device-permissions','/api/scan','/api/config','/api/boot'):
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
        self.device_info={}
        self.seen_saved=0
        for row in self.read_devices():
            if not isinstance(row,dict) or not isinstance(row.get('key'),str) or not row['key']: continue
            identifier=row.get('id','')
            self.devices[identifier]=row['key']
            self.device_info[identifier]=dict(name=str(row.get('name') or '手机 '+identifier[-4:])[:60],
                                              control=row.get('control',True) is True,
                                              power=row.get('power',True) is True,
                                              lastSeen=row.get('lastSeen') if isinstance(row.get('lastSeen'),int) else 0)
        self.enabled_until=time.monotonic()+120
        self.code=secrets.randbelow(1_000_000)
        self.power_path=HOME/'power.json'
        record=engine.read_json(self.power_path,{})
        self.pending_power=None
        if (isinstance(record,dict) and record.get('action') in ('restart','shutdown')
                and isinstance(record.get('deadline'),int) and isinstance(record.get('boot'),(float,int))
                and 0<record['deadline']-time.time()*1000<=60000
                and abs(engine.psutil.boot_time()-record['boot'])<3):
            self.pending_power={**record,'unverified':True}
        self.control_lock=asyncio.Lock()
        self.config_lock=asyncio.Lock()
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

    def save_devices(self):
        engine.write_json(HOME/'paired.json',[{'id':k,'key':v,**self.device_info.get(k,{})}
                                               for k,v in self.devices.items()])
        self.seen_saved=time.monotonic()

    def mark_seen(self,token):
        if not token or token=='local': return
        for identifier,key in self.devices.items():
            if not hmac.compare_digest(key,token): continue
            info=self.device_info.setdefault(identifier,{'name':'手机 '+identifier[-4:]})
            info['lastSeen']=int(time.time()*1000)
            if time.monotonic()-self.seen_saved>=60:
                try: self.save_devices()
                except OSError: pass
            return

    def device_list(self):
        now=time.time()*1000
        devices=[]
        for identifier in self.devices:
            info=self.device_info.get(identifier,{})
            seen=info.get('lastSeen',0)
            devices.append(dict(id=identifier,name=info.get('name','手机 '+identifier[-4:]),
                                control=info.get('control',True),power=info.get('power',True),
                                online=0<=now-seen<20000,lastSeen=seen))
        return devices

    def phone_allowed(self,token,permission):
        """A device may narrow, but never override, the desktop's global switch."""
        if not self.core.cfg.get(permission): return False
        for identifier,key in self.devices.items():
            if hmac.compare_digest(key,token):
                return self.device_info.get(identifier,{}).get(permission,True) is True
        return False

    def power_status(self):
        pending=self.pending_power
        if not pending: return None
        remaining=math.ceil(pending['deadline']/1000-time.time())
        if remaining<=0:
            self.clear_power()
            return None
        return dict(action=pending['action'],deadline=pending['deadline'],remaining=remaining,
                    unverified=pending.get('unverified',False))

    def clear_power(self):
        self.pending_power=None
        try: self.power_path.unlink(missing_ok=True)
        except OSError: pass

    @property
    def shutting(self): return bool(self.power_status())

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

    async def phone_status(self,token='local'):
        # Keep the mobile schema explicit even when additional PC fields are added.
        s=await self.core.status()
        allowed=('online','device','vram','free','queue','managed')
        power=self.power_status()
        permissions={k:bool(self.core.cfg.get(k)) if token=='local' else self.phone_allowed(token,k)
                     for k in ('power','control')}
        return {**{key:s[key] for key in allowed if key in s},'fingerprint':self.fingerprint,**permissions,
                'jobRecovery':True,'shutting':bool(power),**({'powerAction':power} if power else {})}

    async def local_status(self):
        s=await self.phone_status()
        addrs=self.lan_addresses if self.core.cfg.get('lan') else []
        return {**s,'root':self.core.cfg.get('root',''),'python':self.core.cfg.get('python',''),
                'extra':self.core.cfg.get('extra',''),'port':self.core.cfg.get('port',8188),
                'lan':bool(self.core.cfg.get('lan')),'addresses':[ip+':17965' for ip in addrs],
                'code':f'{self.code:06d}' if time.monotonic()<self.enabled_until else '',
                'expires':max(0,int(self.enabled_until-time.monotonic())),'paired':self.paired,
                'devices':self.device_list(),'output':'/output'}

    async def status_response(self,request,token):
        if token=='local':
            return web.json_response(await self.local_status())
        expired='配对已失效，请在「模型工作流 → 连接管理」解除配对后重新连接'
        if not token:
            return json_error(expired,401)
        status=await self.phone_status(token)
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
        if not cancel:
            # Journal intent before issuing the command: a timeout or crash
            # cannot prove Windows did not receive it. Recovery never replays it.
            pending=dict(action=action,deadline=int(time.time()*1000)+60000,
                         boot=engine.psutil.boot_time(),unverified=True)
            engine.write_json(self.power_path,pending)
        try:
            result=await asyncio.to_thread(subprocess.run,['shutdown.exe',*args],
                creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0),stdin=subprocess.DEVNULL,
                capture_output=True,check=False,timeout=8)
        except OSError:
            if not cancel: self.clear_power()
            return json_error('无法调用 Windows 电源服务，请在电脑上检查',502)
        except subprocess.TimeoutExpired:
            if not cancel: self.pending_power=pending
            elif self.pending_power: self.pending_power['unverified']=True
            return json_error('无法确认电源操作结果，请查看电脑上的系统提示',502)
        if result.returncode!=0:
            if cancel and result.returncode==1116:  # Windows: no shutdown in progress
                self.clear_power()
                return None
            if not cancel: self.clear_power()
            elif self.pending_power: self.pending_power['unverified']=True
            label='取消电源操作' if cancel else ('关机' if action=='shutdown' else '重启')
            return json_error(f'Windows 未能{label}（错误码 {result.returncode}），请在电脑上检查',502)
        if cancel: self.clear_power()
        else: self.pending_power={**pending,'unverified':False}
        return None

    async def guarded_control(self,request,token,action):
        """Serialize power and all service stops with Studio submissions and memory release."""
        if owner_token(request)!=token: return json_error('配对已失效，请重新连接',401)
        permission='control' if action in ('stop','free') else 'power'
        if token!='local' and not self.phone_allowed(token,permission):
            return json_error('电脑端尚未允许手机执行此操作',403)
        if self.control_lock.locked(): return json_error('正在执行其他控制操作，请稍后再试',409)
        async with self.control_lock:
            if action=='cancel': return await self.windows_power(action)
            if self.shutting: return json_error('已有待执行的关机或重启，请先取消',409)
            if self.submitting or self.core.active or self.core.queue_lock.locked():
                return json_error('绘图任务正在处理，请稍后再试',409)
            async with self.core.queue_lock:
                if not await self.idle_queue(allow_offline=permission=='power') or self.core.active:
                    return json_error('绘图队列有任务或暂时无法确认队列为空，请稍后再试',409)
                if owner_token(request)!=token: return json_error('配对已失效，请重新连接',401)
                if token!='local' and not self.phone_allowed(token,permission):
                    return json_error('电脑端已关闭此操作的权限',403)
                if action=='free':
                    # The queue check above can outlive the device permission.
                    # Dispatch only after rechecking it under the same queue lock.
                    await self.core.req('/free',timeout=8,raw=True,json={'unload_models':True,'free_memory':True})
                    self.console_expires=0
                    return None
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
        allowed=token=='local' or self.phone_allowed(token,'control')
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
        except (OSError,ValueError) as exc:
            await r.cleanup()
            self.runner=None
            if getattr(exc,'errno',None) in (errno.EADDRINUSE,10048) or getattr(exc,'winerror',None)==10048:
                raise RuntimeError('端口 17965 已被占用。请切换到已打开的绘图台；若没有打开，请检查端口占用后重试。') from None
            raise RuntimeError('无法启用本机或局域网端口 17965，请检查网络和 Windows 防火墙设置。') from None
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

    async def configure(self,payload):
        previous=self.core.cfg.copy()
        cfg=previous.copy()
        for key in ('lan','control','power'):
            if key in payload: cfg[key]=bool(payload[key])
        if 'extra' in payload: cfg['extra']=str(payload['extra']).strip()
        if 'port' in payload:
            cfg['port']=int(payload['port'])
            if not 1024<=cfg['port']<=65535: raise ValueError('ComfyUI 端口必须在 1024–65535 之间')
        for key in ('root','python'):
            if key not in payload: continue
            text=str(payload[key] or '').strip().strip('"')
            if text==previous[key]: continue
            cfg[key]=str(Path(text).expanduser().resolve()) if text else ''
        if cfg['root'] and cfg['root']!=previous['root'] and not (Path(cfg['root'])/'main.py').is_file():
            raise ValueError('所选 ComfyUI 目录缺少 main.py')
        if cfg['python'] and cfg['python']!=previous['python']:
            exe=Path(cfg['python'])
            if not exe.is_file() or exe.name.lower() not in ('python.exe','pythonw.exe'):
                raise ValueError('请选择正确的 python.exe，或清空解释器路径以连接已运行的服务')
        changed=any(cfg[k]!=previous[k] for k in ('root','port','python'))
        if not changed:
            await self.apply_config(previous,cfg)
            return None
        if self.core.managed: return json_error('请先停止绘图台托管的 ComfyUI，再切换目录、解释器或端口',409)
        if self.control_lock.locked() or self.submitting or self.core.active or self.core.queue_lock.locked() or self.shutting:
            return json_error('绘图或服务操作进行中，暂时无法切换连接',409)
        async with self.control_lock,self.core.queue_lock:
            if cfg['port']!=previous['port'] and not await self.idle_queue(allow_offline=True):
                return json_error('原 ComfyUI 队列有任务或暂时无法确认空闲，请稍后切换端口',409)
            await self.apply_config(previous,cfg)
            self.core.invalidate_metadata()
            if cfg['port']!=previous['port'] and hasattr(self.core,'ws_task'):
                self.core.ws_task.cancel()
                self.core.ws_task=asyncio.create_task(self.core.watch())
        return None

    async def apply_config(self,previous,cfg):
        self.core.cfg.update(cfg)
        try:
            if previous['lan']!=cfg['lan']: await self.sync_lan()
            engine.write_json(self.cfg_path,cfg)
        except Exception:
            self.core.cfg.update(previous)
            if previous['lan']!=cfg['lan']: await self.sync_lan()
            raise
        if cfg['lan'] and not previous['lan']: self.rotate_code()
        if cfg['extra']!=previous['extra']: self.core.flow_map={}

    async def route(self,request):
        p=request.path
        token=owner_token(request)
        self.mark_seen(token)
        if p=='/api/status':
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
        if p=='/api/device-permissions' and request.method=='POST':
            if token!='local': return json_error('仅允许电脑端修改设备权限',403)
            data=await request.json()
            if not isinstance(data,dict) or any(type(data.get(k)) is not bool for k in ('power','control')):
                return json_error('请选择服务和电源权限')
            identifier=data.get('id')
            if not isinstance(identifier,str) or identifier not in self.devices:
                return json_error('设备已解除配对，请刷新',404)
            previous=self.device_info.get(identifier,{})
            self.device_info[identifier]={**previous,'control':data['control'],'power':data['power']}
            try: self.save_devices()
            except OSError:
                self.device_info[identifier]=previous
                return json_error('未能保存设备权限，请检查电脑存储空间',500)
            return web.json_response(await self.local_status())
        if p in ('/api/revoke','/api/revoke-device') and request.method=='POST':
            if token!='local': return json_error('仅允许电脑端撤销配对',403)
            data=await request.json()
            if p=='/api/revoke-device' or 'id' in data:
                identifier=data.get('id')
                if not identifier or identifier not in self.devices: return json_error('设备已解除配对，请刷新',404)
                self.devices.pop(identifier)
                self.device_info.pop(identifier,None)
            elif data=={}:
                self.devices.clear()
                self.device_info.clear()
            else: return json_error('请选择要解除配对的设备')
            self.save_devices()
            self.rotate_code()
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
            if time.monotonic()>=self.enabled_until:
                return json_error('配对码已过期，请在电脑端生成新码',403)
            if not code.isascii() or not hmac.compare_digest(code,f'{self.code:06d}'):
                return json_error('配对码不正确，请核对电脑显示的 6 位数字',403)
            if len(self.devices)>=12:
                return json_error('已达到手机配对上限；先解除不再使用的设备',409)
            identifier=secrets.token_hex(8)
            token=secrets.token_urlsafe(36)
            self.devices[identifier]=token
            name=' '.join(str(data.get('name') or data.get('deviceName') or '').split())[:60]
            self.device_info[identifier]=dict(name=name or '手机 '+identifier[-4:],lastSeen=int(time.time()*1000))
            self.save_devices()
            self.rotate_code()
            return web.json_response({'token':token,'device':identifier,'fingerprint':self.fingerprint})
        if p.startswith('/api/') and p!='/api/status' and p!='/api/local-status' and not token: return json_error('请先配对此手机',401)
        if p=='/api/boot':
            return web.json_response(await self.local_status())
        if p=='/api/console' and request.method=='GET':
            metrics=await self.console_status(token)
            if owner_token(request)!=token: return json_error('配对已失效，请重新连接',401)
            return web.json_response(metrics)
        if p=='/api/scan' and request.method=='POST':
            payload=await request.json(); extra=str(payload.get('root') or payload.get('extra') or '').strip()
            installs=await asyncio.to_thread(__import__('workflows').discover,extra)
            return web.json_response({'installs':installs,'root':extra})
        if p=='/api/config' and request.method=='POST':
            payload=await request.json()
            async with self.config_lock:
                error=await self.configure(payload)
                if error is not None: return error
            return web.json_response(await self.local_status())
        if p=='/api/service' and request.method=='POST':
            action=(await request.json()).get('action')
            if owner_token(request)!=token: return json_error('配对已失效，请重新连接',401)
            if action=='start' and token!='local' and not self.phone_allowed(token,'control'):
                return json_error('电脑端尚未允许手机远程控制 ComfyUI',403)
            if action=='start':
                if self.control_lock.locked() or self.shutting:
                    return json_error('正在执行控制操作，请稍后再启动服务',409)
                self.core.launch()
            elif action in ('stop','free','cancel'):
                error=await self.guarded_control(request,token,action)
                if error is not None: return error
            else: raise ValueError('无效服务操作')
            return await self.status_response(request,token)
        if p in ('/api/flows','/api/flow'):
            refresh=request.query.get('refresh') in ('1','true')
            if p=='/api/flows':
                if refresh: await self.core.info(refresh=True)
                result={'flows':await asyncio.to_thread(self.core.flows),**self.core.metadata_status()}
            else:
                result=await self.core.inspect(request.query.get('name',''),refresh=refresh)
            if owner_token(request)!=token: return json_error('配对已失效，请重新连接',401)
            return web.json_response(result)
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
        if p=='/api/job':
            return web.json_response(engine.visible_job(self.core.job(request.query.get('id',''),token)))
        if p=='/api/jobs':
            return web.json_response({'items':self.core.unfinished(token)})
        if p=='/api/recover' and request.method=='POST':
            pid=str((await request.json()).get('id',''))
            if self.control_lock.locked() or self.shutting: return json_error('正在执行控制操作，请稍后重试',409)
            self.core.recover(pid,token)
            return web.json_response({'id':pid})
        if p=='/api/cancel' and request.method=='POST':
            await self.core.cancel(str((await request.json()).get('id','')),token)
            return web.json_response({'ok':True})
        if p=='/api/history':
            query=request.query
            page=await asyncio.to_thread(self.core.history,token,query.get('cursor',''),int(query.get('limit',32)),
                                         query.get('summary')=='1')
            if owner_token(request)!=token: return json_error('配对已失效，请重新连接',401)
            return web.json_response(page)
        if p=='/api/unpair' and request.method=='POST':
            identifier=next((k for k,v in self.devices.items() if hmac.compare_digest(v,token)),None)
            if identifier:
                self.devices.pop(identifier,None)
                self.device_info.pop(identifier,None)
                self.save_devices()
            return web.json_response({'ok':True})
        if p=='/api/power' and request.method=='POST':
            if not self.core.cfg.get('power'): return json_error('手机远程电源功能尚未在电脑设置中启用',403)
            action=(await request.json()).get('action')
            if action not in ('shutdown','restart','cancel'): raise ValueError('未知的电源操作')
            error=await self.guarded_control(request,token,action)
            if error is not None: return error
            return web.json_response({'ok':True,'shutting':self.shutting,'powerAction':self.power_status()})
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

def startup_problem(reason):
    # A windowed executable has no visible stderr. Ctrl+C copies the text
    # from a Windows message box; keep it free of paths and credentials.
    message=f'{WINDOW_TITLE} 未能启动\n\n{reason}\n\n按 Ctrl+C 可复制此诊断信息。'
    if os.name=='nt':
        try: ctypes.windll.user32.MessageBoxW(None,message,WINDOW_TITLE,0x10)
        except OSError: pass
    raise SystemExit(message)

def activate_existing():
    if os.name!='nt': return False
    user=ctypes.windll.user32
    user.FindWindowW.restype=ctypes.c_void_p
    hwnd=user.FindWindowW(None,WINDOW_TITLE)
    if not hwnd: return False
    hwnd=ctypes.c_void_p(hwnd)
    pid=ctypes.c_ulong()
    user.GetWindowThreadProcessId(hwnd,ctypes.byref(pid))
    try:
        if engine.psutil.Process(pid.value).exe()!=engine.psutil.Process().exe(): return False
    except (OSError,engine.psutil.Error): return False
    if user.IsIconic(hwnd): user.ShowWindow(hwnd,9)
    user.SetForegroundWindow(hwnd)
    return True

if __name__=='__main__':
    if activate_existing(): raise SystemExit(0)
    try: import webview
    except Exception: startup_problem('无法加载窗口组件。请检查 WebView2 运行时，或重新安装绘图台。')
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
        elif hasattr(host.core,'http'):
            host.loop.run_until_complete(host.core.close())
        host.loop.close()
    try: host=create()
    except Exception: startup_problem('无法读取或写入本机应用数据，请检查磁盘空间和应用目录权限。')
    srv=Thread(target=boot,daemon=True);srv.start()
    ready.wait(8)
    if startup_error or host.runner is None:
        if activate_existing(): raise SystemExit(0)
        reason='本机服务未能启动，请检查端口 17965 和应用权限后重试。'
        if startup_error and isinstance(startup_error[0],RuntimeError) and '17965' in str(startup_error[0]):
            reason=str(startup_error[0])
        startup_problem(reason)
    native_api=DesktopApi()
    initial_bg='#101418' if native_api._theme=='dark' else '#f6f7fb'
    window=webview.create_window(WINDOW_TITLE,url='http://127.0.0.1:17965/',width=1460,height=960,min_size=(980,700),background_color=initial_bg,js_api=native_api)
    window.events.before_show += native_api._before_show
    webview.settings['ALLOW_DOWNLOADS']=True
    # Reuse the same profile across new application versions and install paths.
    profile=Path(os.getenv('LOCALAPPDATA', str(HOME.parent)))/'HuiHuaStudio'/'WebView'
    try:
        webview.start(icon=str(ROOT/'studio.ico'),gui='edgechromium',debug=False,
                      private_mode=False,storage_path=str(profile))
    except Exception:
        startup_problem('无法创建桌面窗口。请安装或修复 Microsoft Edge WebView2 运行时后重试。')
    finally:
        # The server thread owns shutdown() after run_forever() returns.
        # Starting another cleanup from events.closed can race loop.stop().
        if host.loop and host.loop.is_running():
            host.loop.call_soon_threadsafe(host.loop.stop)
        srv.join(6)








