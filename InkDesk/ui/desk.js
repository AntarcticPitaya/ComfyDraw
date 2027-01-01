'use strict';
(() => {
  const themeKeys = new Set(['mint','violet','blue','rose','amber','slate','light','dark']);
  let nativeTheme;
  function applyDeskTheme(name) {
    const key = themeKeys.has(name) ? name : 'mint';
    document.documentElement.dataset.theme = document.body.dataset.theme = key;
    const api = window.pywebview?.api;
    if (api?.set_theme && nativeTheme !== key) {
      nativeTheme = key;
      Promise.resolve(api.set_theme(key)).catch(() => { nativeTheme = undefined; });
    }
  }
  applyDeskTheme(document.documentElement.dataset.theme);
  window.addEventListener('storage', event => {
    if (event.key === 'comfydraw_theme') applyDeskTheme(event.newValue || 'mint');
  });
  window.addEventListener('message', event => {
    if (event.origin !== location.origin || event.data?.type !== 'huihua-theme') return;
    applyDeskTheme(event.data.key);
  });
  window.addEventListener('pywebviewready', () => applyDeskTheme(document.documentElement.dataset.theme));
  const $ = id => document.getElementById(id);
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const lines = {
    nodes:'M4 3h6v6H4z M14 15h6v6h-6z M10 6h5a2 2 0 012 2v7 M7 9v7a2 2 0 002 2h5',
    paint:'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2 M3 16l5-5 5 5 3-3 5 5 M15 8a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 1 1 2.4 0',
    tags:'M3 4v7l9 9q1 1 2 0l6-6q1-1 0-2l-9-9H4q-1 0-1 1 M9 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
    pen:'M4 20l2-7L16 3q1-1 2 0l3 3q1 1 0 2L11 18z M14 5l5 5 M6 13l5 5 M15 20h6',
    chat:'M21 11.5a9 9 0 0 1-9 9 10 10 0 0 1-4.5-1L3 21l1.5-4.5A9 9 0 1 1 21 11.5 M8 10h8 M8 14h5',
    history:'M3 4v5h5 M3.5 9A9 9 0 1 1 4 16 M12 7v5l3 2',
    phone:'M7 2h10q1 0 1 2v16q0 2-2 2H8q-2 0-2-2V4q0-2 1-2 M11 18h2',
    server:'M4 3h16q1 0 1 2v4q0 1-1 1H4q-1 0-1-1V5q0-2 1-2 M4 14h16q1 0 1 1v4q0 2-1 2H4q-1 0-1-2v-4q0-1 1-1 M7 6.5h.3 M7 17.5h.3',
    settings:'M9.7 2h4.6l.6 2.6 2 .9 2.3-1.2 2.2 4-2 1.9v3.6l2 1.9-2.2 4-2.3-1.2-2 .9-.6 2.6H9.7l-.6-2.6-2-.9-2.3 1.2-2.2-4 2-1.9v-3.6l-2-1.9 2.2-4 2.3 1.2 2-.9z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
    minus:'M5 12h14', plus:'M5 12h14 M12 5v14', close:'M6 6l12 12M6 18L18 6',
    expand:'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5',
    collapse:'M9 4v5H4 M20 9h-5V4 M15 20v-5h5 M4 15h5v5',
    fit:'M3 8V4h4 M17 4h4v4 M21 16v4h-4 M7 20H3v-4 M7 8h10v8H7z',
    upload:'M4 14v6h16v-6 M12 16V3 M7 8l5-5 5 5',
    download:'M4 15v5h16v-5 M12 3v13 M7 11l5 5 5-5',
    refresh:'M4 4v5h5 M20 20v-5h-5 M4 9a8.5 8.5 0 0 1 15-2 M20 15a8.5 8.5 0 0 1-15 2',
    search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0 M16 16l5 5',
    down:'M6 9l6 6 6-6',
    lines:'M4 6h16 M4 12h16 M4 18h10',
    sliders:'M3 7h3 M10 7h11 M3 17h11 M18 17h3 M10 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M18 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
    layers:'M2 7l10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5',
    play:'M6 4l13 8L6 20z', stop:'M5 5h14v14H5z'
  };
  const ico = name => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [k,v] of Object.entries({viewBox:'0 0 24 24', fill:'none', stroke:'currentColor', 'stroke-width':1.75, 'stroke-linecap':'round', 'stroke-linejoin':'round', class:'ico', 'aria-hidden':'true'})) s.setAttribute(k,v);
    const path = document.createElementNS(s.namespaceURI, 'path');
    path.setAttribute('d',lines[name]);
    s.append(path);
    return s;
  };
  document.querySelectorAll('[data-icon]').forEach(n => n.prepend(ico(n.dataset.icon)));
  const button = (text, fn, cls='ghost') => {
    const b = el('button',text,cls);
    b.type = 'button';
    b.onclick = fn;
    return b;
  };
  const txt = (id, text) => { $(id).textContent = text ?? ''; };
  const show = (id, visible=true) => { $(id).hidden = !visible; };
  const listen = (id, fn) => { $(id).onclick = fn; };
  const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
  let toastTimer;
  function toast(message, duration=3500) {
    clearTimeout(toastTimer);
    const holder = $('panel').open ? $('panel') : document.body;
    holder.append($('toast'));
    txt('toast',message);
    show('toast',!!message);
    if (message) toastTimer = setTimeout(()=>show('toast',false),duration);
  }
  async function api(endpoint, data) {
    const options = {headers:{'X-Studio':'1'}, cache:'no-store',signal:AbortSignal.timeout(60000)};
    if (data !== undefined) {
      options.method = 'POST';
      if (data instanceof FormData) options.body=data;
      else {
        options.headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(data);
      }
    }
    const r = await fetch('/api/'+endpoint,options);
    const json = await r.json().catch(()=>({error:'服务返回的数据无法读取'}));
    if (!r.ok || json.error && !json.state) throw new Error(json.error || '请求失败 ('+r.status+')');
    return json;
  }
  function error(e) {
    toast(e.name === 'TimeoutError' ? '连接超时，请检查本机服务。' : e.message || String(e),5500);
  }
  async function busy(b, fn) {
    if (b.disabled) return;
    b.disabled = true;
    try { await fn(); } catch(e) { error(e); } finally { b.disabled = false; }
  }

  let status = {}, page = 'studio', sheet = '', frameReady = false, comfyFrameUrl='';
  let flows=[], current='', spec=null, values={}, inputs=new Map(), edited=new Set(), revision=0;
  let job=null, waiting=false, uploads=0, pendingPrompt=null;
  const editions = new Map();
  let draftId=null;
  function draftNote(text='') {
    txt('draftStamp',text);
    show('localDraft',!!text);
  }
  function commitDraft() {
    if (!spec || !draftId) return;
    saveEdits();
    draftNote(StudioDrafts.saveFlow(draftId,spec.fields,editions.get(JSON.stringify(draftId))));
  }
  listen('dropDraft',()=>{
    if (!spec || loadingFlow) return;
    confirmAction('清除当前工作流草稿？','将恢复此工作流默认值，不影响历史作品。','清除',()=>{
      if (loadingFlow || !spec) return;
      const message=StudioDrafts.write(draftId,{});
      if (message) return toast(message);
      editions.delete(JSON.stringify(draftId));
      edited.clear();
      values=Object.fromEntries(spec.fields.map(f=>[f.id,f.value]));
      inputs.clear(); renderParams(); draftNote(); updateRun();
    });
  });
  const nav = [...document.querySelectorAll('nav [data-page]')];
  const historyItem = document.querySelector('nav [data-page=gallery]');
  const toolNames = new Set(['draw','tags','lab','chat','settings','history']);
  let openTrials=false;
  function sendPage() {
    if (frameReady && toolNames.has(page)) {
      const frame = $('toolsFrame');
      frame.contentWindow.deskTools.navigate(page,openTrials);
      openTrials=false;
      // Reveal only after routing to the latest selection, including clicks
      // made while the catalogue and other tool scripts were loading.
      frame.classList.add('ready');
      show('toolsStatus',false);
    }
  }
  function loadTools() {
    const frame=el('iframe');
    frame.id='toolsFrame';
    frame.title='创作工具';
    function pending() {
      frameReady=false;
      frame.classList.remove('ready');
      txt('toolsMessage','正在打开创作工具…');
      show('retryTools',false);
      show('toolsStatus');
    }
    pending();
    frame.onload=()=>{
      if (!frame.isConnected) return;
      const doc=frame.contentDocument;
      if (!doc?.body?.classList.contains('desk-desktop') ||
          doc.documentElement.dataset.toolLoadFailed || !frame.contentWindow.deskTools?.navigate) {
        frameReady=false;
        txt('toolsMessage','创作工具加载失败，请重试。');
        show('retryTools');
        show('toolsStatus');
        return;
      }
      frame.contentWindow.addEventListener('pagehide',pending,{once:true});
      frameReady=true;
      sendPage();
    };
    frame.src='/tools/index.html?desktop=1';
    $('tools').append(frame);
  }
  listen('retryTools',()=>{
    $('toolsFrame')?.remove();
    loadTools();
  });
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let railAnimation, railOffset=0;
  function syncMotion() {
    let enabled=true;
    try { enabled=localStorage.getItem('comfydraw_page_motion')!=='0'; } catch {}
    const skip=motion.matches || !enabled;
    document.documentElement.classList.toggle('still',skip);
    StudioMotion.setEnabled(enabled);
    if (skip) railAnimation?.cancel();
  }
  syncMotion();
  motion.addEventListener('change',syncMotion);
  window.addEventListener('storage',e=>{ if (!e.key || e.key==='comfydraw_page_motion') syncMotion(); });
  function animatePage(id, direction, from, to) {
    StudioMotion.enter($(id), direction, true);
    if (!StudioMotion.enabled()) return;
    if (from && from!==to) {
      // Slide the selection marker along the rail without moving the click targets.
      // Continue from the visible marker if navigation was interrupted.
      const elapsed=railAnimation?.effect.getComputedTiming().progress;
      const dy=from.offsetTop-to.offsetTop+(elapsed == null ? 0 : railOffset*(1-elapsed));
      railOffset=dy;
      railAnimation?.cancel();
      railAnimation=to.querySelector('.rail-mark').animate([
        {transform:'translateY('+dy+'px)'},
        {transform:'translateY(0)'}
      ],{duration:245,easing:'cubic-bezier(.22,.74,.24,1)'});
    }
  }
  nav.forEach(n=>n.append(el('span',null,'rail-mark')));
  nav[0].setAttribute('aria-current','page');
  function syncComfyFrame(switchPort=false) {
    const port=Number(status.port);
    const available=!!status.online && Number.isInteger(port) && port>=1024 && port<=65535;
    const firstVisit=!comfyFrameUrl;
    show('nativeOffline',firstVisit && !available);
    show('comfyFrame',!firstVisit || available);
    show('openComfy',available);
    show('nativeReconnect',false);
    // A loaded ComfyUI frame owns unsaved edits, even when the server is restarting.
    if (!available) {
      const configured=!!(status.root && status.python);
      txt('nativeState',status.managed?'服务启动中…':configured?'等待连接':'未连接');
      txt('nativeHint',firstVisit?'在节点画布上编辑完整工作流。':'画布已保留。可从右上角检查本机连接，恢复后继续编辑。');
      if (!firstVisit) return;
      txt('nativeOfflineTitle',status.managed?'正在等待 ComfyUI 就绪':'还没有连接本机 ComfyUI');
      txt('nativeOfflineMessage',status.managed?'启动过程中可能需要一些时间。连接后会自动打开节点画布。':configured?'启动本机服务后，节点画布会在这里自动打开。':'请在连接设置里扫描或填写安装位置，或连接已经启动的 ComfyUI。');
      show('nativeStart',configured && !status.managed);
      return;
    }
    const url='http://127.0.0.1:'+port+'/';
    $('openComfy').href=url;
    if (firstVisit || switchPort && comfyFrameUrl!==url) {
      comfyFrameUrl=url;
      $('comfyFrame').src=url;
    }
    const changed=comfyFrameUrl!==url;
    show('nativeReconnect',changed);
    txt('nativeState',(changed?'新端口 ':'已连接 · ')+port);
    txt('nativeHint',changed?'当前画布仍使用原端口，切换前请保存工作流。':'这里显示 ComfyUI 的工作流，与绘图台分别编辑。若画布空白，可单独打开。');
  }
  function openTools(name, fromChild=false) {
    const item = nav.find(n=>n.dataset.page===name);
    const native=name==='comfy';
    if (!item && !toolNames.has(name) && !native) return;
    if (frameReady && toolNames.has(page) && name!==page) $('toolsFrame').contentWindow.deskTools.closeLayers();
    if (name!=='lab') openTrials=false;
    $('panel').close();
    closeList();
    const before=page;
    page=name;
    const studio=page==='studio';
    const previous=document.querySelector('nav .active');
    const library=page==='gallery' || page==='history';
    const selected=native?nav[0]:library?historyItem:item;
    if (previous!==selected) {
      previous?.classList.remove('active');
      previous?.removeAttribute('aria-current');
      selected.classList.add('active');
      selected.setAttribute('aria-current','page');
    }
    txt('title',native?'ComfyUI 原生工作流':library?'生成历史':item.textContent);
    show('libraryTabs',library);
    show('gallery',page==='gallery');
    $('libraryTabs').querySelectorAll('[data-page]').forEach(b=>b.setAttribute('aria-pressed', String(b.dataset.page===name)));
    show('studio',studio);
    show('comfyMode',native);
    show('tools',toolNames.has(page));
    if (before!==page) {
      const order=['studio','comfy','draw','tags','lab','chat','gallery','history','settings'];
      animatePage(studio?'studio':native?'comfyMode':page==='gallery'?'gallery':'tools',order.indexOf(page)>order.indexOf(before)?1:-1,previous,selected);
    }
    if (page==='gallery') {
      if (before===page) $('gallery').scrollTop=0;
      renderGallery();
      loadHistory().catch(error);
      return;
    }
    if (studio) {
      if (before!=='comfy' && $('studio').classList.contains('full')) toggleExpand();
      return;
    }
    if (native) {
      syncComfyFrame();
      refreshStatus().catch(error);
      return;
    }
    if (!$('toolsFrame')) loadTools();
    else if (!fromChild) sendPage();
  }
  window.openTools=openTools;
  window.deskNavigation={
    // Give the artist lab the same input events as normal editing. On a
    // workflow reload, the old fields are detached and a stale preview fails.
    artistTarget() {
      if (!spec || loadingFlow) return null;
      const field=role=>inputs.get(spec.fields.find(f=>f.role===role)?.id);
      return {label:'本机工作流 · '+current, pos:field('positive'), neg:field('negative'),
        reveal:()=>openTools('studio')};
    },
    changed(name) {
      if (!frameReady || !toolNames.has(page) || !toolNames.has(name) || page===name) return;
      openTools(name,true);
    },
    panel(name) { if (name==='connection' || name==='mobile') openSheet(name); }
  };
  listen('trials',()=>{openTrials=true;openTools('lab');});
  window.usePrompt=(pos,neg,parts=[{name:'正向提示词',text:pos}])=>{
    openTools('studio');
    pendingPrompt={pos,neg,parts};
    if (spec) receivePrompt();
    else toast('选择工作流后预览要填入的内容。');
  };
  function receivePrompt() {
    const dialog=$('transfer'), source=pendingPrompt;
    const positive=spec.fields.filter(f=>f.role==='positive' && inputs.has(f.id));
    const negative=spec.fields.find(f=>f.role==='negative' && inputs.has(f.id));
    if (!positive.length) return toast('未找到正向框，请切换工作流后预览。');
    if (dialog.open) dialog.close();
    const {pos,neg,parts}=source, dest=spec;
    const mode=$('transferSelect');
    mode.value='merge';
    show('transferMode',parts.length>1 && positive.length>=parts.length);
    txt('transferFlow',current);
    const line=(title,value)=>{
      const row=el('div',null,'prompt-map');
      row.append(el('small',title),el('p',value));
      return row;
    };
    $('transferSource').replaceChildren(...(parts.length>1 ? parts.map(p=>line(p.name,p.text || '空 · 不写入')) : []));
    let writes;
    function preview() {
      writes=mode.value==='split' ? parts.map((p,i)=>[positive[i],p.text,p.name]).filter(([,v])=>v.trim()) :
        [[positive[0],pos,'完整正向']];
      if (negative && neg?.trim()) writes.push([negative,neg,'全局负向']);
      $('transferPreview').replaceChildren(...writes.map(([field,value,title])=>{
        const old=inputs.get(field.id).value;
        return line(title+' → #'+field.node+' '+field.title,old && old!==value ? '原：'+old+'\n改为：'+value : value);
      }));
      txt('transferNote',!neg?.trim()?'未填写负向，将保留工作流原值。':!negative?'未找到负向节点，以下内容不会带入：'+neg:'其余节点保持原值。');
    }
    mode.onchange=preview;
    preview();
    dialog.oncancel=()=>{pendingPrompt=null;};
    $('transferBack').onclick=()=>{pendingPrompt=null;dialog.close();};
    $('transferApply').onclick=()=>{
      if (dest!==spec || loadingFlow) return toast('工作流正在更新，请稍后确认。');
      for (const [field,value] of writes) {
        const input=inputs.get(field.id);
        input.value=value;
        input.dispatchEvent(new Event('input'));
        input.closest('details').open=true;
      }
      pendingPrompt=null;
      dialog.close();
      $('editor').scrollTop=0;
      toast('已填入 '+writes.length+' 个提示词框');
    };
    dialog.showModal();
  }
  document.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>openTools(b.dataset.page));
  listen('nativeMode',()=>openTools('comfy'));
  listen('backStudio',()=>openTools('studio'));
  listen('nativeSettings',()=>openSheet('connection'));
  listen('nativeStart',()=>busy($('nativeStart'),async()=>{
    if (!status.managed && !status.online && status.root && status.python) await toggleService();
  }));
  listen('nativeReconnect',()=>{
    $('switchPort').returnValue='';
    $('switchPort').showModal();
  });
  $('switchPort').addEventListener('close',()=>{
    if ($('switchPort').returnValue==='switch') syncComfyFrame(true);
  });
  document.querySelectorAll('[data-panel]').forEach(b=>b.onclick=()=>openSheet(b.dataset.panel));
  listen('close',()=>$('panel').close());
  $('panel').onclose=()=>{
    sheet='';
    document.body.append($('shutdown'));
    if ($('panel').contains($('toast'))) {
      document.body.append($('toast'));
      show('toast',false);
    }
  };
  $('panel').onclick=e=>{
    if (e.target!==$('panel')) return;
    const r=$('panel').getBoundingClientRect();
    if (e.clientX<r.left || e.clientY<r.top || e.clientX>r.right || e.clientY>r.bottom) $('panel').close();
  };
  function confirmAction(title,body,action,fn) {
    const d=$('ask');
    txt('askTitle',title);txt('askText',body);txt('askYes',action);
    d.returnValue='';
    d.onclose=()=>{if (d.returnValue==='yes') fn();};
    d.showModal();
  }
  let deviceListKey='',powerClock;
  const permissionNames={control:'服务',power:'电源'};
  const permissionActions={control:'启停 ComfyUI、卸载模型',power:'关机、重启和取消电源计划'};
  const deviceName=d=>d.name+' · '+d.id.slice(-4);
  function changePermission(d,key,globalOn) {
    if (configBusy) return;
    const name=permissionNames[key], grant=!d[key], who=deviceName(d);
    const save=()=>{
      const now=status.devices?.find(item=>item.id===d.id);
      if (!now || now.name!==d.name || now.power!==d.power || now.control!==d.control || status[key]!==globalOn)
        return toast('设备或授权状态已变化，请重新确认。');
      configure('device-permissions',{id:d.id,power:d.power,control:d.control,[key]:grant});
    };
    if (!grant) return save();
    const when=globalOn?'授权后即可远程':'当前总开关已关闭，重新开启后即可远程';
    confirmAction('允许这台手机控制'+name+'？',who+'。'+when+permissionActions[key]+'。仅更改此设备的'+name+'权限。','允许',save);
  }
  function devices(s) {
    const list=s.devices||[];
    txt('paired',s.paired ? (list.length || '已有')+' 台手机已配对' : '暂无配对设备');
    show('deviceHelp',list.length>0);
    const key=JSON.stringify([s.control,s.power,list.map(d=>[d.id,d.name,d.online,d.online?0:d.lastSeen,d.power,d.control])]);
    if (key===deviceListKey) return;
    deviceListKey=key;
    $('devices').replaceChildren(...list.map(d=>{
      const row=el('div',null,'row'),label=el('div',deviceName(d));
      label.append(el('small',d.online?'当前在线':d.lastSeen?'上次在线 '+date(d.lastSeen):'暂未连接'));
      row.append(label,button('解除',()=>confirmAction('解除这台手机？',deviceName(d)+' 将需要重新配对。其余设备保持连接。','解除',()=>configure('revoke-device',{id:d.id})),'ghost danger'));
      const known=typeof d.control==='boolean' && typeof d.power==='boolean';
      const group=el('div',null,'phone-rights');
      for (const [key,name] of Object.entries(permissionNames)) {
        const available=known && typeof s[key]==='boolean';
        const state=!available?'未知':!d[key]?'未授权':s[key]?'已授权':'已授权 · 暂停';
        const toggle=button(null,()=>changePermission(d,key,s[key]),'phone-permission');
        toggle.dataset.permission=key;
        toggle.disabled=!available;
        toggle.setAttribute('aria-pressed',String(d[key]===true));
        toggle.setAttribute('aria-label',deviceName(d)+' · '+name+'权限 · '+state);
        toggle.title=!available?'设备权限暂不可用':(d[key]?'点击撤销：':'点击授权：')+permissionActions[key]+(s[key]?'':'（总开关已关闭）');
        toggle.classList.toggle('effective',!!(available && s[key] && d[key]));
        toggle.append(el('span',name),el('span',state));
        group.append(toggle);
      }
      row.append(group);
      return row;
    }));
  }
  function powerPlan(s) {
    clearInterval(powerClock);
    const plan=s.powerAction;
    if (!plan) { txt('powerPlan','电脑已计划关机或重启');return; }
    const end=Date.now()+plan.remaining*1000;
    const tick=()=>{
      const secs=Math.ceil((end-Date.now())/1000);
      txt('powerPlan',(plan.unverified?'待系统核实 · ':'')+(plan.action==='restart'?'重启':'关机')+
        (secs>0?' · 约 '+secs+' 秒':' · 时间已到，请检查系统提示'));
    };
    tick();powerClock=setInterval(tick,1000);
  }
  function openSheet(name) {
    closeList();
    sheet=name;
    const views={connection:['本机连接','connection'], mobile:['连接手机','mobileSheet']};
    txt('panelTitle',views[name][0]);
    $('panel').className=name;
    Object.entries(views).forEach(([key,v])=>show(v[1],key===name));
    if (name==='connection') {
      fillConfig();
      $('installs').replaceChildren();
    }
    refreshStatus().catch(error);
    $('panel').showModal();
    if (status.shutting) $('panel').append($('shutdown'));
    $(views[name][1]).scrollTop=0;
  }
  function fillConfig() {
    for (const key of ['root','python','port','extra']) $('config').elements[key].value=status[key] ?? '';
  }
  let statusSerial=0, configBusy=false;
  async function refreshStatus() {
    const n=++statusSerial;
    const data=await api('status');
    if (statusSerial===n && !configBusy) updateStatus(data);
  }
  function updateStatus(s) {
    const old=status;
    status=s;
    const info=s.online?'ComfyUI 已连接':'ComfyUI 未连接';
    $('status').classList.toggle('online',s.online);
    $('status').querySelector('span').textContent=info+(s.online && s.queue ? ' · 队列 '+s.queue : '');
    $('status').title=[info,s.device].filter(Boolean).join(' · ');
    $('mobile').classList.toggle('online',s.lan);
    txt('localState',info);
    const gib=bytes=>(bytes/2**30).toFixed(1);
    const memory=s.vram && Number.isFinite(s.free)?' · 显存可用 '+gib(s.free)+' / '+gib(s.vram)+' GB':'';
    txt('gpu',s.online && s.device ? s.device+memory : '端口 '+s.port);
    txt('owner',s.online && !s.managed ? '当前由外部运行，请在原启动窗口中停止。' : '');
    const service=$('service');
    service.disabled=!!s.online && !s.managed || configBusy;
    service.classList.toggle('danger',!!s.managed);
    service.textContent=s.managed || s.online ? '停止服务' : '启动服务';
    txt('output',s.output && s.output!=='/output' ? '作品目录：'+s.output : '工作流图片会自动存入本机历史。');
    if (sheet==='connection' && old.port==null) fillConfig();
    for (const key of ['lan','control','power']) $(key).checked=!!s[key];
    const lanOpen=!!s.lan;
    const addresses=Array.isArray(s.addresses) ? s.addresses.filter(Boolean) : [];
    show('pairing',lanOpen);
    txt('lanHint',lanOpen
      ? addresses.length ? '局域网已开启。手机与电脑连接同一 Wi-Fi 或热点后，可以扫描下面的地址。'
        : '局域网已开启，但暂未发现可用网卡地址。请连接 Wi-Fi 或热点，并检查 Windows 防火墙。'
      : '局域网连接已关闭。开启后可支持电脑热点、手机热点和同一 Wi-Fi 连接。');
    txt('addresses',addresses.length ? addresses.join('\n') : '暂未发现可用地址');
    txt('fingerprint',String(s.fingerprint||'').replace(/^(.{4})(.{4})(.{4})(.{4})$/,'$1 $2 $3 $4'));
    txt('code',s.expires>0 ? s.code : '');
    txt('expires',s.expires>0 ? '请在 '+Math.ceil(s.expires)+' 秒内输入，核对手机上的指纹。' : '生成新配对码以连接手机。');
    devices(s);powerPlan(s);
    show('revoke',!!s.paired);
    show('shutdown',!!s.shutting);
    if (s.shutting) ($('panel').open?$('panel'):document.body).append($('shutdown'));
    if (page==='comfy') syncComfyFrame();
    if (old.online===false && s.online && current && !configBusy) selectFlow(current).catch(error);
    updateRun();
  }
  async function configure(path, data, reload=false) {
    if (configBusy) return;
    ++statusSerial;
    configBusy=true;
    const keys=['lan','power','control','service','pair','revoke','abort'];
    keys.forEach(id=>$(id).disabled=true);
    $('devices').inert=true;
    let ok=false;
    try {
      status=await api(path,data);
      ok=true;
    } catch (e) { error(e); }
    finally {
      configBusy=false;
      ++statusSerial;
      keys.forEach(id=>$(id).disabled=false);
      $('devices').inert=false;
      updateStatus(status);
    }
    if (ok && reload) await loadFlows().catch(error);
    return ok;
  }
  $('lan').onchange=()=>configure('config',{lan:$('lan').checked});
  for (const [key,name] of Object.entries(permissionNames)) {
    $(key).onchange=()=>{
      const enable=$(key).checked;
      $(key).checked=status[key]===true;
      if (!enable) return configure('config',{[key]:false});
      const recipients=()=> (status.devices || []).filter(d=>d[key]!==false).map(deviceName).join('、');
      const before=recipients();
      const who=before?'以下手机将获得权限：'+before+'。':'当前没有已授权的手机。';
      confirmAction('开启'+name+'总开关？',who+'已授权的手机可远程'+permissionActions[key]+'。','开启',()=>{
        if (before!==recipients()) return toast('设备授权已变化，请重新确认。');
        configure('config',{[key]:true});
      });
    };
  }
  listen('pair',()=>configure('pair',{}));
  listen('revoke',()=>{
    const ids=JSON.stringify(status.devices?.map(d=>d.id));
    confirmAction('解除全部配对？','已配对的 '+(status.devices?.length||'所有')+' 台手机都需要重新配对。','全部解除',()=>{
      if (ids!==JSON.stringify(status.devices?.map(d=>d.id))) return toast('设备列表已变化，请重新确认。');
      configure('revoke',{});
    });
  });
  listen('abort',async()=>{ if (await configure('service',{action:'cancel'})) toast('已取消电源操作'); });
  async function toggleService() {
    const stopping=!!status.managed;
    if (stopping && (status.queue || job)) { toast('请先等待生成队列完成。'); return; }
    const ok=await configure('service',{action:stopping?'stop':'start'},true);
    if (ok) toast(stopping ? '已请求停止服务' : status.online ? 'ComfyUI 已连接' : '正在启动 ComfyUI，连接就绪后可生成。');
  }
  listen('service',toggleService);
  listen('scan',()=>busy($('scan'),async()=>{
    const root=$('config').elements.root.value.trim();
    $('installs').replaceChildren(el('small','正在扫描…'));
    let installs;
    try { ({installs}=await api('scan',{root})); } finally { $('installs').replaceChildren(); }
    const normalized=s=>s.replace(/[\\/]+$/,'').toLowerCase();
    const matched=root && installs.some(i=>normalized(i.root)===normalized(root) || normalized(i.root)===normalized(root)+'\\comfyui');
    if (root) $('installs').append(el('small','已扫描：'+root+(matched?'':' · 未识别，请检查是否包含 main.py。')));
    if (!installs.length) {
      $('installs').append(el('small','没有找到安装，请在下方填写路径。'));
      return;
    }
    const choose=i=>{
      $('config').elements.root.value=i.root;
      $('config').elements.python.value=i.python || '';
      $('installs').replaceChildren();
      toast('已填入路径，请保存连接。');
    };
    if (installs.length===1 && (!root || matched)) choose(installs[0]);
    else {
      $('installs').append(el('small','请选择安装目录'));
      installs.forEach(i=>$('installs').append(button(i.root,()=>choose(i))));
    }
  }));
  $('config').onsubmit=e=>{
    e.preventDefault();
    busy(e.submitter || $('config').querySelector('button.primary'),async()=>{
      const data=Object.fromEntries(new FormData($('config')));
      data.port=Number(data.port);
      if (await configure('config',data,true)) {
        fillConfig();
        toast('连接设置已保存');
      }
    });
  };

  function closeList() {
    show('flows',false);
    $('choose').setAttribute('aria-expanded','false');
  }
  function searchTerms(query) {
    const normalize=s=>String(s).normalize('NFKC').toLocaleLowerCase().replaceAll('\\','/');
    const words=normalize(query).trim().split(/\s+/);
    return s=>{ const candidate=normalize(s); return words.every(w=>candidate.includes(w)); };
  }
  function filter() {
    const list=flows.filter(searchTerms($('query').value));
    $('options').replaceChildren(...list.map(name=>{
      const b=button(name,()=>selectFlow(name).catch(error));
      b.setAttribute('role','option');
      b.setAttribute('aria-selected',name===current?'true':'false');
      return b;
    }));
    if (!list.length) $('options').append(el('small',flows.length?'没有找到匹配的工作流':'请导入文件或设置工作流目录'));
    $('options').scrollTop=0;
  }
  listen('choose',()=>{
    if (!$('flows').hidden) return closeList();
    $('query').value='';
    $('choose').setAttribute('aria-expanded','true');
    show('flows');
    filter();
    $('query').focus();
  });
  $('query').oninput=filter;
  $('query').onkeydown=e=>{
    if (e.isComposing) return;
    if (e.key==='Enter') $('options').querySelector('button')?.click();
    if (e.key==='ArrowDown') { e.preventDefault(); $('options').querySelector('button')?.focus(); }
  };
  $('options').onkeydown=e=>{
    if (!['ArrowDown','ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    const next=e.key==='ArrowDown'?e.target.nextElementSibling:e.target.previousElementSibling;
    (next || $('query')).focus();
  };
  document.addEventListener('pointerdown',e=>{ if (!e.target.closest('.selector')) closeList(); });
  let catalogRevision=0;
  async function loadFlows(prefer,force=false) {
    const request=++catalogRevision, response=await api(force?'flows?refresh=1':'flows');
    if (request!==catalogRevision) return;
    flows=response.flows;
    let last;
    try { last=localStorage.getItem('lastStudioFlow'); } catch {}
    const target=[prefer,current,last,flows[0]].find(s=>flows.includes(s));
    await selectFlow(target || '');
    if (force && response.metadataWarning) toast(response.metadataWarning);
  }
  listen('refresh',()=>busy($('refresh'),()=>loadFlows(null,true)));
  listen('import',()=>$('json').click());
  listen('browse',()=>{ closeList(); $('import').click(); });
  async function importFile(file) {
    if (!file) return;
    if (!/\.(json|png)$/i.test(file.name)) throw new Error('请选择 JSON 或带工作流信息的 PNG 文件。');
    if (file.size>32*1024*1024) throw new Error('文件超过 32 MB，请将工作流放入本机目录后重新扫描。');
    const form=new FormData();
    form.append('filename',file.name);
    form.append('file',file,file.name);
    const result=await api('import',form);
    await loadFlows(result.name);
    if (spec) toast('已导入 '+result.name);
  }
  $('json').onchange=()=>{
    const file=$('json').files[0];
    $('json').value='';
    busy($('import'),()=>importFile(file));
  };
  document.addEventListener('dragover',e=>{
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    if (page==='studio' && !$('panel').open) show('dropzone');
  });
  document.addEventListener('dragleave',e=>{ if (!e.relatedTarget) show('dropzone',false); });
  document.addEventListener('drop',e=>{
    if (!e.dataTransfer.files.length) return;
    e.preventDefault(); show('dropzone',false);
    if (page!=='studio' || $('panel').open) return;
    const files=[...e.dataTransfer.files];
    if (files.length!==1) return toast('请一次拖入一个工作流。');
    busy($('import'),()=>importFile(files[0]));
  });
  let loadingFlow=false;
  const numeric=f=>f.type==='int' || f.type==='float';
  const absentOption=(f,v)=>f.role!=='image' && f.type==='choice' && !(f.options||[]).some(o=>String(o)===String(v));
  function validDraft(f,v) {
    if (v==null || absentOption(f,v)) return false;
    if (f.type==='bool') return typeof v==='boolean';
    if (numeric(f)) return Number.isFinite(v) && (f.type!=='int' || Number.isInteger(v))
      && !(v<f.min || v>f.max);
    return f.type==='choice' || typeof v==='string';
  }
  function saveEdits() {
    if (spec && draftId) editions.set(JSON.stringify(draftId),Object.fromEntries([...edited].map(key=>[key,values[key]])));
  }
  async function selectFlow(name,restore) {
    const request=++revision;
    const updating=name===current && !!spec && !restore;
    closeList();
    saveEdits();
    current=name;
    if (!updating) draftNote();
    loadingFlow=!!name;
    txt('current',name || '选择工作流');
    txt('notice','');
    $('choose').title=name;
    if (!updating) {
      values={}; edited=new Set(); inputs=new Map(); spec=null;
      $('params').replaceChildren(el('small',name?'读取节点与可调参数…':'请选择或导入一个工作流。','empty-params'));
    }
    updateRun();
    if (!name) return;
    try {
      const data=await api('flow?name='+encodeURIComponent(name));
      if (request!==revision) return;
      // Read edits again: the metadata request may take seconds while a user types.
      const formerlyOpen=new Map();
      const focus=document.activeElement;
      const active=updating && $('params').contains(focus)?focus.id:null;
      const start=active?focus.selectionStart:null, end=active?focus.selectionEnd:null;
      const scroll=updating?$('editor').scrollTop:0;
      if (updating) {
        saveEdits();
        $('params').querySelectorAll('details').forEach(d=>formerlyOpen.set(d.dataset.group,d.open));
      }
      values={}; edited=new Set(); inputs=new Map();
      spec=data;
      draftId=['desktop',status.port||8188,status.root||'',name];
      const record=StudioDrafts.flow(draftId,spec.fields);
      const draft=restore || editions.get(JSON.stringify(draftId)) || record.values;
      const skipped=restore?[]:record.skipped;
      draftNote(record.stamp);
      for (const f of spec.fields) {
        values[f.id]=f.value;
        if (Object.hasOwn(draft,f.id) && draft[f.id]!=null) {
          if (!validDraft(f,draft[f.id])) { skipped.push(fieldName(f)); continue; }
          values[f.id]=draft[f.id];
          edited.add(f.id);
        }
      }
      renderParams();
      $('params').querySelectorAll('details').forEach(d=>{
        if (formerlyOpen.has(d.dataset.group)) d.open=formerlyOpen.get(d.dataset.group);
      });
      if (active && $(active)) {
        $(active).focus({preventScroll:true});
        if (start!=null && $(active).selectionStart!=null) $(active).setSelectionRange(start,end);
      }
      $('editor').scrollTop=scroll;
      if (skipped.length) toast('以下参数与本机不兼容，已恢复工作流原值：'+[...new Set(skipped)].join('、'));
      try { localStorage.setItem('lastStudioFlow',name); } catch {}
      if (restore) commitDraft();
      if (data.metadataWarning) toast(data.metadataWarning);
      if (pendingPrompt) receivePrompt();
    } catch(e) {
      if (request!==revision) return;
      txt('notice',e.message);
      const retry=button('重新读取',()=>selectFlow(name,restore),'soft');
      if (updating && spec) $('notice').append(retry);
      else { spec=null; $('params').replaceChildren(retry); }
    } finally {
      if (request===revision) { loadingFlow=false; updateRun(); }
    }
  }
  const labels={positive:'正向提示词',negative:'负向提示词',seed:'种子',steps:'采样步数',batch_size:'批量',cfg:'CFG 引导',width:'宽度',height:'高度',sampler_name:'采样器',scheduler:'调度器',denoise:'降噪强度',lora_name:'LoRA 文件',strength_model:'模型权重',strength_clip:'CLIP 权重',image:'输入图片',ckpt_name:'基础模型',unet_name:'扩散模型',model_name:'模型',clip_name:'CLIP 模型',vae_name:'VAE',scale_by:'放大倍数',upscale_method:'缩放方式',guidance:'引导强度',weight_dtype:'权重精度',strength:'强度',stop_at_clip_layer:'CLIP 停止层',start_at_step:'起始步数',end_at_step:'结束步数',add_noise:'加入噪声',return_with_leftover_noise:'保留剩余噪声'};
  const fieldName=f=>{
    if (f.role==='lora' && f.name.includes('.')) {
      const key=f.name.split('.').pop();
      return {on:'启用 LoRA',lora:'LoRA 文件',strength:'模型权重',strengthTwo:'CLIP 权重',strength_clip:'CLIP 权重'}[key] || f.name;
    }
    return labels[f.name] || labels[f.role] || f.name;
  };
  const groups=[
    ['lines','提示词',['positive','negative']],
    ['paint','参考图片',['image']],
    ['sliders','生成参数',['width','height','steps','cfg','sampler_name','scheduler','denoise','batch_size','seed']],
    ['layers','模型与 LoRA',['model','lora']],
    ['settings','更多节点',[]]
  ];
  function fieldFocus(f) {
    const input=inputs.get(f.id);
    input.closest('details').open=true;
    input.scrollIntoView({block:'center'});
    input.focus({preventScroll:true});
  }
  let invalid=[];
  function renderNotices() {
    const box=$('notice');
    box.replaceChildren();
    const staleWarnings=new Set(spec.fields.filter(f=>f.type==='choice').map(f=>'#'+f.node+' '+f.name+' 的选项在当前环境不可用，请重新选择'));
    const warnings=spec.warnings.filter(s=>!staleWarnings.has(s));
    if (spec.missing.length) {
      box.append(el('b','缺少 '+spec.missing.length+' 类节点，暂时不能生成'),
        el('p',spec.missing.join('、')),el('p','请在 ComfyUI 安装对应节点，重启服务后刷新。'));
    }
    invalid=spec.fields.filter(f=>absentOption(f,values[f.id]));
    for (const f of spec.fields) {
      const input=inputs.get(f.id);
      if (input) input.setAttribute('aria-invalid',String(invalid.includes(f)));
    }
    if (invalid.length) {
      box.append(el('b','有 '+invalid.length+' 项不在本机可选列表中'));
      invalid.forEach(f=>{
        const text='#'+f.node+' '+fieldName(f)+'：'+(values[f.id]||'未选择')+
          (f.options?.length?' · 重新选择':' · 请检查安装目录并刷新');
        box.append(button(text,()=>fieldFocus(f)));
      });
    }
    if (warnings.length) {
      const summary=el('details');
      summary.open=warnings.length<=2;
      summary.append(el('summary','工作流提示 · '+warnings.length),...warnings.map(w=>el('p',w)));
      box.append(summary);
    }
    if (invalid.length || spec.missing.length) box.append(button('刷新工作流',()=>$('refresh').click()));
  }
  function renderParams() {
    const box=$('params');
    box.replaceChildren();
    const byGroup=groups.map(()=>[]);
    for (const f of spec.fields) {
      const i=groups.findIndex(g=>g[2].includes(f.role));
      byGroup[i<0?groups.length-1:i].push(f);
    }
    byGroup.forEach((fields,i)=>{
      if (!fields.length) return;
      const [icon,title,order]=groups[i];
      const details=el('details'),summary=el('summary'),grid=el('div',null,'fields');
      details.dataset.group=title;
      details.open=i<4;
      summary.append(ico(icon),el('span',title),el('small',fields.length),ico('down'));
      details.append(summary,grid);
      if (i===2 || i===0) fields.sort((a,b)=>order.indexOf(a.role)-order.indexOf(b.role));
      let last;
      for (const f of fields) {
        const slot=f.role==='lora' && f.name.includes('.')?f.name.split('.')[0]:'';
        const group=f.node+':'+slot;
        if ((i===4 || (i===3 && f.role==='lora')) && last!==group) {
          grid.append(el('h3','#'+f.node+' · '+f.title+(slot?' · '+slot:'')));
          last=group;
        }
        const duplicate=fields.some(g=>g!==f && fieldName(f)===fieldName(g));
        grid.append(renderInput(f,duplicate && i<3));
      }
      box.append(details);
    });
    if (!box.childElementCount) box.append(el('small','此工作流没有可直接调整的参数。','empty-params'));
    renderNotices();
    $('editor').scrollTop=0;
  }
  function renderInput(f,disambiguate) {
    const num=f.type==='int' || f.type==='float', bool=f.type==='bool', choices=Array.isArray(f.options) && f.options.length>0;
    const isPrompt=f.role==='positive'||f.role==='negative';
    const wide=(!num && !bool && !['sampler_name','scheduler'].includes(f.role)) || f.role==='seed';
    const section=el('div',null,wide?'wide':'');
    const line=el('div',null,'line');
    const label=el('label',fieldName(f));
    label.title='#'+f.node+' · '+f.title+' / '+f.name;
    line.append(label);
    if (disambiguate) {
      const hint=el('small','#'+f.node+(wide?' · '+f.title:''),'truncate');
      hint.title=label.title;
      line.append(hint);
    }
    section.append(line);
    const input=el(choices?'select':isPrompt || (!num && String(values[f.id]).length>80)?'textarea':'input');
    input.id=label.htmlFor='control-'+f.id;
    inputs.set(f.id,input);
    input.title=label.title;
    if (choices) {
      const setOptions=query=>{
        const value=String(values[f.id]);
        const available=query?f.options.filter(searchTerms(query)):f.options;
        const options=available.map(o=>new Option(String(o),String(o)));
        if (!available.some(o=>String(o)===value)) {
          const current=new Option(value || '请选择',value);
          current.disabled=true;
          options.unshift(current);
        }
        input.replaceChildren(...options);
        input.value=value;
        input.title=label.title+' · '+value;
      };
      setOptions('');
      if (f.options.length>16) {
        const filter=el('input');
        filter.type='search';filter.placeholder='筛选 '+f.options.length+' 个选项…';
        filter.setAttribute('aria-label','搜索'+fieldName(f)); filter.className='option-filter';
        filter.oninput=()=>setOptions(filter.value.trim());
        section.append(filter);
      }
    }
    if (input.tagName==='TEXTAREA') {
      input.rows=f.role==='positive'?4:2;
      input.placeholder=f.role==='positive'?'描述你想生成的画面…':'可选，填写希望避免的内容';
      input.spellcheck=false;
    }
    let slider;
    if (num) {
      input.type='number';
      input.step=f.step || (f.type==='int'?1:'any');
      input.required=true;
      if (Number.isFinite(f.min)) input.min=f.min;
      if (Number.isFinite(f.max)) input.max=f.max;
      if (f.role==='seed') {
        const shuffle=button('随机',()=>{
          const lo=Math.max(f.min??0,0), hi=Math.min(4294967295,f.max??4294967295);
          input.value=lo+Math.floor(Math.random()*(hi-lo+1));
          input.dispatchEvent(new Event('input'));
        });
        shuffle.prepend(ico('refresh'));
        line.append(shuffle);
      }
      if (f.role==='lora' || f.role==='denoise') {
        slider=el('input');
        slider.type='range';
        slider.setAttribute('aria-label',fieldName(f));
        const low=f.role==='lora'?-2:0, high=f.role==='lora'?2:1;
        slider.min=Math.max(f.min??low, Math.min(low,values[f.id]));
        slider.max=Math.min(f.max??high, Math.max(high,values[f.id]));
        slider.step=f.step || 0.01;
        slider.value=values[f.id];
        slider.oninput=()=>{
          input.value=slider.value;
          input.dispatchEvent(new Event('input'));
        };
      }
    }
    if (bool) {
      input.type='checkbox';input.setAttribute('role','switch');input.checked=!!values[f.id];
      line.append(input);
    } else {
      input.value=values[f.id]??'';
      section.append(input);
      if (slider) section.append(slider);
    }
    input.oninput=()=>{
      edited.add(f.id);
      values[f.id]=bool?input.checked:num?input.value===''?'':Number(input.value):input.value;
      if (slider) slider.value=input.value;
      if (f.role!=='image') commitDraft();
      if (choices) {
        input.title=label.title+' · '+input.value;
        renderNotices();
      }
      if (num || choices) updateRun();
    };
    if (f.role==='image') {
      const file=el('input');
      file.type='file'; file.hidden=true; file.accept='image/png,image/jpeg,image/webp';
      const upload=button('上传图片',()=>file.click());
      upload.prepend(ico('upload'));
      line.append(upload,file);
      const preview=el('img');
      preview.hidden=true;
      section.append(preview);
      file.onchange=()=>{
        const img=file.files[0];
        file.value='';
        if (!img) return;
        busy(upload,async()=>{
          if (img.size>16*1024*1024) throw new Error('参考图超过 16 MB，请缩小后上传。');
          const request=revision;
          uploads++; updateRun();
          try {
            const data=await new Promise((ok,no)=>{
              const reader=new FileReader();
              reader.onload=()=>ok(reader.result); reader.onerror=()=>no(new Error('图片读取失败'));
              reader.readAsDataURL(img);
            });
            const {name}=await api('upload',{data});
            if (request!==revision) return;
            if (choices) input.add(new Option(name,name));
            input.value=name;
            input.dispatchEvent(new Event('input'));
            preview.src=data;preview.hidden=false;
          } finally { uploads--; updateRun(); }
        });
      };
      input.addEventListener('input',()=>{ preview.hidden=true; });
    }
    return section;
  }


  function updateRun() {
    const run=$('run');
    const connected=!!status.online, ready=!!spec && !spec.missing.length && !invalid.length;
    const fields=spec?.fields || [];
    const number=role=>values[fields.find(f=>f.role===role)?.id];
    const w=number('width'),h=number('height'),steps=number('steps');
    const dims=[w&&h?w+' × '+h:'',steps?steps+' 步':''].filter(Boolean).join(' · ');
    run.disabled=waiting || (!job && !!(uploads || loadingFlow || (connected && !ready)));
    run.classList.toggle('danger',!!job);
    run.replaceChildren(ico(job?'stop':connected?'play':'server'),el('span',job?'取消生成':connected?'生成图片':status.managed?'查看启动状态':status.root && status.python?'启动 ComfyUI':'连接 ComfyUI'));
    if (job || waiting) return;
    show('progress',false);
    txt('jobstate',uploads?'上传参考图中…':loadingFlow?'读取工作流…':!connected?status.managed?'等待本机服务启动':'本机服务未连接':!spec?'请选择工作流':spec.missing.length?'需要安装缺失节点':invalid.length?'请重新选择 '+invalid.length+' 个参数':dims || '准备就绪');
    show('hotkey',connected && ready);
    txt('welcome',!connected?'连接本机，开始绘图':ready?'开始创作':spec?'请检查工作流':'选择工作流');
    txt('hint',!connected?'连接本机的 ComfyUI 后即可生成图片。':ready?'在右侧调整参数，按 Ctrl + Enter 生成图片。':spec?'右侧列出了当前环境中不可用的节点或参数。':'导入 JSON、带工作流的 PNG，或从本机目录中选择。');
    show('cta',!connected || !ready);
    show('quickStart',!connected || !spec);
    txt('cta',connected?spec?'查看问题':'导入工作流':'本机设置');
  }
  listen('cta',()=>{
    if (!status.online) return openSheet('connection');
    if (!spec) return $('import').click();
    if ($('studio').classList.contains('full')) toggleExpand();
    if (spec.missing.length) $('editor').scrollTop=0;
    else if (invalid.length) fieldFocus(invalid[0]);
  });
  function jobProgress(text, progress) {
    txt('jobstate',text);
    show('hotkey',false);
    show('progress');
    $('progress').firstElementChild.style.width=Math.max(2,Math.min(100,Math.round(100*progress)))+'%';
    txt('welcome',text);
    txt('hint','生成完成后，图片会自动保存在本机。');
    show('cta',false);show('quickStart',false);
  }
  let cancelRevision=0,recovering=false,jobListKey='';
  async function pendingJobs() {
    if (job || waiting || recovering) { show('pendingJobs',false); return; }
    const {items:pending=[]}=await api('jobs');
    if (job || waiting || recovering) return;
    show('pendingJobs',!!pending.length);
    const signature=JSON.stringify(pending.map(j=>[j.id,j.state,j.error]));
    if (signature===jobListKey) return;
    jobListKey=signature;
    $('pendingJobs').replaceChildren(...pending.map(j=>{
      const row=el('div',null,'row'),desc=el('small',j.name+' · '+(j.error || (j.state==='queued'?'排队中':j.state==='cancelling'?'取消中':'进行中')));
      row.append(desc,button(j.recoverable?'重新跟踪':'查看进度',async()=>{
        if (job || waiting || recovering) return;
        recovering=true;
        try {
          if (j.recoverable) await api('recover',{id:j.id});
          job=j.id;show('pendingJobs',false);updateRun();
          await pollJob(j.id);
        } catch(e) {error(e);}
        finally {recovering=false;job=null;updateRun();pendingJobs().catch(error);}
      },'soft'));
      return row;
    }));
  }
  async function pollJob(id) {
    let failures=0;
    while (job===id) {
      let result;
      const version=cancelRevision;
      try {
        result=await api('job?id='+encodeURIComponent(id));
        failures=0;
      } catch(e) {
        if (job!==id || version!==cancelRevision || waiting) { await wait(350); continue; }
        if (++failures>4) throw e;
        jobProgress('正在恢复连接…',0);
        await wait(1550);
        continue;
      }
      if (job!==id) break;
      if (version!==cancelRevision || waiting) { await wait(350); continue; }
      if (result.state==='done') {
        if (!result.images?.length) throw new Error('未收到任何图片，请检查工作流输出。');
        setImage(result.images[0]);
        await loadHistory();
        if (page!=='studio') toast('工作流生成完成，可在历史中查看。');
        break;
      }
      if (result.state==='cancelled') {
        toast('生成已取消');
        break;
      }
      if (result.state==='error') throw new Error(result.error||'生成失败');
      const progress=result.progress||0;
      jobProgress(result.state==='cancelling'?'取消中…':result.state==='queued'?'已加入队列':progress?'生成中 · '+Math.round(progress*100)+'%':'生成中…',progress);
      await wait(900);
    }
  }
  async function generate() {
    if (waiting || $('run').disabled || recovering && !job) return;
    if (job) {
      const id=job;
      waiting=true; ++cancelRevision; updateRun();jobProgress('取消中…',0);
      try { await api('cancel',{id}); } catch(e) { error(e); }
      finally { ++cancelRevision;waiting=false; updateRun(); }
      return;
    }
    if (!status.online) {
      if (!status.managed && status.root && status.python) await toggleService();
      else openSheet('connection');
      return;
    }
    if (!spec || spec.missing.length) return;
    for (const [key,input] of inputs) {
      const f=spec.fields.find(f=>f.id===key);
      if (input.type==='number') {
        const value=input.valueAsNumber;
        if (!Number.isFinite(value) || (f.type==='int' && !Number.isInteger(value)) ||
            value<f.min || value>f.max) {
          input.closest('details').open=true;
          input.focus();
          toast(fieldName(f)+'：请填写有效数值'+(f.min!=null?'，最小 '+f.min:'')+(f.max!=null?'，最大 '+f.max:''));
          return;
        }
      }
    }
    waiting=true; updateRun();
    jobProgress('正在提交…',0);
    try {
      const payload={...values};
      for (const f of spec.fields) {
        if (f.type==='int' && !Number.isSafeInteger(payload[f.id]) && !edited.has(f.id)) delete payload[f.id];
      }
      const {id}=await api('generate',{name:current,values:payload});
      job=id;show('pendingJobs',false);
      waiting=false; updateRun();
      await pollJob(id);
    } catch(e) { error(e); }
    finally { job=null; waiting=false; updateRun(); pendingJobs().catch(error); }
  }
  listen('run',generate);

  let selected='', items=[], shown=0, historyRevision=0, zoom=1, dx=0,dy=0, fitting=true;
  const img=$('result'), viewer=$('viewer');
  const date=t=>new Date(t).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
  // Prefer the system picker in Edge; a regular download remains the fallback.
  document.addEventListener('click',async e=>{
    const link=e.target.closest('a[download]');
    if (!link || !window.showSaveFilePicker || new URL(link.href).origin!==location.origin) return;
    e.preventDefault();
    let stream;
    try {
      const file=await window.showSaveFilePicker({suggestedName:link.download});
      const response=await fetch(link.href);
      if (!response.ok) throw new Error('找不到原图，请检查本机作品目录。');
      const blob=await response.blob();
      stream=await file.createWritable();
      await stream.write(blob);
      await stream.close();
      toast('已保存 '+file.name);
    } catch(err) {
      if (stream) await stream.abort().catch(()=>{});
      if (err.name==='AbortError') return;
      if (err.name==='NotSupportedError' || err.name==='SecurityError') {
        const fallback=link.cloneNode(true);fallback.click();return;
      }
      error(err);
    }
  });
  function setImage(image) {
    if (!image?.url || new URL(image.url,location.href).origin!==location.origin) return;
    selected=image.url;
    document.querySelectorAll('#thumbs button').forEach(b=>b.classList.toggle('active',b.dataset.url===selected));
    $('download').href=image.url; $('download').download=image.name;
    img.onload=()=>{
      show('empty',false); show('viewer'); show('zoom'); show('meta');
      txt('meta',img.naturalWidth+' × '+img.naturalHeight);
      fit();
    };
    img.onerror=()=>{
      show('empty'); show('viewer',false); show('zoom',false); show('meta',false);
      toast('无法读取图片，请检查本地文件。');
      selected='';
    };
    img.src=image.url;
  }
  function transform() {
    const x=(viewer.clientWidth+img.naturalWidth*zoom)/2-36, y=(viewer.clientHeight+img.naturalHeight*zoom)/2-36;
    dx=Math.max(-x,Math.min(x,dx)); dy=Math.max(-y,Math.min(y,dy));
    img.style.transform='translate(-50%,-50%) translate('+dx+'px,'+dy+'px) scale('+zoom+')';
    txt('scale',Math.round(zoom*100)+'%');
  }
  function fit() {
    if (viewer.hidden || !viewer.clientWidth || !img.naturalWidth) return;
    zoom=Math.min(1,(viewer.clientWidth-54)/img.naturalWidth,(viewer.clientHeight-111)/img.naturalHeight);
    zoom=Math.max(.005,zoom); dx=0;dy=-13;fitting=true;
    transform();
  }
  function resize(target,x=0,y=0) {
    const next=Math.min(16,Math.max(.005,target));
    dx=x-(x-dx)*next/zoom;dy=y-(y-dy)*next/zoom;
    zoom=next; fitting=false; transform();
  }
  listen('in',()=>resize(zoom*1.25));
  listen('out',()=>resize(zoom/1.25));
  listen('scale',()=>resize(1));
  listen('fit',fit);
  viewer.ondblclick=fit;
  viewer.onwheel=e=>{
    e.preventDefault();
    const r=viewer.getBoundingClientRect();
    resize(zoom*Math.exp(Math.min(1,Math.max(-1,-e.deltaY/550))),e.clientX-r.x-r.width/2,e.clientY-r.y-r.height/2);
  };
  viewer.onpointerdown=e=>{
    if(e.button!==0) return;
    const originX=e.clientX-dx,originY=e.clientY-dy;
    viewer.setPointerCapture(e.pointerId);
    viewer.onpointermove=move=>{
      fitting=false;dx=move.clientX-originX;dy=move.clientY-originY;transform();
    };
  };
  viewer.onlostpointercapture=()=>viewer.onpointermove=null;
  new ResizeObserver(()=>{if (fitting) fit(); else if(viewer.clientWidth) transform();}).observe(viewer);
  function toggleExpand() {
    const full=$('studio').classList.toggle('full');
    $('expand').replaceChildren(ico(full?'collapse':'expand'));
    $('expand').title=full?'恢复画布 (Esc)':'展开画布 (F)';
    $('expand').setAttribute('aria-label',$('expand').title);
  }
  listen('expand',toggleExpand);
  let cursor='';
  async function loadHistory(append=false) {
    const n=++historyRevision;
    const response=await api('history?limit=32&summary=1'+(append?'&cursor='+encodeURIComponent(cursor):''));
    if (historyRevision!==n) return;
    const next=response.items.flatMap(item=>item.images.map(image=>({item,image})));
    cursor=response.nextCursor || '';
    if (append) {
      const known=new Set(items.map(row=>row.image.url));
      items.push(...next.filter(row=>!known.has(row.image.url)));
      renderGallery(true);
      return;
    }
    items=next;
    if (!selected && items.length) setImage(items[0].image);
    $('thumbs').replaceChildren();
    for (const {item,image} of items.slice(0,35)) {
      const b=button(null,()=>setImage(image),'');
      b.title=item.name+' · '+date(item.time);
      b.dataset.url=image.url;
      b.classList.toggle('active',selected===image.url);
      const thumb=el('img');
      thumb.alt=item.name; thumb.loading='lazy';thumb.src=image.url;
      b.append(thumb); $('thumbs').append(b);
    }
    if (!items.length) $('thumbs').append(el('small','暂无图片'));
    if (page==='gallery') renderGallery();
  }
  $('thumbs').onwheel=e=>{
    if (Math.abs(e.deltaY)>Math.abs(e.deltaX)) { e.preventDefault(); $('thumbs').scrollLeft+=e.deltaY; }
  };
  function renderGallery(more=false) {
    const box=$('galleryGrid');
    if (!more) { shown=0;box.replaceChildren(); }
    txt('galleryCount','本机工作流 · '+(cursor?'已载入 ':'')+items.length+' 张');
    if (!items.length) {
      const empty=el('div',null,'gallery-empty');
      empty.append(ico('paint'),el('h2','还没有工作流作品'),el('p','本机工作流生成的图片会显示在这里，可查看大图或恢复参数。'),button('选择工作流',()=>openTools('studio'),'soft accent'));
      box.append(empty);
    }
    const end=Math.min(shown+32,items.length);
    for (;shown<end;shown++) {
      const {item,image}=items[shown];
      const article=el('article');
      const open=()=>{openTools('studio'); setImage(image);};
      const preview=button(null,open,'');
      const pic=el('img');pic.loading='lazy';pic.src=image.url;pic.alt=item.name;
      preview.append(pic);
      const caption=el('div'),name=el('div',item.name,'truncate');
      name.title=item.name;
      caption.append(name,el('small',date(item.time)));
      const row=el('div',null,'line');
      const restore=button('恢复参数',async()=>{
        open();
        try {
          if (!flows.includes(item.name)) await loadFlows();
          if (!flows.includes(item.name)) throw new Error('原工作流已移除，请重新导入。');
          const data=item.values?item:await api('job?id='+encodeURIComponent(item.id));
          await selectFlow(item.name,data.values);
          if (spec) toast('已还原工作流参数');
        } catch(e) { error(e); }
      },'soft');
      const save=el('a',null,'ghost push');
      save.href=image.url;save.download=image.name;save.title='保存图片';save.append(ico('download'));
      row.append(restore,save);article.append(preview,caption,row);box.append(article);
    }
    show('more',shown<items.length || !!cursor);
  }
  listen('more',()=>busy($('more'),()=>shown<items.length?renderGallery(true):loadHistory(true)));
  window.addEventListener('keydown',e=>{
    if (e.isComposing || document.querySelector('dialog[open]') || page!=='studio') return;
    if (e.key==='Escape') {
      if (!$('flows').hidden) closeList();
      else if ($('studio').classList.contains('full')) toggleExpand();
      return;
    }
    if (e.ctrlKey && e.key.toLowerCase()==='k') {
      e.preventDefault();
      if ($('studio').classList.contains('full')) toggleExpand();
      if ($('flows').hidden) $('choose').click();
      $('query').select();
      return;
    }
    if (e.ctrlKey && e.key==='Enter' && status.online && !job && !e.repeat && $('flows').hidden && !e.target.closest('.option-filter')) {
      e.preventDefault(); generate();
    }
    if (e.target.closest('input,textarea,select,[contenteditable=true]') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key.toLowerCase()==='f') toggleExpand();
  });
  async function pollStatus() {
    try { await refreshStatus(); pendingJobs().catch(()=>{}); if (!catalogRevision) loadFlows().catch(error); }
    catch {
      $('status').classList.remove('online');
      $('status').querySelector('span').textContent='本机连接中断';
    }
    setTimeout(pollStatus,sheet==='mobile'?2200:5200);
  }
  pollStatus();
  loadHistory().catch(error);
})();
