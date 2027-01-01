/* Phone side of the Studio LAN connection. No direct ComfyUI URL or token in a URL. */
(function () {
  'use strict';
  const by = id => document.getElementById('sl-' + id);
  const root = document.getElementById('studio-link');
  root.innerHTML = `
    <section class="card" id="sl-connect">
      <h2>连接电脑绘图台</h2>
      <p>打开电脑绘图台的「局域网连接」，两端连同一 Wi-Fi，或任一端开热点让另一端连接。</p>
      <label>电脑地址<input id="sl-host" type="text" inputmode="url" placeholder="局域网 IP 或 IP:端口" autocomplete="off" spellcheck="false"></label>\n      <div class="sl-row sl-scan-row"><button class="btn" id="sl-scan-host">扫描电脑</button><span id="sl-scan-info" aria-live="polite">也支持双向热点连接</span></div>
      <div id="sl-scan-results" class="sl-scan-results" aria-live="polite"></div>
      <label>设备备注（选填）<input id="sl-phone-name" maxlength="32" placeholder="如：我的手机" autocomplete="off"></label>
      <label>配对码<input id="sl-code" type="text" maxlength="6" inputmode="numeric" placeholder="6 位数字" autocomplete="off"></label>
      <div class="sl-row"><button class="btn" id="sl-clear">清空</button><button id="sl-pair" class="btn primary">核对电脑指纹</button></div>
      <p id="sl-connect-info" aria-live="polite">可手动填写电脑「局域网连接」中显示的地址。</p>
    </section>
    <section id="sl-session" hidden>
      <div class="card sl-status">
        <div class="sl-row"><strong id="sl-live"></strong><button class="btn" id="sl-reconnect">刷新状态</button></div>
        <p id="sl-device"></p>
        <details id="sl-manage"><summary>连接管理</summary>
          <p id="sl-info"></p>
          <div class="sl-row sl-scan-row"><button class="btn" id="sl-rescan-host">重新扫描电脑地址</button><span id="sl-rescan-info" aria-live="polite">换热点后可在这里更新连接地址</span></div>
          <div id="sl-rescan-results" class="sl-scan-results" aria-live="polite"></div>
          <div class="sl-row"><button class="btn" id="sl-toggle"></button><button class="btn danger" id="sl-forget">解除配对</button></div>
        </details>
      </div>
      <div class="card">
        <div class="sl-row"><b>电脑工作流</b><button class="btn sl-text" id="sl-reload">刷新列表</button></div>
        <select aria-label="选择电脑工作流" id="sl-flow"></select>
        <div id="sl-models"></div>
        <p id="sl-hint" role="status"></p>
      </div>
      <div id="sl-loras"></div>
      <div class="sl-usebar"><button id="sl-use" class="btn primary" disabled>使用此工作流</button></div>
    </section>`;
  by('remote').innerHTML = `
    <button id="sl-pick" class="sl-route card" type="button">
      <span><strong id="sl-current"></strong><small id="sl-summary"></small></span>
      <b id="sl-change">更换 ›</b>
    </button>
    <div id="sl-pending" class="card" hidden></div>
    <div id="sl-empty" class="card">
      <h2 id="sl-empty-title">使用电脑上的模型</h2>
      <p id="sl-empty-text"></p>
      <button class="btn primary" id="sl-setup">连接电脑</button>
    </div>
      <div id="sl-result" class="card" hidden>
        <img id="sl-picture" alt="远程绘图结果">
        <div class="sl-row"><button class="btn" id="sl-prev">上一张</button><span id="sl-size"></span><button class="btn" id="sl-next">下一张</button></div>
        <div class="sl-row"><button class="btn" id="sl-dismiss">收起</button><button class="btn primary" id="sl-save">保存到相册</button></div>
        <small id="sl-coverage" role="status"></small>
        <div class="sl-row" id="sl-group" hidden><button class="btn" id="sl-cache-all">全部缓存</button><button class="btn" id="sl-save-all">批量存相册</button></div>
      </div>
    <div id="sl-draw" hidden>
      <div id="sl-runbar">
        <progress id="sl-progress" max="1" hidden></progress>
        <div class="sl-row"><button class="btn primary" id="sl-run">生成图片</button>
          <button class="btn" id="sl-adjust">参数</button>
        </div>
        <div id="sl-progress-text" aria-live="polite"></div>
      </div>
      <div id="sl-service-help" hidden><button id="sl-open-console" class="sl-route" type="button"><span>绘图服务未启动</span><b>前往控制台 ›</b></button></div>
      <button id="sl-fix" class="sl-route" type="button" hidden><span></span><b>检查工作流 ›</b></button>
      <div class="card" id="sl-editor">
        <div id="sl-main"></div>
        <div class="sl-row" id="sl-prompttools">
          <button class="btn sl-text" id="sl-read">从 API 带入提示词</button>
          <button class="btn sl-text" id="sl-write">送至在线 API</button>
        </div>
      </div>
      <div id="sl-draft" class="sl-row" hidden><small id="sl-stamp"></small><button class="btn sl-text" id="sl-drop">清除草稿</button></div>
      <div id="sl-params"></div>
    </div>
    <details class="card" id="sl-history" hidden>
      <summary>电脑作品</summary>
      <div class="sl-row"><p>本机提交的任务，可查看原图或复用参数。</p><button class="btn" id="sl-update">刷新</button></div>
      <div id="sl-list"></div><button class="btn" id="sl-more" hidden>更多记录</button>
    </details>`;
  const el = (tag, text, cls) => {
    const item = document.createElement(tag);
    if (text != null) item.textContent = text;
    if (cls) item.className = cls;
    return item;
  };
  const jobKey = 'studio_phone_job_v1';
  let auth = null, connected = false, paused = false, epoch = 0, status = {};
  let spec, name = '', revision = 0, busy = false, uploads = 0, issuing = false;
  let job = '', timer, checking = false, onlineCheck = null, controlBusy = false;
  let connectionError = '', metrics = null, metricsError = '', metricsCheck = null;
  let controls = new Map(), drafts = new Map(), list = [], shown = 0;
  let jobVersion=0,cursor='',historySeq=0,batching=false;
  let gallery = [], idx = 0, imageData = '', imageRevision = 0;
  let discoverySerial = 0;
  const discoveryWaiters = new Map();
  window.onStudioDiscovery = (id, studios, gateways) => {
    const waiter = discoveryWaiters.get(String(id));
    if (!waiter) return;
    discoveryWaiters.delete(String(id)); clearTimeout(waiter.timer);
    waiter.resolve({studios:Array.isArray(studios)?studios:[],gateways:Array.isArray(gateways)?gateways:[]});
  };
  let lastPcPage = 'workflows', needsScan = false;
  const inDraw = () => document.body.dataset.page === 'draw' && S.backend === 'studio';
  const visible = () => !document.hidden && (inDraw() || document.body.dataset.page === 'workflows' ||
    document.body.dataset.page === 'console');
  const jump = () => { $('page-' + document.body.dataset.page).scrollTop = 0; };
  const notify = msg => toast(String(msg || '操作失败').slice(0, 195), 3400);
  const show = (key, flag) => { by(key).hidden = !flag; };
  const explain = msg => { by('connect-info').textContent = msg; };
  function bind(id, fn) {
    const button = by(id);
    button.onclick = () => Promise.resolve().then(fn).catch(e => notify(e.message));
  }
  function remember(key, value) {
    try { value ? localStorage.setItem(key,value) : localStorage.removeItem(key); } catch (_) {}
  }
  function load(key) {
    try { return localStorage.getItem(key) || ''; } catch (_) { return ''; }
  }

  function endpoint(raw) {
    const address = raw.trim().replace(/^http:\/\//i,'').replace(/\/$/,'');
    const m = /^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(?::(\d{1,5}))?$/.exec(address);
    if (!m) throw Error('请填写电脑窗口显示的 IP 和端口');
    const parts = m[1].split('.').map(Number), [a,b] = parts;
    const port = m[2] ? Number(m[2]) : 17965;
    if (parts.some(x => x > 255) || port < 1 || port > 65535 ||
        !(a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)))
      throw Error('请使用同一局域网内的电脑地址');
    return parts.join('.') + ':' + port;
  }
  const fingerprint = value => String(value || '').toUpperCase().replace(/[\s:-]/g,'');
  const formatted = value => fingerprint(value).match(/.{1,4}/g)?.join(' ') || '';
  function restore() {
    try {
      const saved = JSON.parse(window.AndroidBridge?.loadStudioRemoteToken() || 'null');
      if (saved?.token && saved.host === endpoint(saved.host) && /^[A-F0-9]{16}$/.test(saved.fingerprint)) {
        auth = saved;
        if (load(jobKey)) job = load(jobKey);
      }
    } catch (_) {}
  }
  async function request(path, data, target = auth, timeout = 15000) {
    if (!target) throw Error('请先连接电脑');
    const session = epoch;
    const headers = {};
    if (target.token) headers.Authorization = 'Bearer ' + target.token;
    if (data !== undefined) headers['Content-Type'] = 'application/json';
    const controller = new AbortController();
    const clock = setTimeout(() => controller.abort(), timeout);
    try {
      const r = await fetch('http://' + target.host + path, {
        method: data === undefined ? 'GET' : 'POST', headers, signal:controller.signal,
        body: data === undefined ? undefined : JSON.stringify(data),
        credentials:'omit', cache:'no-store', redirect:'error', referrerPolicy:'no-referrer'
      });
      if (session !== epoch) throw Error('连接已切换');
      if (path.startsWith('/output/') && r.ok) return await r.blob();
      const result = await r.json().catch(() => null);
      if (session !== epoch) throw Error('连接已切换');
      if (r.status === 401 && target.token) {
        connected = false; paused = true;
        const message = '配对已失效，请在「模型工作流 → 连接管理」解除配对后重新连接';
        display(message);
        throw Error(message);
      }
      if (!r.ok) throw Error(result?.error || '电脑返回错误 ' + r.status);
      if (!result) throw Error('不是绘图台 Studio，请检查地址和端口');
      return result;
    } catch (e) {
      if (e.name === 'AbortError') throw Error('电脑响应超时，请检查服务状态');
      if (e.name === 'TypeError') throw Error('无法连接电脑，请确认同一 Wi-Fi、局域网开关和地址');
      throw e;
    } finally { clearTimeout(clock); }
  }
  function api(path, data, timeout) {
    if (!connected || paused) throw Error('请先重新连接电脑');
    return request('/api/'+path, data, auth, timeout);
  }
  async function identify(host) {
    const s = await request('/api/status', undefined, {host}, 7500);
    const finger = fingerprint(s.fingerprint);
    if (!/^[0-9A-F]{16}$/.test(finger)) throw Error('电脑指纹不完整，请检查地址');
    if (!s.lan) throw Error('请先在电脑上打开局域网连接');
    return finger;
  }
  function androidDiscovery() {
    return new Promise((resolve,reject) => {
      if (!window.AndroidBridge?.discoverStudio) { reject(Error('此版本缺少局域网扫描支持，请更新手机绘图台。')); return; }
      const id=String(++discoverySerial);
      const timer=setTimeout(()=>{discoveryWaiters.delete(id);resolve({studios:[],gateways:[]});},4800);
      discoveryWaiters.set(id,{resolve,reject,timer});
      try { window.AndroidBridge.discoverStudio(id); }
      catch(e) { clearTimeout(timer);discoveryWaiters.delete(id);reject(e); }
    });
  }
  async function probeStudio(host, expected='') {
    let address;
    try { address=endpoint(host); } catch (_) { return null; }
    try {
      const s=await request('/api/status',undefined,{host:address},2800);
      const fp=fingerprint(s?.fingerprint);
      if (s?.service!=='huihua-studio' || !s.lan || !/^[0-9A-F]{16}$/.test(fp) || (expected && fp!==expected)) return null;
      return {host:address,fingerprint:fp};
    } catch (_) { return null; }
  }
  function showScanResults(rows, paired) {
    const box=by(paired?'rescan-results':'scan-results');
    box.replaceChildren();
    for (const row of rows) {
      const item=el('button',null,'btn sl-scan-result');item.type='button';item.dataset.host=row.host;
      const name=el('span',row.host);const fp=el('small','指纹 '+formatted(row.fingerprint));
      item.append(name,fp);item.onclick=()=>selectScannedHost(row,paired);box.append(item);
    }
  }
  async function selectScannedHost(row, paired) {
    if (paired) {
      if (!auth || row.fingerprint!==fingerprint(auth.fingerprint)) { notify('发现的绘图台指纹与已配对电脑不一致，未切换连接'); return; }
      const previousEpoch=epoch,next={...auth,host:row.host};
      by('rescan-info').textContent='正在验证电脑和已有配对…';
      try {
        const s=await request('/api/status',undefined,next,7500);
        if(epoch!==previousEpoch) return;
        if(fingerprint(s.fingerprint)!==fingerprint(next.fingerprint)||typeof s.online!=='boolean')
          throw Error('新地址的电脑或配对信息不匹配，保留了原连接记录');
        epoch++;revision++;busy=false;auth=next;connected=true;paused=false;status=s;
        onlineCheck=metricsCheck=metrics=null;metricsError='';
        try { window.AndroidBridge?.saveStudioRemoteToken(JSON.stringify(auth)); } catch (_) {}
        by('rescan-info').textContent='已验证并切换到 '+row.host;
        display();refresh(true);return;
      } catch(e) { by('rescan-info').textContent=e.message||'验证失败，保留原连接记录';notify(by('rescan-info').textContent);return; }
    }
    by('host').value=row.host;
    by('scan-info').textContent='已确认绘图台：'+row.host;
    explain('地址已填入，请输入电脑窗口显示的 6 位配对码。');
  }
  async function scanComputer(paired=false) {
    const button = by(paired?'rescan-host':'scan-host'), info = by(paired?'rescan-info':'scan-info');
    if (!button || button.disabled) return;
    button.disabled = true; info.textContent = '正在识别当前 Wi-Fi 或热点…';
    try {
      const discovery=await androidDiscovery();
      const candidates=new Map();
      for (const x of discovery.studios) {
        try {
          const host=endpoint(x?.host),fp=fingerprint(x?.fingerprint);
          if (/^[0-9A-F]{16}$/.test(fp)) candidates.set(host,{host,fingerprint:fp});
        } catch (_) {}
      }
      for (const gateway of discovery.gateways) {
        try { const host=endpoint(typeof gateway==='string'?gateway:gateway?.host);if(!candidates.has(host))candidates.set(host,{host,fingerprint:''}); } catch (_) {}
      }
      const checked=await Promise.all(Array.from(candidates.values(),x=>probeStudio(x.host,x.fingerprint)));
      const found=checked.filter(Boolean).filter(x=>!paired||x.fingerprint===fingerprint(auth.fingerprint));
      showScanResults(found,paired);
      if (!found.length) {
        info.textContent=paired?'未找到已配对的电脑。切回原热点后重试；也可在连接电脑时手动输入地址。':'没有发现绘图台。确认电脑已开启局域网连接且两台设备连着同一 Wi-Fi 或热点，也可手动输入电脑显示的地址。';
        return;
      }
      info.textContent='发现 '+found.length+' 台绘图台，点选要连接的电脑。';
      if (found.length===1) selectScannedHost(found[0],paired);
    } finally { button.disabled = false; }
  }
  bind('scan-host',()=>scanComputer(false));
  bind('rescan-host',()=>scanComputer(true));  bind('clear', () => {
    by('host').value = ''; by('code').value = '';
    explain('请输入电脑显示的局域网地址和配对码。');
  });
  bind('pair', async () => {
    const code = by('code').value.trim(), host = endpoint(by('host').value);
    if (!/^\d{6}$/.test(code)) throw Error('请输入电脑显示的 6 位配对码');
    const inputs = ['pair','host','code','clear'].map(by);
    inputs.forEach(i => i.disabled = true);
    try {
      explain('正在读取电脑指纹…');
      const id = await identify(host);
      const yes = await uiConfirm('地址：'+host+'\n指纹：'+formatted(id)+'\n请与电脑窗口逐组核对。', {
        title:'指纹与电脑一致吗？', confirmText:'一致，配对', cancelText:'取消'
      });
      if (!yes) { explain('已取消配对。'); return; }
      const deviceName=by('phone-name').value.trim();
      const claim = await request('/api/claim', {code, fingerprint:id,...(deviceName?{name:deviceName}:{})}, {host});
      if (!claim.token || fingerprint(claim.fingerprint) !== id) throw Error('电脑指纹不一致，已停止连接');
      auth = { host, fingerprint:id, token:claim.token };
      by('code').value = ''; by('host').value = '';
      let stored = false;
      try { stored = !!window.AndroidBridge?.saveStudioRemoteToken(JSON.stringify(auth)); } catch (_) {}
      if (!stored) notify('配对成功；本次运行有效，关闭应用后需重新连接');
      paused = false; connectionError = ''; display(); await refresh();
    } catch(e) { explain(e.message); notify(e.message); }
    finally { inputs.forEach(i => i.disabled = false); }
  });

  function display(error = '') {
    show('connect', !auth); show('session', !!auth);
    if (error || connected || !auth) connectionError = error;
    const pcConsole = document.body.dataset.page === 'console';
    if (!connected) { metrics = null; metricsError = ''; }
    ccRenderSession({
      epoch, host:auth?.host || '', connected, paused, busy:controlBusy,
      checking:!!onlineCheck, error:connectionError, status:connected ? status : {},
      occupied:!!job || issuing || !!uploads, metrics, metricsError
    });
    const live = !auth ? '未配对' : !connected ? paused ? '已断开' : '未连接' :
      status.online ? 'ComfyUI 在线' : status.managed ? '服务启动中' : 'ComfyUI 未启动';
    $('navConsoleLive')?.classList.toggle('on',connected);
    if (visible() || (S.backend === 'studio' && !pcConsole && document.body.dataset.page !== 'chat')) {
      $('conn').textContent = '电脑 · ' + live;
      $('conn').className = 'conn ' + (connected?'on':'off');
    }
    runState();
    if (!auth) return;
    if (gallery.length && !by('result').hidden) coverage();
    by('live').textContent = live;
    by('live').classList.toggle('sl-ok', connected && !!status.online);
    by('device').textContent = !connected && onlineCheck ? '正在连接电脑…' : connectionError ||
      (connected ? auth.host + (status.online ? '' : status.managed ? ' · 等待服务就绪' : ' · 请在控制台启动服务') : '可重新连接，或展开连接管理更换地址。');
    if (!spec && !busy && !connected) by('empty-text').textContent = by('device').textContent;
    by('info').textContent = auth.host + '\n指纹：' + formatted(auth.fingerprint);
    by('toggle').textContent = connected ? '断开连接' : '重新连接';
    by('reconnect').textContent = connected ? '刷新状态' : '重新连接';
    by('reconnect').disabled = !!onlineCheck;
  }
  const onConsole = () => !document.hidden && document.body.dataset.page === 'console';
  async function refreshMetrics() {
    if (!onConsole() || !connected || metricsCheck || !auth) return;
    const check = metricsCheck = {epoch};
    try {
      const info = await api('console',undefined,8500);
      if (check.epoch === epoch && connected) { metrics = info; metricsError = ''; }
    } catch(e) {
      if (check.epoch === epoch && connected) {
        metrics = null;
        metricsError = '暂时无法读取硬件监控，请确认电脑端已更新到 8.0.7 或更高版本。';
      }
    } finally {
      if (metricsCheck === check) { metricsCheck = null; if (onConsole()) display(); }
    }
  }
  async function refresh(force = false) {
    if (!auth || paused || controlBusy) return;
    if (onlineCheck) { if (force) needsScan = true; return; }
    const current = onlineCheck = {};
    if (!connected) display();
    const session = epoch;
    try {
      if (!connected && await identify(auth.host) !== auth.fingerprint) {
        paused = true;
        throw Error('此地址的电脑指纹已改变，请核对电脑后重新配对');
      }
      if (session !== epoch || onlineCheck !== current) return;
      const s = await request('/api/status');
      if (session !== epoch || onlineCheck !== current) return;
      if (fingerprint(s.fingerprint) !== auth.fingerprint || typeof s.online !== 'boolean') {
        paused = true;
        throw Error('配对失效，请到「模型工作流 → 连接管理」解除配对后重新连接');
      }
      const reload = force || !connected || (!status.online && s.online);
      connected = true; status = s;
      display(); refreshMetrics();
      if (job) poll();
      else if (s.jobRecovery && inDraw()) pendingTasks().catch(()=>{});
      if ((reload || needsScan || !spec && !by('hint').textContent) && !busy && !uploads &&
          (inDraw() || document.body.dataset.page === 'workflows')) scan();
      else if (reload) needsScan = true;
      if (reload && inDraw() && by('history').open) history();
    } catch(e) {
      if (session === epoch && onlineCheck === current) { connected = false; display(e.message); }
    } finally {
      if (onlineCheck === current) {
        onlineCheck = null;
        by('reconnect').disabled = false;
        if (onConsole() || !connected) display();
      }
    }
  }
  function pause() {
    epoch++; revision++; imageRevision++;
    paused = true; connected = false; busy = false;
    onlineCheck = metricsCheck = null; connectionError = '';
    clearTimeout(timer); display();
  }
  async function resume() {
    if (onlineCheck || controlBusy) return;
    paused = false;
    connectionError = '';
    await refresh();
  }
  bind('toggle', () => connected ? pause() : resume());
  bind('reconnect', resume);
  bind('forget', async () => {
    if (!await uiConfirm((connected ? '会撤销此手机的配对。' : '电脑离线，只会移除本机记录。请在电脑端撤销配对。')+
      '电脑上的任务和作品会保留。', {title:'解除与电脑的配对？', confirmText:'解除配对', danger:true})) return;
    if (connected) {
      try { await api('unpair', {}); }
      catch(e) {
        if (!await uiConfirm('电脑未确认解除配对。请稍后在电脑端撤销。',{title:'仅清除手机记录？', confirmText:'清除',danger:true})) return;
      }
    }
    if (window.AndroidBridge?.clearStudioRemoteToken && !window.AndroidBridge.clearStudioRemoteToken()) {
      throw Error('未能清除手机记录，请重试');
    }
    pause();
    auth = null; status = {}; paused = false; name = ''; spec = null;
    job = ''; remember(jobKey,''); controls.clear(); drafts.clear();show('pending',false);
    list = []; gallery = []; imageData = ''; by('picture').removeAttribute('src');
    for (const id of ['flow','main','params','list','models','loras','rescan-results','scan-results']) by(id).replaceChildren();
    by('history').open = by('manage').open = false;
    by('hint').textContent = ''; by('progress-text').textContent = ''; show('progress',false);
    by('host').value = ''; by('code').value = ''; show('result',false);
    explain('已清除手机配对记录。'); display(); jump();
  });
  by('history').ontoggle = () => { if (by('history').open) history(); };
  // The console never receives a token or resolves a computer address itself.
  async function control(action, session) {
    if (session !== epoch || !connected || !onConsole() || controlBusy) throw Error('当前电脑连接已变化，请刷新后再试');
    const power = ['restart','shutdown','cancel'].includes(action);
    if (!power && !['start','stop','free'].includes(action)) throw Error('无效的控制指令');
    if (power ? !status.power : !status.control) throw Error('请先在电脑端允许此操作');
    if (action !== 'cancel' && (status.shutting || job || issuing || uploads || status.queue)) throw Error('电脑当前有任务，请稍后再试');
    if (action === 'stop' && !status.managed) throw Error('只能停止由绘图台启动的服务');
    if (action === 'free' && !metrics?.canFree) throw Error('当前无法清理显存');
    onlineCheck = null; controlBusy = true; display();
    try {
      const result = await api(power?'power':'service',{action},26000);
      if (session !== epoch) return;
      if (power) {status.shutting = !!result.shutting;status.powerAction=result.powerAction;}
      else if (typeof result.online === 'boolean') {
        if (result.online !== status.online) needsScan = true;
        status = {...status,...result};
      }
    } finally {
      controlBusy = false; display();
      if (session === epoch) refresh();
    }
  }

  const fieldNames = {
    positive:'正向提示词', negative:'负向提示词', image:'参考图', model:'模型',
    width:'宽度', height:'高度', steps:'采样步数', cfg:'引导强度 CFG', denoise:'重绘幅度',
    batch_size:'数量', sampler_name:'采样器', scheduler:'调度器', seed:'种子',
    strength_clip:'CLIP 权重', strength_model:'模型权重', strength:'权重', strengthTwo:'第二权重',
    lora_name:'LoRA 模型', lora:'LoRA 模型', on:'启用'
  };
  const fieldTitle = f => fieldNames[f.role === 'lora' ? f.name.split('.').pop() : f.role] || f.name;
  const draftId=()=>['remote',auth.fingerprint,name];
  function draftNote(message='') {
    show('draft',!!message); by('stamp').textContent=message;
  }
  function saveDraft() {
    if (auth && spec && name) draftNote(StudioDrafts.saveFlow(draftId(),spec.fields,Object.fromEntries(drafts.get(name)||[])));
  }
  bind('drop',async()=>{
    const old=spec;
    if (!old || !await uiConfirm('将恢复当前工作流的默认参数和提示词。',{title:'清除草稿？',confirmText:'清除',danger:true}) || old!==spec) return;
    const message=StudioDrafts.write(draftId(),{});
    if (message) return notify(message);
    drafts.delete(name); remember(modelKey(),''); draftNote(); renderFields(); runState();
  });
  const mark = (id, value) => {
    if (!drafts.has(name)) drafts.set(name, new Map());
    if (drafts.get(name).get(id)===value) return;
    drafts.get(name).set(id,value);
    saveDraft();
  };
  const first = role => controls.get(spec?.fields.find(f => f.role === role)?.id);
  function setField(ctrl, value) {
    if (!ctrl) return;
    ctrl.input.value = value; ctrl.input.dispatchEvent(new Event('input',{bubbles:true}));
  }
  async function scan(force=false) {
    if (!connected || busy || uploads) return;
    needsScan = false;
    const rev = ++revision;
    busy = true; runState(); by('hint').textContent = '正在扫描电脑工作流…';
    try {
      const {flows,metadataWarning} = await api(force?'flows?refresh=1':'flows',undefined,55000);
      if (force && metadataWarning) notify(metadataWarning);
      if (rev !== revision) return;
      by('flow').replaceChildren(...flows.map(n => new Option(n,n)));
      const preferred = name || load('sl_flow_' + auth.fingerprint);
      if (!flows.length) {
        name = ''; spec = null; renderFields();
        throw Error('未找到工作流，请在电脑端设置目录。');
      }
      if (preferred && !flows.includes(preferred)) {
        const placeholder = new Option('请选择工作流','');
        placeholder.disabled = true;
        by('flow').add(placeholder,0); by('flow').value = '';
        name = ''; spec = null; renderFields();
        throw Error('找不到上次选择的工作流，请重新选择。');
      }
      by('flow').value = preferred || flows[0];
      await selectFlow(by('flow').value);
    } catch (e) { if (rev === revision) { by('hint').textContent = e.message; spec = null; renderFields(); } }
    finally { if (rev === revision) { busy = false; runState(); } }
  }
  bind('reload', ()=>scan(true));
  by('flow').onchange = () => selectFlow(by('flow').value);
  async function selectFlow(next) {
    const rev = ++revision;
    busy = true; spec = null; name = next; draftNote();
    renderFields(); runState(); by('hint').textContent = '正在读取节点和模型…';
    try {
      const schema = await api('flow?name='+encodeURIComponent(next), undefined,55000);
      if (rev !== revision) return;
      spec = schema;
      const saved=StudioDrafts.flow(draftId(),spec.fields);
      if (!drafts.has(name)) drafts.set(name,new Map(Object.entries(saved.values)));
      draftNote(saved.stamp);
      remember('sl_flow_'+auth.fingerprint,name);
      renderFields();
      const notes = [...(spec.warnings || [])];
      if (schema.metadataWarning) notes.unshift(schema.metadataWarning);
      if (saved.skipped.length) {
        const msg='工作流已变化，请核对：'+[...new Set(saved.skipped)].join('、');
        notes.unshift(msg); notify(msg);
      }
      if (spec.missing?.length) notes.unshift('电脑缺少节点：'+spec.missing.join('、'));
      by('hint').textContent = notes.length ? notes.join('\n') :
        spec.fields.length+' 项参数 · '+spec.fields.filter(f=>f.role==='lora').length+' 项 LoRA 设置';
    } catch(e) { if (rev === revision) by('hint').textContent = e.message; }
    finally { if (rev === revision) { busy = false; runState(); } }
  }
  function renderFields() {
    controls.clear();
    for (const id of ['main','params','models','loras']) by(id).replaceChildren();
    show('prompttools',false);
    if (!spec) return;
    const groups = new Map();
    for (const f of spec.fields) {
      const key = ['positive','negative','image'].includes(f.role) ? 'main' :
        f.role === 'model' ? 'models' : f.role === 'lora' ? 'LoRA' : f.role ? '生成参数' : '其他节点';
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(f);
    }
    show('prompttools', spec.fields.some(f=>f.role==='positive'));
    show('editor',groups.has('main'));
    show('adjust',groups.has('生成参数') || groups.has('其他节点'));
    const models = savedModels();
    for (const key of ['models','LoRA','main','生成参数','其他节点']) {
      const fields = groups.get(key);
      if (!fields) continue;
      const fold = !['main','models'].includes(key);
      const area = fold ? el('details', null, 'card') : by(key);
      if (fold) {
        area.append(el('summary',key + ' · '+fields.length));
        by(key === 'LoRA' ? 'loras' : 'params').append(area);
      }
      const grid = el('div',null,'sl-fields');
      area.append(grid);
      for (const f of fields) {
        const label = el('label');
        const prompt = f.role === 'positive' || f.role === 'negative';
        const number = ['int','float'].includes(f.type);
        const isChoice = f.type === 'choice' && f.role !== 'image';
        const remembered = isChoice && f.role==='model' && typeof models[f.id] === 'string';
        const value = drafts.get(name)?.get(f.id) ?? (remembered ? models[f.id] : f.value);
        const input = el(prompt?'textarea':isChoice?'select':'input');
        const row = el('div', null, 'sl-fname');
        row.append(el('span',fieldTitle(f) + (f.role === 'model' && !isChoice ? ' · 只读' : '')), el('small','#'+f.node+' '+f.title));
        label.append(row);
        input.setAttribute('aria-label',fieldTitle(f)+' #'+f.node);
        if (prompt) input.id = 'sl-prompt-'+controls.size;
        if (!number || f.role === 'seed') label.className = 'sl-full';
        if (isChoice) {
          for (const item of f.options) input.add(new Option(String(item), String(item)));
          if (!f.options.some(o=>String(o)===String(value))) input.add(new Option('需重新选择 · '+String(value),value),0);
        } else if (prompt) {
          input.rows = f.role === 'positive'?4:2; input.maxLength = 65535;
          input.placeholder = '输入'+fieldTitle(f); input.spellcheck = false;
        } else if (number) {
          input.type = 'number'; input.step = f.type === 'int' ? '1':'any';
          for (const attr of ['min','max']) if (Number.isFinite(f[attr])) input[attr] = f[attr];
        } else if (f.type === 'bool') {
          input.type = 'checkbox'; input.checked = !!value;
        } else {
          input.type = 'text'; input.readOnly = true;
          input.title = '请在电脑端编辑此字段';
        }
        if (input.type !== 'checkbox') input.value = String(value ?? '');
        input.oninput = () => {
          mark(f.id, f.type === 'bool'?input.checked:input.value);
          if (f.role === 'model') updateSelection();
        };
        if (isChoice) input.onchange = input.oninput;
        controls.set(f.id,{f,input});
        label.append(input); grid.append(label);
        if (f.role === 'seed') {
          const b=el('button','随机种子','btn'); b.type='button';
          b.onclick=()=>{
            const low = Math.max(0, f.min ?? 0), high = Math.min(0xffffffff, f.max ?? 0xffffffff);
            setField({input}, low + Math.floor(Math.random() * (high-low+1)));
          };
          label.append(b);
        }
        if (f.role === 'image') {
          const file = el('input'); file.type='file'; file.accept='image/png,image/jpeg,image/webp';
          const note = el('small','选择后上传到电脑，限 12 MB');
          file.onchange = () => upload(file, note, input, revision);
          label.append(file,note);
        }
      }
    }
    if (!groups.has('models')) by('models').append(el('small','此工作流使用预设模型，没有可切换的模型节点。'));
  }
  const modelKey = () => 'sl_models_' + auth.fingerprint + ':' + name;
  function savedModels() {
    try { return JSON.parse(load(modelKey())) || {}; } catch (_) { return {}; }
  }
  function rememberModels() {
    const selected = {};
    for (const {f,input} of controls.values()) {
      if (f.role === 'model' && f.type === 'choice') selected[f.id] = input.value;
    }
    remember(modelKey(), JSON.stringify(selected));
  }
  function dataUrl(blob) {
    return new Promise((resolve,reject)=>{
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(Error('图片读取失败'));
      reader.readAsDataURL(blob);
    });
  }
  async function upload(input, note, target, revisionAtPick) {
    const file = input.files[0]; if (!file) return;
    uploads++; input.disabled=true; runState(); note.textContent='上传中…';
    try {
      if (file.size > 12 * 1024 * 1024) throw Error('参考图不能超过 12 MB');
      const data = await dataUrl(file);
      if (revisionAtPick !== revision) return;
      const response = await api('upload',{data},65000);
      if (revisionAtPick === revision) {
        setField({input:target},response.name); note.textContent='已上传 · '+file.name;
      }
    } catch(e) { note.textContent=e.message; notify(e.message); }
    finally { input.value=''; input.disabled=false; uploads--; runState(); }
  }

  async function transfer(fromApi) {
    const p = first('positive'), n = first('negative');
    if (!p || S.generating || window.COMFY_GENERATION_LOCK === 'draw') return;
    const src = $('posBox'), neg = $('negBox');
    if (fromApi && !src.value.trim() && !neg.value.trim()) { notify('在线 API 还没有提示词'); return; }
    const target = fromApi ? p.input : src;
    const targetNeg = n && (fromApi ? n.input : neg);
    if ((target.value.trim() || targetNeg?.value.trim()) && !await uiConfirm('将替换目标页面的正向和对应的负向提示词。', {
      title:fromApi ? '带入在线 API 提示词？' : '发送至在线 API？',confirmText:'替换'
    })) return;
    if (p !== first('positive')) return;
    if (fromApi) {
      setField(p,src.value); if (n && neg.value.trim()) setField(n,neg.value);
      notify('已带入在线 API 提示词');
    } else {
      setBackend('api');
      if (!isApiMode()) return;
      setField({input:src},p.input.value); if (n?.input.value.trim()) setField({input:neg},n.input.value);
      updateCounts(); revealDrawEditor();
    }
  }
  bind('read',()=>transfer(true)); bind('write',()=>transfer(false));
  function updateSelection() {
    const model = first('model')?.input.value;
    by('current').textContent = name || '选择电脑工作流';
    by('summary').textContent = [model,auth?.host].filter(Boolean).join(' · ');
  }
  function drawState() {
    const ready = !!auth && !!spec;
    show('pick',ready); show('empty',!ready && !job);
    show('draw',ready || !!job); show('history',!!auth);
    show('service-help',ready && connected && !status.online);
    show('fix',!!auth && (!connected || !!spec?.missing?.length));
    by('fix').querySelector('span').textContent = connected ? '缺少工作流节点' : '电脑已断开';
    show('editor',ready && !!by('main').childElementCount);
    show('adjust',ready && !!by('params').childElementCount);
    if (ready) updateSelection();
    else {
      by('empty-title').textContent = !auth ? '使用电脑上的模型' : busy ? '正在读取电脑工作流…' :
        !connected ? '电脑尚未连接' : '选择工作流';
      by('empty-text').textContent = !auth ? '配对电脑，选好工作流和模型后，就能在这里输入提示词并生成图片。' :
        by('hint').textContent || by('device').textContent || '可在「模型工作流」中检查连接和可用的模型。';
      by('setup').textContent = !auth ? '连接电脑' : '前往模型工作流';
    }
    by('use').disabled = !ready || !connected || busy || !!uploads || !!spec?.missing?.length || issuing;
    by('use').textContent = job ? '查看绘图任务' : '使用此工作流';
  }
  bind('adjust',()=>{
    const fold = by('params').querySelector('details');
    if (fold) { fold.open=true; fold.scrollIntoView({block:'start'}); }
  });
  bind('pick',()=>StudioLink.open());
  bind('fix',()=>StudioLink.open());
  bind('setup',()=>StudioLink.open());
  bind('open-console',()=>showPage('console'));
  bind('use',()=>{
    if (by('use').disabled) return;
    if (!job) buildValues();
    setBackend('studio');
    if (S.backend !== 'studio') return;
    rememberModels();
    showPage('draw'); jump();
  });
  function buildValues() {
    const data = {};
    for (const {f,input} of controls.values()) {
      const numeric = f.type === 'int' || f.type === 'float';
      const value = numeric ? input.valueAsNumber : f.type === 'bool' ? input.checked : input.value;
      if (f.type === 'int' && !Number.isSafeInteger(value) && !drafts.get(name)?.has(f.id)) continue;
      const choices = f.type==='choice' && f.role !== 'image';
      const choice = choices && f.options.find(o=>String(o) === value);
      if ((numeric && (!Number.isFinite(value) || f.type==='int' && !Number.isSafeInteger(value) ||
        value<f.min || value>f.max)) || (choices && choice===undefined)) {
        const details = input.closest('details'); if (details) details.open = true;
        const page = input.closest('.page');
        if (page && !page.classList.contains('active')) {
          if (page.id==='page-draw') { setBackend('studio'); if (S.backend==='studio') showPage('draw'); }
          else showPage('workflows');
        }
        input.scrollIntoView({block:'center'}); input.focus(); throw Error('请检查'+fieldTitle(f)+'的数值或选项');
      }
      if (input.readOnly && f.role!=='image') continue;
      data[f.id] = choices ? choice : value;
    }
    return data;
  }
  function runState() {
    drawState();
    by('flow').disabled = by('reload').disabled = !connected || busy || !!uploads || !!job || issuing;
    for (const {f,input} of controls.values()) {
      if (['model','lora'].includes(f.role)) input.disabled = by('flow').disabled;
    }
    const button = by('run');
    button.disabled = !connected || issuing || (!job && (!spec || !status.online || busy || !!uploads || !!spec.missing?.length));
    button.textContent = job ? '取消任务' : '生成图片';
    button.classList.toggle('primary',!job);
    button.classList.toggle('danger',!!job);
    by('update').disabled = !connected;
    show('progress-text',!!job || issuing || busy || !!uploads || (connected && !!status.online && !spec?.missing?.length));
    if (job || issuing) return;
    by('progress-text').textContent = uploads ? '上传参考图中' : busy ? '读取工作流中' :
      !connected ? '请重新连接' : !status.online ? '服务未启动' : !spec ? '请选择工作流' :
      spec.missing?.length ? '缺少节点' : '准备就绪';
  }
  bind('run', async () => {
    if (!inDraw() || by('run').disabled || issuing) return;
    const session = epoch;
    issuing=true; runState();
    try {
      if (job) {
        const id = job;
        ++jobVersion; by('progress-text').textContent='取消中…';
        try { await api('cancel',{id},25000); }
        finally { ++jobVersion; if (job === id) poll(); }
      } else {
        const values = buildValues();
        rememberModels();
        by('progress-text').textContent = '正在提交…';
        const result = await api('generate',{name,values},100000);
        if (session !== epoch) return;
        job = result.id; remember(jobKey,job);
        by('progress-text').textContent = '已加入队列';
        show('result',false); poll();
      }
    } finally { issuing=false; runState(); }
  });
  async function poll() {
    if (!job || !connected || checking) return;
    clearTimeout(timer); checking=true;
    const id = job, session = epoch, version=jobVersion;
    try {
      const entry = await api('job?id='+encodeURIComponent(id));
      if (job!==id || session!==epoch || version!==jobVersion || issuing) return;
      if (['done','cancelled','error'].includes(entry.state)) {
        job=''; remember(jobKey,''); show('progress',false);
        if (entry.state==='done') {
          if (entry.images?.length) {
            await displayJob(entry,true);
            if (inDraw() && !document.hidden) jump();
            notify('远程绘图完成');
          } else notify('任务结束，未找到输出图片');
        } else if (entry.recoverable) { notify(entry.error || '暂时无法跟踪，请重新关联'); pendingTasks().catch(()=>{}); }
        else notify(entry.error || (entry.state==='error'?'电脑生成失败':'任务已取消'));
        refresh();
      } else {
        const p = Number(entry.progress || 0);
        show('progress',true);
        if (p>0) by('progress').value = p; else by('progress').removeAttribute('value');
        by('progress-text').textContent = entry.state==='cancelling'?'取消中…':entry.state==='queued' ? '等待执行' : p ? '生成中 · '+Math.floor(100*p)+'%' : '正在生成…';
      }
    } catch(e) {
      if (session!==epoch || version!==jobVersion) return;
      if (!job) notify('读取结果失败，可从「电脑作品」重试：'+e.message);
      else if (/没有找到此任务|无效任务编号/.test(e.message)) {
        job=''; remember(jobKey,''); show('progress',false); notify(e.message);
      } else by('progress-text').textContent = '连接中断，正在重试';
    } finally {
      checking=false; runState();
      if (job && connected && !document.hidden) timer=setTimeout(poll,1350);
    }
  }
  async function pendingTasks() {
    const session=epoch, {items=[]}=await api('jobs');
    if (job || issuing || epoch!==session) return;
    show('pending',!!items.length);
    by('pending').replaceChildren(...items.map(j=>{
      const row=el('div',null,'sl-row'),b=el('button',j.recoverable?'重新跟踪':'查看进度','btn');
      row.append(el('small',j.name+' · '+(j.error||'未完成')),b);
      b.onclick=async()=>{
        if (job || issuing || epoch!==session) return;
        issuing=true;runState();
        try {
          if (j.recoverable) await api('recover',{id:j.id});
          if (epoch!==session) return;
          job=j.id; remember(jobKey,job);show('pending',false);poll();
        } catch(e) { notify(e.message); }
        finally { issuing=false;runState(); }
      };
      return row;
    }));
  }
  async function history(append=false) {
    if (!connected) return;
    by('update').disabled=true;
    try {
      const request=++historySeq;
      const data=await api('history?limit=15&summary=1'+(append?'&cursor='+encodeURIComponent(cursor):''),undefined,30000);
      if (request!==historySeq) return;
      cursor=data.nextCursor || '';
      if (append) { list.push(...(data.items||[])); more();return; }
      list=data.items || []; shown=0;
      by('list').replaceChildren();
      if (!list.length) by('list').textContent='还没有远程作品';
      more();
    } catch(e) { notify(e.message); }
    finally { by('update').disabled=!connected; }
  }
  function more() {
    for (const entry of list.slice(shown,shown+15)) {
      const row = el('div',null,'sl-entry');
      const open = el('button',null,'btn');
      open.append(el('b',entry.name),el('small',new Date(entry.time).toLocaleString()+' · '+entry.images.length+' 张'));
      open.onclick=()=>displayJob(entry,false).then(()=>{ if (inDraw()) jump(); }).catch(e=>notify(e.message));
      const reuse=el('button','复用','btn');
      reuse.onclick=async()=>{
        if (busy || uploads || job || issuing) { notify('请先等待当前任务结束'); return; }
        if (!Array.from(by('flow').options).some(o=>o.value===entry.name)) { notify('请先重新扫描电脑工作流'); return; }
        if (!await uiConfirm('会替换此工作流在手机上编辑的参数。',{title:'复用这次的参数？', confirmText:'复用'})) return;
        const detail=entry.values?entry:await api('job?id='+encodeURIComponent(entry.id));
        drafts.set(entry.name,new Map(Object.entries(detail.values || {})));
        by('flow').value=entry.name; await selectFlow(entry.name);
        if (spec) saveDraft();
        by('history').open = false; show('result',false); if (inDraw()) jump();
      };
      row.append(open,reuse); by('list').append(row); shown++;
    }
    show('more',shown<list.length || !!cursor);
  }
  bind('update',history); bind('more',()=>shown<list.length?more():history(true));
  const filenameOf=img=>'Studio_'+img.url.split('/').pop();
  function localImage(filename) {
    try { return window.AndroidBridge?.getCachedImageUrl?.(filename) || ''; } catch { return ''; }
  }
  function historyItem(filename) {
    return S.history.find(it=>it.filename===filename);
  }
  function coverage() {
    const counts=gallery.reduce((a,{img})=>{
      const key=filenameOf(img);
      if (localImage(key)) a.cached++;
      if (historyItem(key)?.albumSaved) a.saved++;
      return a;
    },{cached:0,saved:0});
    by('coverage').textContent='电脑 '+gallery.length+' 张 · 手机缓存 '+counts.cached+' · 已存相册 '+counts.saved+
      (!connected?' · 离线，缺图需重连':'');
    show('group',gallery.length>1);
    by('cache-all').disabled=batching || counts.cached===gallery.length;
    by('save-all').disabled=batching || counts.saved===gallery.length;
  }
  async function displayJob(entry) {
    const session=epoch, seq=++imageRevision;
    if (!entry.values && entry.id) entry=await api('job?id='+encodeURIComponent(entry.id));
    if (session!==epoch || seq!==imageRevision) return;
    gallery = entry.images.map(img=>({img,entry}));
    await displayImage(0);
  }
  async function readImage(row) {
    const {img}=row, filename=filenameOf(img),session=epoch;
    if (!/^\/output\/[A-Za-z0-9_-]+\.(png|jpe?g|webp)$/i.test(img.url)) throw Error('无效的输出图片路径');
    const local=localImage(filename);
    let data=local || getApiMemoryImage(filename);
    if (!data) {
      if (!connected) throw Error('此图尚未缓存，请重新连接电脑');
      data=await dataUrl(await request(img.url,undefined,auth,65000));
      if (!/^data:image\/(png|jpeg|webp);base64,/.test(data)) throw Error('图片格式不受支持');
    }
    const probe=new Image();
    await new Promise((resolve,reject)=>{
      probe.onload=resolve;probe.onerror=()=>reject(Error('图片解码失败，请重新取回'));
      probe.src=data;
    });
    if (session!==epoch) throw Error('连接已切换');
    return {filename,data,w:probe.naturalWidth,h:probe.naturalHeight,local:!!local};
  }
  function cacheResult(row,result) {
    const {filename,data,w,h,local}=result,{entry}=row;
    let item=historyItem(filename);
    if (local && item?.cached && item.studioJob) return;
    const cached=local || cacheHistoryImage(filename,data,true);
    if (!cached) rememberApiMemoryImage(filename,data);
    else if (getApiMemoryImage(filename)) {
      delete API_STATE.ephemeral[filename];
      API_STATE.ephemeralOrder=API_STATE.ephemeralOrder.filter(k=>k!==filename);
    }
    if (!item) {
      const meta=role=>{
        const f=entry.name===name && spec?.fields.find(field=>field.role===role);
        return f ? entry.values?.[f.id] ?? f.value : null;
      };
      const prompt=meta('positive');
      item={filename,w,h,ts:entry.time||Date.now(),backend:'studio',model:entry.name,studioSource:auth?.fingerprint,
        seed:Number(meta('seed'))||0,studioJob:entry.id,groupSize:entry.images.length,
        prompt:prompt==null?null:{pos:prompt,neg:meta('negative')||'',backend:'studio',w,h}};
      S.history.unshift(item);
    }
    Object.assign(item,{cached,studioJob:entry.id,studioSource:auth?.fingerprint,groupSize:entry.images.length});
    if (!persistHistory()) notify('手机历史保存失败，仍可在电脑作品中查看');
  }
  async function displayImage(index) {
    if (index<0 || index>=gallery.length) return;
    const row=gallery[index],seq=++imageRevision;
    idx=index;show('result',true);coverage();
    show('prev',gallery.length>1);show('next',gallery.length>1);
    by('size').textContent='正在读取…';
    const picture=by('picture');
    imageData='';picture.removeAttribute('src');by('save').disabled=true;
    by('prev').disabled=!index;by('next').disabled=index+1>=gallery.length;
    try {
      const result=await readImage(row);
      if (seq!==imageRevision) return;
      const {data,w,h}=result;
      picture.src=data;imageData=result;
      by('size').textContent=(gallery.length>1?(idx+1)+' / '+gallery.length+' · ':'')+w+' × '+h;
      by('save').disabled=batching;
      cacheResult(row,result);coverage();
    } catch(e) {
      if (seq===imageRevision) by('size').textContent='读取失败';
      throw e;
    }
  }
  const callbacks=new Map(), previousSave=window.onSaveResult;
  window.onSaveResult=(ok,msg,file)=>{
    const cb=callbacks.get(file);
    if (cb) {callbacks.delete(file);cb(ok,msg);}
    else previousSave?.(ok,msg,file);
  };
  function saveResult({filename,data,w,h}) {
    const file='Studio_'+Date.now()+'_'+filename.slice(-16);
    if (!window.AndroidBridge?.saveImage) {
      const a=el('a');a.href=data;a.download=file;a.click();
      return Promise.resolve();
    }
    return new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>{callbacks.delete(file);reject(Error('未确认保存结果，请检查相册'));},60000);
      callbacks.set(file,(ok,msg)=>{
        clearTimeout(timeout);
        if (!ok) {reject(Error(msg||'保存失败'));return;}
        const item=historyItem(filename);
        if (item) {item.albumSaved=true;persistHistory();}
        coverage();resolve();
      });
      try { window.AndroidBridge.saveImage(data,file,0,w,h); }
      catch(e) { clearTimeout(timeout);callbacks.delete(file);reject(e); }
    });
  }
  async function batch(save) {
    if (batching) return;
    const group=gallery,session=epoch;
    if (save && !await uiConfirm('只保存尚未确认存入相册的图片。',{title:'批量保存到相册？',confirmText:'保存'})) return;
    if (session!==epoch || group!==gallery || batching) return;
    batching=true;coverage();by('save').disabled=true;
    let errors=0;
    try {
      for (const row of group) {
        if (session!==epoch || group!==gallery) break;
        const key=filenameOf(row.img);
        if (save?historyItem(key)?.albumSaved:localImage(key)) continue;
        try {
          const result=await readImage(row);
          if (session!==epoch || group!==gallery) break;
          cacheResult(row,result);coverage();
          if (save) await saveResult(result);
          else if (!historyItem(key)?.cached) {notify('缓存空间不足，已暂停。可直接保存到相册。');break;}
        } catch(e) { errors++; if (!connected || /未确认/.test(e.message)) break; }
      }
      if (errors) notify('部分图片未完成，可再次补存');
    } finally {batching=false;by('save').disabled=!imageData;coverage();}
  }
  bind('prev',()=>displayImage(idx-1));bind('next',()=>displayImage(idx+1));
  bind('dismiss',()=>show('result',false));
  bind('cache-all',()=>batch(false));bind('save-all',()=>batch(true));
  bind('save',async()=>{
    if (!imageData || batching) return;
    by('save').disabled=true;
    try {await saveResult(imageData);} finally {by('save').disabled=!imageData || batching;}
  });
  for (const button of document.querySelectorAll('[data-pc-page]')) {
    button.onclick = () => {
      const page = button.dataset.pcPage;
      if (page === document.body.dataset.page) jump();
      else showPage(page);
    };
  }
  const StudioLink = window.StudioLink = {
    async fetchGroup(item) {
      if (!connected || !auth || item.studioSource!==auth.fingerprint) return notify('请先连上当时出图的电脑');
      try {
        const result=await api('job?id='+encodeURIComponent(item.studioJob));
        if (!result.images?.length) return notify('电脑未找到这组图片');
        this.goDraw();
        if (inDraw()) { await displayJob(result);jump(); }
      } catch(e) {notify(e.message);}
    },
    open() { showPage('workflows'); jump(); },
    manage() { this.open(); if (auth) by('manage').open = true; },
    goDraw() { setBackend('studio'); if (S.backend==='studio') { showPage('draw'); jump(); } },
    control, reconnect:resume,
    pcPage() { return lastPcPage; },
    computerMode() {
      return (S.backend === 'comfy' || load('comfydraw_pc_mode') === 'comfy') ? 'comfy' : 'studio';
    },
    promptBox(isNeg) { return first(isNeg ? 'negative' : 'positive')?.input || null; },
    capturePrompts() {
      for (const role of ['positive','negative']) {
        const c = first(role);
        if (c && (c.input.value !== String(c.f.value ?? '') || drafts.get(name)?.has(c.f.id))) mark(c.f.id,c.input.value);
      }
    },
    enterDraw() {
      display();
      if (inDraw()) refresh();
    },
    pageChanged(page, prev) {
      if (page === 'workflows' || page === 'console') lastPcPage = page;
      if (page === 'workflows' || page === 'console' || S.backend === 'studio') {
        display();
        if (visible()) refresh();
      } else if (['console','workflows'].includes(prev) && page !== 'chat') {
        if (isApiMode()) updateApiHeader();
        else if (S.host) checkConn();
        else updateConn(false,'未设置地址');
      }
    }
  };
  if (window.parent !== window && location.protocol !== 'file:') {
    $('drawModes').hidden=true;
    window.addEventListener('message',e=>{
      if (e.source !== window.parent || e.origin !== location.origin || e.data?.type !== 'page') return;
      const page = e.data.page === 'lab' ? 'artists' : e.data.page;
      if (['draw','tags','artists','chat','history','settings'].includes(page)) showPage(page);
    });
    const send = el('button','发送提示词到 Studio 工作流','btn');
    send.type = 'button'; send.className += ' sl-send-studio';
    send.onclick = () => {
      try {
        if (window.parent.location.origin !== location.origin || typeof window.parent.usePrompt !== 'function') return;
        const positive = getActiveTextBox(false)?.value;
        if (!positive?.trim()) { notify('请先填写正向提示词'); return; }
        window.parent.usePrompt(positive,getActiveTextBox(true)?.value || '');
      } catch (_) { notify('无法连接主工作流窗口'); }
    };
    $('drawDock').after(send);
  }
  restore(); display();
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden) return;
    if (visible()) refresh();
    if (job && connected) poll();
  });
  setInterval(()=>{ if (visible() && auth && !paused && !controlBusy) refresh(); },5000);
})();



