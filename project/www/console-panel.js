/* The phone console is a view of the paired Studio session, not a second client. */
'use strict';
let ccSession = null, ccHoldTimer = null;
const ccEl = id => document.getElementById(id);
const ccSet = (id, value) => { ccEl(id).textContent = value; };
const ccNumber = value => Number.isFinite(value) && value >= 0;
const ccPercent = value => ccNumber(value) ? Math.min(100, Math.round(value)) + '%' : '—';
const ccTemp = value => ccNumber(value) ? '温度 ' + Math.round(value) + ' °C' : '温度 —';
const ccGB = value => (value / 1073741824).toFixed(1);
function ccInit() {
  ccShowTab('control');
  document.addEventListener('visibilitychange', ccCancelHold);
  window.addEventListener('blur', ccCancelHold);
}
function ccHandlePageChange(name, prev) {
  if (prev === 'console') ccCancelHold();
}
function ccShowTab(tab) {
  ccCancelHold();
  const power = tab === 'power';
  ccEl('ccViewPower').hidden = !power;
  ccEl('ccViewControl').hidden = power;
  for (const button of document.querySelectorAll('[data-cc-tab]')) {
    const on = button.dataset.ccTab === tab;
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
  }
  ccEl('page-console').scrollTop = 0;
}
function ccRefreshAll() {
  if (!ccSession?.host) return StudioLink.open();
  const button = ccEl('ccRefreshBtn');
  button.classList.remove('spin');
  requestAnimationFrame(() => button.classList.add('spin'));
  return StudioLink.reconnect();
}
function ccProcesses(data, message) {
  const box = ccEl('ccProcList'), rows = data?.processes || [];
  ccSet('ccVramTag', data ? rows.length+' 项' : '—');
  box.replaceChildren();
  if (!rows.length) {
    const empty = document.createElement('div');
    empty.className = 'cc-empty-row';
    empty.textContent = message || (data ? '当前没有可显示的 GPU 进程' : '正在读取硬件监控…');
    box.append(empty);
    return;
  }
  for (const item of rows) {
    const row = document.createElement('div'), name = document.createElement('span');
    const size = document.createElement('span');
    row.className = 'cc-proc';
    name.className = 'cc-proc-name';
    name.textContent = (item.name || '进程') + (item.pid ? ' · ' + item.pid : '');
    size.textContent = ccNumber(item.bytes) ? Math.round(item.bytes / 1048576)+' MB' : '—';
    row.append(name,size); box.append(row);
  }
}

let ccClock,ccPlanId;
function ccPlan(plan) {
  if (ccPlanId===plan) return;
  ccPlanId=plan;
  clearInterval(ccClock);
  const label=ccEl('ccPending').querySelector('strong');
  if (!plan) {label.textContent='已安排关机或重启';return;}
  const end=Date.now()+plan.remaining*1000;
  const tick=()=>{
    const secs=Math.ceil((end-Date.now())/1000);
    label.textContent=(plan.unverified?'待核实 · ':'')+(plan.action==='restart'?'重启':'关机')+
      (secs>0?' · 约 '+secs+' 秒':' · 请检查电脑状态');
  };
  tick();ccClock=setInterval(tick,1000);
}
function ccRenderSession(session) {
  const old = ccSession;
  ccSession = session;
  const {host,connected,paused,busy,checking,error,status:s,occupied,metrics:m,metricsError} = session;
  if (!host || !connected || old?.epoch !== session.epoch) ccCancelHold();
  ccEl('ccOnboarding').hidden = !!host;
  ccEl('ccDashboard').hidden = !host;
  const state = !host ? '未配对' : connected ? '已连接' : paused ? '已断开' : checking ? '连接中' : '离线';
  ccSet('ccSavedBadge',state);
  ccSet('ccManage',host ? '管理连接' : '配对电脑');
  ccSet('ccSettingsInfo',host ? host+' · 模型工作流和控制台共用此连接。' :
    '手机与电脑连同一 Wi-Fi 或热点，配对一次即可使用电脑绘图和控制台。');
  ccSet('ccHost',host);
  ccSet('ccPageState',state);
  ccEl('ccPageState').className = 'cc-status-pill ' + (connected ? 'on' : 'off');
  ccEl('ccRefreshBtn').disabled = busy || checking;
  ccEl('ccReconnect').hidden = connected || !host;
  ccEl('ccReconnectBtn').disabled = busy || checking;
  ccSet('ccError', checking ? '正在连接电脑…' : error || '连接已断开。换热点后可点上方地址重新扫描。');
  const queued = Number(s.queue || 0);
  const locked = occupied || queued > 0 || !!s.shutting;
  const allow = connected && !busy && !locked;
  ccEl('ccStart').disabled = !allow || !s.control || !!s.online || !!s.managed;
  ccEl('ccStop').disabled = !allow || !s.control || !s.managed;
  ccEl('ccFree').disabled = !allow || !s.control || !s.online || !m?.canFree;
  const powerBlocked = !allow || !s.power;
  ccEl('ccShutdownBtn').disabled = ccEl('ccRebootBtn').disabled = powerBlocked;
  if (powerBlocked) ccCancelHold();
  ccEl('ccPending').hidden = !s.shutting;
  ccPlan(s.shutting?s.powerAction:null);
  ccEl('ccCancelPower').disabled = !connected || busy || !s.shutting || !s.power;
  ccSet('ccPowerTag', !connected ? '未连接' : s.power ? '已授权' : '未授权');
  ccSet('ccPowerHint', !connected ? '请先重新连接电脑' :
    !s.power ? '请在电脑端「连接手机」中开启「允许远程关机和重启」。' :
    s.shutting ? '如需撤销，请点上方「取消电源操作」。' :
    locked ? '有任务进行中，结束后可操作。' : '');
  const service = !connected ? '未连接' : s.online ? '运行中' : s.managed ? '正在启动' : '未启动';
  ccSet('ccAiVal', service);
  ccSet('ccAiTag', connected ? '队列 ' + queued : '队列 —');
  ccSet('ccAiSub', !connected ? '等待连接电脑' :
    !s.control ? '请在电脑端允许远程启停 ComfyUI' :
    locked ? '任务或电源操作结束后可管理服务' :
    s.online && !s.managed ? '由外部程序启动，请在电脑端停止' : '由电脑绘图台管理');
  ccEl('ccServiceDot').className = 'cc-service-dot ' + (!connected ? '' : s.online ? 'on' : 'off');
  ccSet('ccModeVal',service);
  ccSet('ccQueueVal',connected ? queued+' 项' : '—');
  const t = m?.uptime;
  ccSet('ccUptimeVal',ccNumber(t) ? Math.floor(t/3600)+' 小时 '+Math.floor(t/60%60)+' 分钟' : '—');
  ccSet('ccGpuVal',ccPercent(m?.gpu));
  ccSet('ccTempVal',ccTemp(m?.gpuTemp));
  ccSet('ccCpuVal',ccPercent(m?.cpu));
  ccSet('ccCpuTempVal',ccTemp(m?.cpuTemp));
  const total = m?.vram || s.vram;
  const free = m?.vram ? m.free : s.free;
  const valid = total > 0 && ccNumber(free) && free <= total;
  const pct = valid ? Math.round((total-free)*100/total) : 0;
  ccSet('ccMemVal',valid ? ccGB(total-free)+' / '+ccGB(total)+' GB' : '—');
  ccSet('ccFreeVal',valid ? '可用 '+ccGB(free)+' GB' : '');
  ccSet('ccDevice',m?.device || s.device || '');
  ccEl('ccMemBar').style.width = pct+'%';
  ccEl('ccMemBar').className = 'cc-meter-fill ' + (pct >= 95 ? 'danger' : pct >= 85 ? 'warn' : '');
  if (old?.metrics !== m || old?.metricsError !== metricsError || old?.connected !== connected)
    ccProcesses(m,connected ? metricsError : '电脑未连接');
}

async function ccAct(action) {
  const session = ccSession;
  const id = {start:'ccStart',stop:'ccStop',free:'ccFree',shutdown:'ccShutdownBtn',
    restart:'ccRebootBtn',cancel:'ccCancelPower'}[action];
  if (!id || ccEl(id).disabled || !session?.connected) return;
  const power = action === 'shutdown' || action === 'restart';
  const title = {stop:'停止绘图服务',free:'清理显存',shutdown:'关闭电脑',restart:'重启电脑'}[action];
  if (title) {
    const tip = power ? '电脑将在 60 秒后执行，未保存的内容可能丢失。可在控制台取消。' :
      action === 'free' ? '仅卸载 ComfyUI 模型并释放缓存，下次绘图需要重新载入。' : '将停止这台电脑上由绘图台启动的 ComfyUI。';
    if (!await uiConfirm(session.host+'\n'+tip,{title:title+'？',confirmText:'确认'+title,danger:true})) return;
  }
  if (ccEl(id).disabled || ccSession.epoch !== session.epoch) return;
  try {
    await StudioLink.control(action,session.epoch);
    if (session.epoch !== ccSession.epoch) return;
    toast(({start:'正在启动服务',stop:'已停止服务',free:'已请求释放显存',cancel:'已取消电源操作'})[action] ||
      '已安排'+title+'，60 秒内可取消',2600);
    if (power) ccEl('page-console').scrollTop = 0;
  } catch (err) { toast(err.message || '操作失败',3200); }
}
function ccStartHold(event, action) {
  if (event.button !== 0 || ccHoldTimer || event.currentTarget.disabled) return;
  event.preventDefault();
  const off = action === 'off';
  const fill = ccEl(off ? 'ccHoldFill' : 'ccHoldFillReboot');
  const start = performance.now();
  ccHoldTimer = setInterval(() => {
    const pct = Math.min(100, (performance.now()-start)/20);
    fill.style.width = pct+'%';
    if (pct >= 100) {
      ccCancelHold();
      if (!document.hidden && document.body.dataset.page === 'console') ccAct(off ? 'shutdown' : 'restart');
    }
  },30);
}
function ccCancelHold() {
  if (!ccHoldTimer) return;
  clearInterval(ccHoldTimer); ccHoldTimer = null;
  for (const id of ['ccHoldFill','ccHoldFillReboot']) ccEl(id).style.width = '0%';
}
