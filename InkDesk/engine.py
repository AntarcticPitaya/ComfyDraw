"""Local ComfyUI client. An accepted job is tracked even when the phone locks."""
import asyncio, base64, hashlib, json, os, re, subprocess, time, uuid
from threading import Lock
from pathlib import Path
import aiohttp
import psutil
import workflows

ACTIVE_STATES=('queued','running','cancelling')

def owner_id(token):
    # Sidecars and the history index must not contain reusable phone credentials.
    if token=='local' or token.startswith('device:'): return token
    return 'device:'+hashlib.sha256(token.encode()).hexdigest()

def visible_job(job,summary=False):
    return {k:v for k,v in job.items() if not k.startswith('_') and k not in ('owner','port')
            and (not summary or k!='values')}

def write_json(path,obj):
    tmp=path.with_suffix('.new')
    tmp.write_text(json.dumps(obj,ensure_ascii=False,indent=2,allow_nan=False),encoding='utf8')
    os.replace(tmp,path)

def read_json(path, default):
    try:
        return json.loads(path.read_text(encoding='utf-8-sig'))
    except (OSError,ValueError):
        return default

def basic(ckpt=''):
    def node(cls,**inputs): return {'class_type':cls,'inputs':inputs}
    return {'1':node('CheckpointLoaderSimple',ckpt_name=ckpt),
            '2':node('CLIPTextEncode',clip=['1',1],text=''),
            '3':node('CLIPTextEncode',clip=['1',1],text=''),
            '4':node('EmptyLatentImage',width=832,height=1216,batch_size=1),
            '5':node('KSampler',model=['1',0],positive=['2',0],negative=['3',0],latent_image=['4',0],
                     seed=1,steps=24,cfg=6.0,sampler_name='euler',scheduler='normal',denoise=1.0),
            '6':node('VAEDecode',samples=['5',0],vae=['1',2]),
            '7':node('SaveImage',images=['6',0],filename_prefix='Studio')}

def decode_image(data):
    match=re.fullmatch(r'data:image/(png|jpe?g|webp);base64,([A-Za-z0-9+/=\r\n]+)',data)
    if not match: raise ValueError('请选择 PNG、JPEG 或 WebP 图片')
    raw=base64.b64decode(match[2])
    return raw,image_ext(raw)

def image_ext(raw):
    if raw.startswith(b'\x89PNG\r\n\x1a\n'): return '.png'
    if raw[:3]==b'\xff\xd8\xff': return '.jpg'
    if raw[:4]==b'RIFF' and raw[8:12]==b'WEBP': return '.webp'
    raise ValueError('无法读取图片，请换一张图片')

def port_for(root):
    if not root: return 8188
    for p in psutil.process_iter(['name','cmdline','cwd']):
        try:
            cmd=p.info['cmdline'] or []
            if not (p.info['name'] or '').lower().startswith('python'): continue
            if any(Path(s).name=='main.py' and (Path(p.info['cwd'] or '') / s).resolve().parent==Path(root).resolve() for s in cmd[:6]):
                for i,a in enumerate(cmd):
                    if a=='--port' and cmd[i+1].isdigit(): return int(cmd[i+1])
                    if a.startswith('--port='): return int(a.split('=')[1])
        except (OSError,ValueError,IndexError,psutil.Error): pass
    return 8188

class Engine:
    def __init__(self, home):
        self.home=home
        self.output=home/'output'
        self.imports=home/'workflows'
        self.pending=home/'jobs'
        for p in (self.output,self.imports,self.pending): p.mkdir(parents=True,exist_ok=True)
        self.cfg_file=home/'settings.json'
        self.cfg=dict(root='',python='',port=8188,extra='',lan=False,control=False,power=False)
        if self.cfg_file.exists(): self.cfg.update(read_json(self.cfg_file,{}))
        if not self.cfg['root']:
            installs=workflows.discover()
            if installs:
                self.cfg.update({k:installs[0].get(k,'') for k in ('root','python')})
                self.cfg['port']=port_for(self.cfg['root'])
        self.jobs={}
        self.history_lock=Lock()
        self.history_index=None
        self.metadata={}
        self.metadata_time=0
        self.metadata_stale=False
        self.metadata_epoch=0
        self.lock=asyncio.Lock()
        # Do not interleave a Studio /prompt submission with a queue check and /free.
        self.queue_lock=asyncio.Lock()
        self.proc=None
        self.active=set()
        self.start_error=''
        self.restore_managed()
        self.client_id=uuid.uuid4().hex
        self.flow_map={}
        self.basic_file=home/'basic.json'
        write_json(self.basic_file,basic())

    def invalidate_metadata(self):
        self.metadata_epoch+=1
        self.metadata={}
        self.metadata_stale=False
        self.flow_map={}

    def restore_managed(self):
        record=read_json(self.home/'managed.json',{})
        if not record: return
        try:
            proc=psutil.Process(record['pid'])
            if proc.create_time()==record['time'] and proc.cmdline()==record['cmd'] and record['root']==self.cfg['root'] and record['port']==self.cfg['port']:
                self.proc=proc
        except (psutil.Error,OSError,KeyError): pass

    async def start(self):
        self.http=aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=30),cookie_jar=aiohttp.DummyCookieJar())
        self.restore_jobs()
        self.ws_task=asyncio.create_task(self.watch())

    async def close(self):
        tasks=[self.ws_task,*self.active]
        for t in tasks: t.cancel()
        await asyncio.gather(*tasks,return_exceptions=True)
        await self.http.close()

    @property
    def managed(self):
        return bool(self.proc and self.proc.is_running())

    @property
    def url(self): return 'http://127.0.0.1:'+str(self.cfg['port'])

    async def req(self,path,timeout=15,raw=False,**kw):
        try:
            async with self.http.request('POST' if kw else 'GET',self.url+path,
                                         timeout=aiohttp.ClientTimeout(total=timeout),allow_redirects=False,**kw) as r:
                if r.status not in range(200,300):
                    try:
                        detail=await r.json(content_type=None)
                        parts=[str(e.get('message',''))+' '+str(e.get('details','')) for v in detail.get('node_errors',{}).values() for e in v.get('errors',[])]
                        msg='；'.join(parts) or detail.get('error',{})
                        if isinstance(msg,dict): msg=msg.get('message','')
                    except Exception: msg=''
                    raise ValueError(('ComfyUI '+str(r.status)+' '+str(msg))[:420])
                if raw: return await r.read()
                return await r.json(content_type=None)
        except (aiohttp.ClientError,TimeoutError,UnicodeError,json.JSONDecodeError):
            raise ValueError('无法连接 ComfyUI，请检查服务和端口') from None

    async def status(self):
        try:
            stats=await self.req('/system_stats',2)
            dev=stats['devices'][0] if stats.get('devices') else {}
            q=await self.req('/queue',2)
            remaining=len(q.get('queue_running',[]))+len(q.get('queue_pending',[]))
            return dict(online=True,device=dev.get('name','CPU'),vram=dev.get('vram_total',0),free=dev.get('vram_free',0),
                        queue=remaining,managed=self.managed)
        except (ValueError,AttributeError,IndexError,KeyError,TypeError):
            return dict(online=False,device='',queue=0,managed=self.managed)

    async def free_memory(self):
        """Ask ComfyUI to unload its own models. Do not end GPU processes."""
        if self.queue_lock.locked() or self.active:
            raise ValueError('有绘图任务正在处理，请稍后再释放显存')
        async with self.queue_lock:
            port=self.cfg['port']
            queue=await self.req('/queue',3)
            if not isinstance(queue,dict) or any(queue.get(k)!=[] for k in ('queue_running','queue_pending')):
                raise ValueError('请先确认 ComfyUI 队列为空，再释放显存')
            if port!=self.cfg['port']:
                raise ValueError('已切换 ComfyUI 服务，请刷新状态')
            await self.req('/free',timeout=8,raw=True,json={'unload_models':True,'free_memory':True})

    def launch(self):
        if self.managed: raise ValueError('当前服务已启动')
        if not self.cfg['root']: raise ValueError('请先在连接设置中选择包含 main.py 的 ComfyUI 目录')
        root=Path(self.cfg['root']).resolve()
        python=Path(self.cfg['python']).resolve()
        if not (root/'main.py').is_file(): raise ValueError('找不到 ComfyUI 的 main.py，请重新选择安装目录')
        if not python.is_file() or python.name.lower() not in ('python.exe','pythonw.exe'):
            raise ValueError('未找到可用的 Python 解释器，请在连接设置中选择 python.exe')
        cmd=[str(python),str(root/'main.py'),'--listen','127.0.0.1','--port',str(self.cfg['port'])]
        if 'python_embed' in str(python).lower():
            cmd.insert(1,'-s')
            cmd.append('--windows-standalone-build')
        with (self.home/'comfy.log').open('ab') as log:
            proc=psutil.Popen(cmd,cwd=str(root),stdin=subprocess.DEVNULL,stdout=log,stderr=log,
                              env={**os.environ,'PYTHONUTF8':'1','PYTHONUNBUFFERED':'1','PYINSTALLER_RESET_ENVIRONMENT':'1'},
                              creationflags=subprocess.CREATE_NO_WINDOW)
        self.proc=proc
        self.invalidate_metadata()
        write_json(self.home/'managed.json',dict(pid=proc.pid,time=proc.create_time(),cmd=cmd,root=str(self.cfg['root']),port=self.cfg['port']))

    async def stop(self):
        if not self.managed: raise ValueError('仅能停止由绘图台 Studio 启动的 ComfyUI')
        proc=self.proc
        proc.terminate()
        await asyncio.to_thread(proc.wait,8)
        self.proc=None
        self.invalidate_metadata()
        (self.home/'managed.json').unlink(missing_ok=True)

    async def info(self,require=False,refresh=False):
        async with self.lock:
            if not refresh and self.metadata and time.monotonic()-self.metadata_time<100: return self.metadata
            epoch=self.metadata_epoch
            try:
                data=await self.req('/object_info',35)
                if not isinstance(data,dict) or not data: raise ValueError('无法读取 ComfyUI 节点列表')
                if epoch!=self.metadata_epoch: raise ValueError('服务已切换，请重新刷新工作流')
                self.metadata=data
                self.metadata_stale=False
                self.metadata_time=time.monotonic()
                try:
                    options=self.metadata['CheckpointLoaderSimple']['input']['required']['ckpt_name']
                    names=options[0] if isinstance(options[0],list) else options[1]['options']
                    if names: write_json(self.basic_file,basic(names[0]))
                except (KeyError,IndexError,TypeError): pass
                return self.metadata
            except ValueError:
                if require: raise
                self.metadata_stale=True
                return self.metadata

    def flows(self):
        entries={'基础文生图':self.basic_file}
        for f in sorted(self.imports.glob('*.json')): entries['导入 / '+f.stem]=f
        for k,v in workflows.catalog(self.cfg['root'],self.cfg['extra']).items():
            if k not in entries: entries[k]=v
        self.flow_map=entries
        return list(entries)

    def path(self,name):
        if name not in self.flow_map: self.flows()
        if name not in self.flow_map: raise ValueError('工作流不存在，请重新选择')
        return self.flow_map[name]

    def add(self,filename,data):
        if isinstance(data,(bytes,bytearray)):
            data=workflows.read_bytes(bytes(data),filename)
        if not isinstance(data,dict) or not data: raise ValueError('请选择工作流 JSON 文件')
        name=re.sub(r'[^\w .()（）-]','_',Path(filename).stem).strip(' .')[:86] or 'workflow'
        if re.fullmatch('(?i:con|prn|aux|nul|com[1-9]|lpt[1-9])',name): name='_'+name
        path=self.imports/(name+'.json')
        idx=1
        while path.exists():
            idx+=1
            path=self.imports/(name+' ('+str(idx)+').json')
        write_json(path,data)
        try: workflows.inspect_workflow(path,self.metadata)
        except Exception:
            path.unlink(missing_ok=True)
            raise ValueError('不是可读取的 ComfyUI 工作流') from None
        self.flow_map['导入 / '+path.stem]=path
        return '导入 / '+path.stem

    async def upload(self,data):
        raw,ext=decode_image(data)
        form=aiohttp.FormData()
        form.add_field('image',raw,filename='Studio_'+uuid.uuid4().hex+ext,content_type='image/'+ext[1:])
        out=await self.req('/upload/image',data=form,timeout=50)
        return out['name']

    def metadata_status(self):
        fields={'metadataStale':self.metadata_stale}
        if self.metadata_stale:
            fields['metadataWarning']=('无法刷新节点，使用上次成功获取的模型列表' if self.metadata
                                       else '暂时无法连接 ComfyUI，使用离线节点信息')
        return fields

    async def inspect(self,name,refresh=False):
        info=await self.info(refresh=refresh)
        fields=self.metadata_status()
        result=await asyncio.to_thread(workflows.inspect_workflow,self.path(name),info)
        return {**result,**fields}


    async def submit(self,name,values,owner):
        if not isinstance(values,dict): raise ValueError('参数格式有误')
        info=await self.info(True)
        path=self.path(name)
        if owner!='local':
            # Local workflows only. Never accept graph definitions, file paths or
            # arbitrary plugin arguments over LAN, even on a paired device.
            schema=workflows.inspect_workflow(path,info)
            allowed={f['id']:f for f in schema['fields']}
            for k,v in list(values.items()):
                f=allowed.get(k)
                if not f: raise ValueError('参数已变更，请刷新工作流')
                if v==f['value']: continue
                role=f.get('role','')
                if role in ('positive','negative') and isinstance(v,str) and len(v)<65536: continue
                if role=='image' and isinstance(v,str) and re.fullmatch(r'Studio_[a-f0-9]{32}\.(png|jpg|webp)',v): continue
                if f['type']=='choice' and v in f.get('options',[]): continue
                if f['type'] in ('float','int','bool') and isinstance(v,(int,float,bool)): continue
                raise ValueError('请在电脑端修改字段：'+f['name'])
        graph=await asyncio.to_thread(workflows.compile_workflow,path,info,values)
        async with self.queue_lock:
            result=await self.req('/prompt',timeout=50,json={'prompt':graph,'client_id':self.client_id})
        pid=result.get('prompt_id','')
        if not re.fullmatch(r'[a-zA-Z0-9_-]+',pid): raise ValueError('未能获取任务编号')
        job=self.jobs[pid]=dict(state='queued',id=pid,name=name,values=values,images=[],
                                time=int(time.time()*1000),owner=owner_id(owner),port=self.cfg['port'])
        self.save_pending(job)
        self.track(job)
        return pid

    def save_pending(self,job):
        # /prompt has already accepted the job. A disk error must not cause the
        # client to retry a paid/expensive generation request.
        try:
            write_json(self.pending/(job['id']+'.json'),{k:v for k,v in job.items() if not k.startswith('_')})
        except OSError:
            job['persistenceWarning']='无法保存任务进度，请检查磁盘空间，完成前请勿退出'

    def track(self,job):
        task=asyncio.create_task(self.poll(job))
        self.active.add(task)
        task.add_done_callback(self.active.discard)

    def restore_jobs(self):
        for path in self.pending.glob('*.json'):
            pid=path.stem
            if not re.fullmatch(r'[a-zA-Z0-9_-]+',pid) or pid in self.jobs: continue
            if (self.output/path.name).exists(): continue  # crash after committing final result
            job=read_json(path,{})
            if not isinstance(job,dict) or job.get('id')!=pid or not job.get('owner'): continue
            if job.get('state') not in ACTIVE_STATES and not job.get('recoverable'): continue
            self.jobs[pid]=job
            if job.get('port')!=self.cfg['port']:
                job.update(state='error',recoverable=True,error='请切回原 ComfyUI 端口后恢复跟踪')
                continue
            # A cancellation interrupted by exit is uncertain. Query ComfyUI,
            # never replay /prompt, /queue deletion or /interrupt on startup.
            if job['state']=='cancelling': job.update(state='queued')
            if job.get('recoverable'): self.recover(pid,'local')
            else: self.track(job)

    def recover(self,pid,owner):
        job=self.job(pid,owner)
        if job.get('port')!=self.cfg['port']:
            raise ValueError('请先切回原 ComfyUI 端口 '+str(job.get('port')))
        if job.get('recoverable'):
            job.update(state='queued',recoverable=False)
            job.pop('error',None)
        elif job['state'] in ACTIVE_STATES: return
        else: raise ValueError('任务已结束')
        self.save_pending(job)
        self.track(job)

    def unfinished(self,owner):
        return [visible_job(job,summary=True) for job in self.jobs.values()
                if (owner=='local' or job['owner']==owner_id(owner))
                and (job['state'] in ACTIVE_STATES or job.get('recoverable'))]

    async def watch(self):
        while True:
            try:
                async with self.http.ws_connect(self.url+'/ws?clientId='+self.client_id,heartbeat=30) as ws:
                    async for msg in ws:
                        if msg.type!=aiohttp.WSMsgType.TEXT: continue
                        ev=msg.json()
                        d=ev.get('data',{})
                        job=self.jobs.get(d.get('prompt_id'))
                        if not job or job['state'] not in ('queued','running'): continue
                        if ev['type'] in ('progress','executing','execution_start'):
                            job.update(state='running')
                            if d.get('max'): job['progress']=min(.99,d.get('value',0)/d['max'])
            except (aiohttp.ClientError,TimeoutError,OSError,ValueError,TypeError,AttributeError): pass
            await asyncio.sleep(4)

    async def poll(self,job):
        pid=job['id']
        revision=job.get('_revision',0)
        def current():
            return job['state'] in ('queued','running') and revision==job.get('_revision',0)
        retry=True
        try:
            misses=0
            for i in range(10800):
                if not current(): return
                if job.get('port',self.cfg['port'])!=self.cfg['port']:
                    raise ValueError('服务已切换，请切回原端口后恢复任务')
                try:
                    result=(await self.req('/history/'+pid)).get(pid)
                    if not current(): return
                    if result: break
                    if i%4==0:
                        queue=await self.req('/queue')
                        if not current(): return
                        if any(row[1]==pid for row in queue.get('queue_running',[])): job['state']='running'
                        if not any(row[1]==pid for k in ('queue_running','queue_pending') for row in queue.get(k,[])):
                            misses+=1
                        else: misses=0
                except ValueError:
                    if not current(): return
                    misses+=1
                if misses>10: raise ValueError('服务已断开或任务已从队列移除')
                await asyncio.sleep(1)
            else: raise ValueError('等待绘图结果超时，请查看 ComfyUI 日志')
            retry=False
            status=result.get('status',{})
            if status.get('status_str')=='error':
                detail=next((m[1].get('exception_message') for m in status.get('messages',[]) if m[0]=='execution_error'),None)
                raise ValueError((detail or '工作流执行异常，请检查模型和节点')[:300])
            refs=[im for node in result.get('outputs',{}).values() for im in node.get('images',[])]
            refs=[im for im in refs if im.get('type')=='output'] or refs
            if not refs: raise ValueError('工作流未输出图片，请添加保存或预览图像节点')
            retry=True
            from urllib.parse import urlencode
            images=[]
            for i,item in enumerate(refs):
                if not current(): return
                if i<len(job['images']):
                    saved=job['images'][i]
                    if (re.fullmatch(re.escape(pid)+'_'+str(i)+r'\.(png|jpg|webp)',saved.get('name',''))
                            and (self.output/saved['name']).is_file()):
                        images.append(saved)
                        continue
                raw=await self.req('/view?'+urlencode({k:item[k] for k in ('filename','type','subfolder') if k in item}),raw=True,timeout=60)
                if not current(): return
                filename=pid+'_'+str(i)+image_ext(raw)
                await asyncio.to_thread((self.output/filename).write_bytes,raw)
                if not current(): return
                images.append(dict(url='/output/'+filename,name=filename))
                job['images']=images.copy()
                self.save_pending(job)
            if not current(): return
            completed=dict(visible_job(job),state='done',progress=1,images=images,owner=job['owner'])
            write_json(self.output/(pid+'.json'),completed)
            job.update(completed)
            try: (self.pending/(pid+'.json')).unlink(missing_ok=True)
            except OSError: pass
        except Exception as err:
            if current():
                job.update(state='error',error=str(err)[:400],recoverable=retry)
                self.save_pending(job)

    def history(self,owner,cursor='',limit=32,summary=False):
        """Index legacy sidecars once; read full settings only for the requested page."""
        if not 1<=limit<=100: raise ValueError('每次可读取 1–100 条作品')
        before=None
        if cursor:
            match=re.fullmatch(r'(\d{1,18}):([a-zA-Z0-9_-]+)',cursor)
            if not match: raise ValueError('历史游标无效，请刷新')
            before=(int(match[1]),match[2])
        key=owner_id(owner)
        index_path=self.home/'history-index.json'
        with self.history_lock:
            if self.history_index is None:
                self.history_index=read_json(index_path,{})
                if not isinstance(self.history_index,dict): self.history_index={}
            index={}
            with os.scandir(self.output) as files:
                for entry in files:
                    if not re.fullmatch(r'[a-zA-Z0-9_-]+\.json',entry.name): continue
                    pid=entry.name[:-5]
                    try: stat=entry.stat()
                    except OSError: continue
                    stamp=[stat.st_mtime_ns,stat.st_size]
                    row=self.history_index.get(pid)
                    if not isinstance(row,list) or len(row)!=4 or row[:2]!=stamp or not isinstance(row[2],int):
                        job=read_json(Path(entry.path),{})
                        if not isinstance(job,dict) or not job.get('images') or not isinstance(job.get('time'),int): continue
                        row=[*stamp,job['time'],owner_id(str(job.get('owner','local')))]
                    index[pid]=row
            if index!=self.history_index:
                self.history_index=index
                try: write_json(index_path,index)
                except OSError: pass  # old works are still readable on a read-only volume
        rows=sorted(((row[2],pid) for pid,row in index.items()
                    if (owner=='local' or row[3]==key) and (before is None or (row[2],pid)<before)),reverse=True)
        items=[]
        next_cursor=None
        for stamp,pid in rows:
            job=read_json(self.output/(pid+'.json'),{})
            if not job.get('images') or owner!='local' and job.get('owner') not in (owner,key): continue
            if len(items)==limit: return dict(items=items,nextCursor=next_cursor,hasMore=True)
            items.append({**visible_job(job,summary),'id':pid})
            next_cursor=f'{stamp}:{pid}'
        return dict(items=items,nextCursor=None,hasMore=False)

    def job(self,pid,owner):
        if not re.fullmatch(r'[a-zA-Z0-9_-]+',pid): raise ValueError('无效任务编号')
        job=self.jobs.get(pid) or read_json(self.output/(pid+'.json'),{}) or read_json(self.pending/(pid+'.json'),{})
        if not job or owner!='local' and job.get('owner') not in (owner,owner_id(owner)): raise ValueError('没有找到此任务')
        return job

    async def cancel(self,pid,owner):
        job=self.job(pid,owner)
        if job['state'] in ('queued','running'):
            if job.get('port',self.cfg['port'])!=self.cfg['port']: raise ValueError('服务已切换，请切回原端口')
            previous=job['state']
            job.update(state='cancelling',_revision=job.get('_revision',0)+1)
            self.save_pending(job)
            try:
                async with self.queue_lock:
                    await self.req('/queue',json={'delete':[pid]},raw=True)
                    q=await self.req('/queue')
                    if any(row[1]==pid for row in q.get('queue_running',[])):
                        await self.req('/interrupt',json={'prompt_id':pid},raw=True)
                    elif any(row[1]==pid for row in q.get('queue_pending',[])):
                        raise ValueError('任务仍在等待，请稍后重试取消')
            except Exception:
                job.update(state=previous)
                self.save_pending(job)
                self.track(job)
                raise
            job.update(state='cancelled')
            self.save_pending(job)
