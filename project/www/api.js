/* ============================================================
   绘图台 · 在线 API 后端（OpenAI 兼容 / NovelAI V5）
   ------------------------------------------------------------
   - 与原来的电脑 ComfyUI 后端并存，可在设置里随时切换
   - 只使用 OpenAI 兼容的 /models 与 /images/generations
   - API Key 通过 AndroidBridge 存入系统加密存储；浏览器调试时仅放会话存储
   - 不打印、不打包 API Key
   ============================================================ */

const API_DEFAULT_MODEL = 'nai-diffusion-5-full';
const API_TIMEOUT_MS = 210000;
const API_DEFAULT_NEGATIVE = 'lowres, bad anatomy, bad hands, extra fingers, extra limbs, text, watermark, signature, blurry, jpeg artifacts, worst quality, low quality';

// v8.0.0 starts with no remembered direct computer or legacy console target.
// Keep the separate Studio pairing token and user-edited prompt data intact.
try {
  const cleanMarker = 'comfydraw_clean_studio_v800';
  if (localStorage.getItem(cleanMarker) !== '1') {
    [
      'comfy_host', 'comfy_hosts',
      'comfy_console_host', 'comfy_console_hosts',
      'console_host', 'console_hosts',
      'comfydraw_backend',
      'comfydraw_llm_worldbooks_enabled_v1',
      'comfydraw_llm_worldbook_selection_v1'
    ].forEach(function (key) { localStorage.removeItem(key); });
    localStorage.setItem(cleanMarker, '1');
  }
} catch (e) { }

const API_FALLBACK_MODELS = [
  { id: 'nai-diffusion-5-full', label: '✨ NovelAI V5 Full · 较自由' },
  { id: 'nai-diffusion-5-curated', label: '🛡 NovelAI V5 Curated · 较保守' },
  { id: 'nai-diffusion-furry-3', label: '🐾 NovelAI Furry V3' },
];

const API_KNOWN_MODEL_LABELS = {
  'nai-diffusion-5-full': '✨ NovelAI V5 Full · 较自由',
  'nai-diffusion-5-curated': '🛡 NovelAI V5 Curated · 较保守',
  'nai-diffusion-furry-3': '🐾 NovelAI Furry V3',
  'gpt-image-2.6-flare': '🎨 GPT Image 2.6 Flare',
  'gpt-image-2.6-sunburst': '🎨 GPT Image 2.6 Sunburst',
  'Adobe-gpt-image-2.6-sunburst': '🎨 Adobe GPT Image 2.6 Sunburst',
  'Adobe-gpt-image-2.6-flare': '🎨 Adobe GPT Image 2.6 Flare',
  'Adobe-gpt-image-2.5-flare': '🎨 Adobe GPT Image 2.5 Flare',
  'Adobe-gpt-image-2.5-sunburst': '🎨 Adobe GPT Image 2.5 Sunburst',
  'seedream-5.5': '🌌 Seedream 5.5',
  'nano-banana-3': '🍌 Nano Banana 3',
  'gemini-nano-banana-2.1': '🍌 Gemini Nano Banana 2.1',
  'gemini-nano-banana-3': '🍌 Gemini Nano Banana 3',
  'gemini-3-pro-image-preview': '✨ Gemini 3 Pro Image',
  'gemini-3.1-flash-image-preview': '⚡ Gemini 3.1 Flash Image',
};

function apiStorageGet(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value === null || value === '' ? fallback : value;
  } catch (e) { return fallback; }
}

const API_STATE = {
  baseUrl: savedServiceBase('comfydraw_api_base', normalizeApiBase),
  model: apiStorageGet('comfydraw_api_model', API_DEFAULT_MODEL),
  key: '',
  hasStoredKey: false,
  vaultAvailable: false,
  models: API_FALLBACK_MODELS.slice(),
  balance: null,
  health: 'missing',        // missing | checking | ok | error
  error: '',
  lastBalanceError: '',
  abortCtrl: null,
  cancelReason: '',
  modelSeq: 0,
  balanceSeq: 0,
  catalogSeq: 0,
  ephemeral: Object.create(null),
  ephemeralOrder: [],
  reference: null, // { dataUrl, name, width, height, mime } 仅本次会话内存保存
};

function isApiMode() {
  return S.backend === 'api';
}

// Only use an explicit, validated address. Never fall back to a relative request.
function savedServiceBase(name, normalize) {
  const raw = apiStorageGet(name, '');
  if (!raw) return '';
  try { return normalize(raw); } catch (_) { return ''; }
}

// Keep each credential bound to the address it was saved for, even across
// restarts, independent storage failures and changes from another window.
function readServiceKey(base, load) {
  if (!base) return {};
  const stored = load();
  if (!stored.key) return {};
  // Older versions used plain key strings inside the vault/session.
  if (!stored.key.startsWith('{')) return {};
  try {
    const value = JSON.parse(stored.key);
    if (value.base === base && typeof value.key === 'string') {
      return { key: value.key, persistent: stored.persistent };
    }
  } catch (_) { }
  return {};
}

function apiProviderLabel() {
  return '在线 API';
}

function makeApiError(message, kind, extra) {
  const err = new Error(message || '在线 API 请求失败');
  err.kind = kind || 'unknown';
  if (extra) Object.keys(extra).forEach(function (k) { err[k] = extra[k]; });
  return err;
}

function redactApiText(text) {
  let out = String(text || '');
  const key = API_STATE.key;
  if (key && key.length >= 4) out = out.split(key).join('[已隐藏]');
  return out;
}

function sanitizeApiDetail(text) {
  return redactApiText(text)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 320);
}

/* ============================================================
   后端切换
   ============================================================ */

function updateApiHeader() {
  if (!isApiMode() || ['console','workflows','chat'].includes(document.body.dataset.page)) return;
  const el = $('conn');
  if (!el) return;
  if (!API_STATE.key) {
    el.textContent = API_STATE.baseUrl ? '在线 API · 待填 Key' : '在线 API · 待配置';
    el.className = 'conn off';
  } else if (API_STATE.health === 'checking') {
    el.textContent = '在线 API · 检查中…';
    el.className = 'conn busy';
  } else if (API_STATE.health === 'ok') {
    el.textContent = '在线 API · 已连接';
    el.className = 'conn on';
  } else if (API_STATE.health === 'image_error') {
    el.textContent = '在线 API · 取图失败';
    el.className = 'conn off';
  } else if (API_STATE.health === 'error') {
    el.textContent = '在线 API · 连接失败';
    el.className = 'conn off';
  } else {
    el.textContent = '在线 API · 已配置';
    el.className = 'conn busy';
  }
}

function setApiHealth(health, message) {
  API_STATE.health = health;
  API_STATE.error = message || '';
  if (isApiMode()) updateApiHeader();
  syncArtistLabAccountState();
}

function syncArtistLabAccountState() {
  if (typeof window.syncArtistLabAccount === 'function') { try { window.syncArtistLabAccount(); } catch (e) { } }
}

function applyBackendUi() {
  window.PromptDraft?.change();
  const api = isApiMode();
  document.body.classList.toggle('api-mode', api);
  const studio = S.backend === 'studio';
  document.body.classList.toggle('studio-mode',studio);
  for (const [id,active] of [['backendApiBtn',api],['backendStudioBtn',studio],['backendComfyBtn',S.backend === 'comfy'],
      ['drawModeApi',api],['drawModeRemote',!api]]) {
    const button = $(id);
    button.classList.toggle('on',active);
    button.setAttribute('aria-pressed',String(active));
  }
  $('backendComfyBtn').querySelector('b').textContent = S.backend === 'comfy' ? '已启用' : '启用';
  $('drawModeRemote').setAttribute('aria-controls',S.backend === 'comfy' ? 'drawStandard' : 'sl-remote');
  const switched = $('drawStandard').hidden !== studio;
  $('drawStandard').hidden = studio;
  $('sl-remote').hidden = !studio;
  if (switched && document.body.dataset.page === 'draw') {
    StudioMotion.enter($(studio ? 'sl-remote' : 'drawStandard'), studio ? 1 : -1);
  }
  $('sl-direct').hidden = S.backend !== 'comfy';
  $('sl-settings-link').hidden = !studio;
  if (studio) window.StudioLink?.enterDraw();
  const baseBox = $('apiBaseBox');
  if (baseBox && document.activeElement !== baseBox) baseBox.value = API_STATE.baseUrl;
  const providerTag = $('apiProviderTag');
  if (providerTag) providerTag.textContent = apiProviderLabel() + ' · OpenAI 兼容';
  updateApiSettingsIndicators();
  updateApiBalanceUi();
  if (api) updateApiHeader();
  if (typeof updateBrandContext === 'function') updateBrandContext();
  if (typeof updateDockSummary === 'function') updateDockSummary();
  syncArtistLabAccountState();
}

function setBackend(mode) {
  if (!['api','comfy','studio'].includes(mode)) return;
  const next = mode;
  if (S.generating || window.COMFY_GENERATION_LOCK === 'draw') {
    toast('正在生成，请先等待完成或点中断');
    return;
  }
  if (next === S.backend) {
    applyBackendUi();
    if (next === 'api' && API_STATE.key && !API_STATE.balance) refreshApiCatalog({ announce: false });
    return;
  }

  if (next !== 'api') window.NaiStudio?.disable();

  if (S.backend === 'comfy') S._dualBeforeApi = !!S.isDual;
  try {
    if (next !== 'api') localStorage.setItem('comfydraw_pc_mode',next);
    else if (S.backend === 'comfy') localStorage.setItem('comfydraw_pc_mode','comfy');
  } catch (_) { }
  if (typeof closePicker === 'function') closePicker();
  $('page-draw').scrollTop = 0;
  if (next !== 'comfy') {
    S.backend = next;
    if (S.isDual && typeof setDualMode === 'function') setDualMode(false);
    try { localStorage.setItem('comfydraw_backend', next); } catch (e) { }
    setStatus('');
    applyBackendUi();
    if (next === 'studio') return;
    if (API_STATE.key) {
      refreshApiCatalog({ announce: false });
    } else {
      setApiHealth('missing', '请填写 API Key');
      setApiSettingsMessage('请填写接口地址和 API Key，再点「保存并连接」。', '');
    }
    return;
  }

  // 从在线 API 切回原来的电脑 ComfyUI；原有地址、模型与历史都保留。
  S.backend = 'comfy';
  try { localStorage.setItem('comfydraw_backend', 'comfy'); } catch (e) { }
  if (typeof setDualMode === 'function') setDualMode(!!S._dualBeforeApi);
  applyBackendUi();
  if ($('hostBox')) $('hostBox').value = S.host || '';
  // 与旧版一致：即使电脑离线，也先载入 APK 内的本地工作流备用。
  loadWorkflows();
  if (S.host) {
    checkConn().then(function (ok) {
      if (ok && S.backend === 'comfy') {
        loadRemoteCatalog();
      }
    });
  } else {
    updateConn(false, '未设置地址');
  }
}

function initApiBackend() {
  const baseBox = $('apiBaseBox');
  if (baseBox) baseBox.value = API_STATE.baseUrl;

  const loaded = readServiceKey(API_STATE.baseUrl, loadApiSecret);
  API_STATE.key = loaded.key || '';
  API_STATE.hasStoredKey = !!loaded.persistent;
  API_STATE.vaultAvailable = !!(window.AndroidBridge &&
    typeof window.AndroidBridge.saveApiKey === 'function' &&
    typeof window.AndroidBridge.loadApiKey === 'function');

  renderApiModels();
  updateApiSettingsIndicators();
  applyBackendUi();
  apiSyncReferenceUi();

  if (isApiMode()) {
    if (API_STATE.key) {
      refreshApiCatalog({ announce: false });
    } else {
      setApiHealth('missing', '请填写 API Key');
    }
  }
  syncArtistLabAccountState();
}

/* ============================================================
   API Key 保管：Android Keystore 加密；网页调试仅会话级
   ============================================================ */

function loadApiSecret() {
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.loadApiKey === 'function') {
      const value = window.AndroidBridge.loadApiKey();
      if (typeof value === 'string' && value) return { key: value, persistent: true };
      return { key: '', persistent: false };
    }
  } catch (e) { }
  try {
    const value = sessionStorage.getItem('comfydraw_api_key_session') || '';
    return { key: value, persistent: false };
  } catch (e2) { return { key: '', persistent: false }; }
}

function saveApiSecret(value) {
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.saveApiKey === 'function') {
      if (window.AndroidBridge.saveApiKey(value)) return { ok: true, persistent: true };
    }
  } catch (e) { }
  try {
    sessionStorage.setItem('comfydraw_api_key_session', value);
    return { ok: true, persistent: false };
  } catch (e2) { return { ok: false, persistent: false }; }
}

function clearApiSecret() {
  let nativeOk = true;
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.clearApiKey === 'function') {
      nativeOk = !!window.AndroidBridge.clearApiKey();
    }
  } catch (e) { nativeOk = false; }
  try { sessionStorage.removeItem('comfydraw_api_key_session'); } catch (e2) { }
  return nativeOk;
}

function updateApiSettingsIndicators() {
  const keyBox = $('apiKeyBox');
  const state = $('apiKeyState');
  const badge = $('apiSavedBadge');
  const clearBtn = $('apiClearKeyBtn');
  const hasKey = !!API_STATE.key;

  if (keyBox) {
    keyBox.value = '';
    keyBox.placeholder = hasKey
      ? '已保存（地址不变时可留空）'
      : '粘贴 API Key（sk-...）';
  }
  if (state) {
    if (!hasKey) {
      state.textContent = 'Key 不会写进安装包，也不会写进本地历史；只保存在这台设备上。';
      state.className = 'api-help';
    } else if (API_STATE.hasStoredKey && API_STATE.vaultAvailable) {
      state.textContent = '已加密保存到 App 私有存储（Android Keystore / AES-GCM）。';
      state.className = 'api-help ok';
    } else {
      state.textContent = '当前仅在本次运行中有效；完全退出 App 后需要重新输入。';
      state.className = 'api-help warn';
    }
  }
  if (badge) {
    badge.textContent = hasKey ? (API_STATE.hasStoredKey ? '🔐 已安全保存' : '⏱ 仅本次有效') : '未配置';
    badge.className = 'api-badge ' + (hasKey ? (API_STATE.hasStoredKey ? 'ok' : 'warn') : '');
  }
  if (clearBtn) clearBtn.disabled = !hasKey;
}

function setApiSettingsMessage(text, kind) {
  const el = $('apiSettingsMsg');
  if (!el) return;
  el.textContent = text || '';
  el.className = 'api-message' + (kind ? ' ' + kind : '');
}

/* ============================================================
   URL、模型
   ============================================================ */

function normalizeApiBase(raw) {
  let value = String(raw || '').trim();
  if (!value) throw new Error('请填写 API Base URL');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = 'https://' + value;
  let url;
  try { url = new URL(value); } catch (e) { throw new Error('API Base URL 格式不正确'); }
  if (url.username || url.password) throw new Error('请不要把账号密码写进 API 地址');
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('API 地址只支持 http / https');

  const host = url.hostname.toLowerCase();
  const localHost = host === 'localhost' || host === '127.0.0.1' || host === '::1' ||
    host === '[::1]' || /^10\./.test(host) || /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (url.protocol === 'http:' && !localHost) {
    throw new Error('外部 API 必须使用 https，避免 API Key 在网络中明文传输');
  }

  url.search = '';
  url.hash = '';
  let path = url.pathname.replace(/\/+$/, '');
  path = path.replace(/\/images\/generations$/i, '');
  if (!path || path === '/') path = '/v1';
  url.pathname = path;
  return url.toString().replace(/\/+$/, '');
}

function deriveApiRoot(baseUrl) {
  const url = new URL(baseUrl);
  let path = url.pathname.replace(/\/+$/, '');
  if (/\/v1$/i.test(path)) path = path.replace(/\/v1$/i, '');
  return url.origin + (path || '');
}

function apiModelLabel(id) {
  if (API_KNOWN_MODEL_LABELS[id]) return API_KNOWN_MODEL_LABELS[id];
  if (/^nai-/i.test(id)) return '🎨 ' + id;
  return '🌐 ' + id;
}

function isNaiModel(id) {
  return /^nai-diffusion-/i.test(String(id || ''));
}

function selectedApiModel() {
  return API_STATE.model || API_DEFAULT_MODEL;
}

function persistApiModel() {
  try { localStorage.setItem('comfydraw_api_model', API_STATE.model); } catch (e) { }
}

function renderApiModels() {
  const sel = $('apiModelBox');
  if (!sel) return;
  if (!API_STATE.models.length) API_STATE.models = API_FALLBACK_MODELS.slice();
  sel.innerHTML = '';
  API_STATE.models.forEach(function (m) {
    const o = document.createElement('option');
    o.value = m.id;
    o.textContent = m.label || apiModelLabel(m.id);
    sel.appendChild(o);
  });
  let idx = API_STATE.models.findIndex(function (m) { return m.id === API_STATE.model; });
  if (idx < 0) idx = 0;
  sel.selectedIndex = idx;
  API_STATE.model = API_STATE.models[idx].id;
  persistApiModel();
  if (sel._syncLabel) sel._syncLabel();
  updateApiModelHint();
}

function onApiModelChange() {
  const sel = $('apiModelBox');
  if (!sel) return;
  API_STATE.model = sel.value || API_DEFAULT_MODEL;
  persistApiModel();
  updateApiModelHint();
  syncArtistLabAccountState();
}

function selectApiModel(id) {
  const sel = $('apiModelBox');
  if (!sel || !id) return;
  for (let i = 0; i < sel.options.length; i++) {
    if (sel.options[i].value === id) {
      sel.selectedIndex = i;
      API_STATE.model = id;
      persistApiModel();
      if (sel._syncLabel) sel._syncLabel();
      updateApiModelHint();
      syncArtistLabAccountState();
      return;
    }
  }
}

function updateApiModelHint() {
  const el = $('apiModelHint');
  if (!el) return;
  const id = selectedApiModel();
  if (isNaiModel(id)) {
    const count = Math.max(1, parseInt(S.batch, 10) || 1);
    const cost = (0.10 * count).toFixed(2);
    el.textContent = apiProviderLabel() + ' · OpenAI 兼容接口 · 参考价 ' + count + ' 张约 ¥' + cost +
      '（¥0.10/张）· 实际尺寸以返回图片为准';
  } else {
    el.textContent = 'OpenAI 兼容生图模型 · 价格与可用尺寸由服务商决定';
  }
  if (typeof updateDockSummary === 'function') updateDockSummary();
}

/* ============================================================
   网络层
   ============================================================ */

function apiAuthHeaders(extra) {
  if (!API_STATE.baseUrl || !API_STATE.key) throw makeApiError('请先配置在线 API 地址和 Key', 'auth');
  return Object.assign({
    'Authorization': 'Bearer ' + API_STATE.key,
    'Accept': 'application/json',
  }, extra || {});
}

function apiHttpError(status, data, text) {
  const errObj = data && data.error;
  const code = String((errObj && errObj.code) || (data && data.code) || '');
  let raw = '';
  if (errObj && typeof errObj === 'object') raw = errObj.message || errObj.type || '';
  else if (typeof errObj === 'string') raw = errObj;
  if (!raw && data && typeof data.message === 'string') raw = data.message;
  if (!raw && data && typeof data.msg === 'string') raw = data.msg;
  if (!raw) raw = text || '';
  const detail = sanitizeApiDetail(typeof raw === 'string' ? raw : JSON.stringify(raw));
  const low = [code, errObj?.param, errObj?.type, detail].join(' ').toLowerCase();

  if (status === 401 || status === 403 || /invalid.*api.?key|unauthori[sz]ed|forbidden/.test(low)) {
    return makeApiError('API Key 无效或没有权限（HTTP ' + status + '）', 'auth', { status: status });
  }
  if (status === 402 || /insufficient.*quota|insufficient_user_quota|余额不足|额度不足|quota.*exhaust/.test(low)) {
    return makeApiError('账户余额不足，请先到服务商处充值' + (detail ? '（' + detail + '）' : ''), 'quota', { status: status, code: code });
  }
  if (status === 429 || /rate.?limit|too many requests/.test(low)) {
    return makeApiError('请求太频繁或服务商限流，请稍后再试', 'rate', { status: status });
  }
  if (status >= 500) {
    return makeApiError('服务商暂时不可用（HTTP ' + status + '）', 'server', { status: status });
  }
  if ((status === 400 || status === 422) && /negative[_ -]?prompt|负[面向](?:提示)?词/.test(low)) {
    const reason = /too[_ ]long|too many|max(?:imum)?[_ ]?(?:len|tokens|characters)|exceed|at most|长度|过长|超限/.test(low)
      ? '负向词超出长度限制'
      : /unsupported|not supported|not permitted|not allowed|unrecognized|unknown|unexpected|extra_forbidden|不支持|未知字段/.test(low)
      ? '当前接口不支持负向词字段' : '负向词格式或内容不符合接口要求';
    return makeApiError(reason + (detail ? '：' + detail : ''), 'negative_prompt', {status});
  }
  return makeApiError(detail ? ('请求失败（HTTP ' + status + '）：' + detail) : ('请求失败（HTTP ' + status + '）'), 'http', { status: status, code: code });
}

async function apiHttp(url, options) {
  options = options || {};
  const timeoutMs = options.timeoutMs || 25000;
  const ctl = new AbortController();
  let timedOut = false;
  const external = options.signal || null;
  const relayAbort = function () { try { ctl.abort(); } catch (e) { } };
  if (external) {
    if (external.aborted) relayAbort();
    else external.addEventListener('abort', relayAbort, { once: true });
  }
  const timer = setTimeout(function () { timedOut = true; relayAbort(); }, timeoutMs);
  const cleanup = function () {
    clearTimeout(timer);
    if (external) external.removeEventListener('abort', relayAbort);
  };

  let response;
  try {
    response = await fetch(url, {
      method: options.method || 'GET',
      headers: options.headers || {},
      body: options.body,
      cache: 'no-store',
      credentials: 'omit',
      signal: ctl.signal,
    });
  } catch (e) {
    cleanup();
    if (external && external.aborted) {
      const isTimeout = API_STATE.cancelReason === 'timeout';
      throw makeApiError(isTimeout ? '等待在线生成超时，请稍后重试' : '已取消本次在线请求', isTimeout ? 'timeout' : 'cancelled');
    }
    if (timedOut) throw makeApiError('请求超时，请检查网络后重试', 'timeout');
    throw makeApiError('网络请求失败：请检查手机网络和 API 地址', 'network');
  }

  let text = '';
  try { text = await response.text(); }
  catch (e) { cleanup(); throw makeApiError('读取服务商响应失败', 'network'); }
  cleanup();

  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch (e2) { data = null; }
  }
  if (!response.ok) throw apiHttpError(response.status, data, text);
  return { status: response.status, data: data, text: text };
}

async function fetchApiModels() {
  const seq = ++API_STATE.modelSeq;
  const result = await apiHttp(API_STATE.baseUrl + '/models', {
    headers: apiAuthHeaders(),
    timeoutMs: 25000,
  });
  const data = result.data;
  let rawList = [];
  if (data && Array.isArray(data.data)) rawList = data.data;
  else if (data && Array.isArray(data.models)) rawList = data.models;
  const ids = [];
  rawList.forEach(function (item) {
    const id = typeof item === 'string' ? item : (item && (item.id || item.name));
    if (id && !ids.includes(id)) ids.push(String(id));
  });
  if (!ids.length) throw makeApiError('模型列表为空或格式不兼容', 'protocol');

  const models = [];
  ['nai-diffusion-5-full', 'nai-diffusion-5-curated', 'nai-diffusion-furry-3'].forEach(function (id) {
    if (ids.includes(id)) models.push({ id: id, label: apiModelLabel(id) });
  });
  ids.slice().sort(function (a, b) { return a.localeCompare(b); }).forEach(function (id) {
    if (!models.some(function (m) { return m.id === id; })) models.push({ id: id, label: apiModelLabel(id) });
  });

  if (seq !== API_STATE.modelSeq) return models;
  API_STATE.models = models;
  if (!models.some(function (m) { return m.id === API_STATE.model; })) {
    const preferred = models.find(function (m) { return m.id === API_DEFAULT_MODEL; });
    API_STATE.model = preferred ? preferred.id : models[0].id;
    persistApiModel();
  }
  renderApiModels();
  if (typeof window.syncArtistLabOptions === 'function') { try { window.syncArtistLabOptions(); } catch (e) { } }
  return models;
}

/* ============================================================
   真实余额（New API 站点接口）
   ============================================================ */

function formatApiMoney(value, symbol) {
  const n = Number(value);
  const safe = Number.isFinite(n) ? n : 0;
  let text;
  try {
    text = safe.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  } catch (e) { text = safe.toFixed(2); }
  return (symbol || '¥') + text;
}

function formatApiClock(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function updateApiBalanceUi() {
  const avail = $('apiBalanceAvail');
  const detail = $('apiBalanceDetail');
  const extra = $('apiBalanceExtra');
  const source = $('apiBalanceSource');
  const mini = $('apiBalanceMiniText');
  if (source) source.textContent = apiProviderLabel() + ' · 账户余额';

  if (!API_STATE.key) {
    if (avail) avail.textContent = '¥ —';
    if (detail) detail.textContent = '填写并保存 API Key 后自动读取余额';
    if (extra) extra.textContent = '生成一张通常约 ¥0.10；实际以服务商账单为准';
    if (mini) mini.textContent = '填写 API Key 后可查看余额';
    return;
  }
  const b = API_STATE.balance;
  if (!b) {
    const checking = API_STATE.health === 'checking';
    if (avail) avail.textContent = '¥ —';
    if (detail) detail.textContent = checking ? '正在读取账户额度…' : (API_STATE.lastBalanceError || '余额接口暂不可用');
    if (extra) extra.textContent = API_STATE.lastBalanceError ? '' : '接口返回的真实账户额度';
    if (mini) mini.textContent = checking ? '正在读取余额…' : '余额暂不可用';
    return;
  }

  const sym = b.symbol || '¥';
  if (avail) avail.textContent = formatApiMoney(b.available, sym);
  if (detail) {
    detail.textContent = '可用 ' + formatApiMoney(b.available, sym) +
      '  ·  已用 ' + formatApiMoney(b.used, sym) +
      '  ·  合计 ' + formatApiMoney(b.total, sym);
  }
  if (extra) {
    let text = '';
    if (b.imagesLeft !== null && b.imagesLeft !== undefined) {
      text = '约可再生成 ' + b.imagesLeft + ' 张 · 最近扣费单价 ' + formatApiMoney(b.unitPrice, sym);
    } else {
      text = '最近暂无扣费记录，暂不能估算还可生成张数';
    }
    if (b.checkedAt) text += ' · ' + formatApiClock(b.checkedAt) + ' 更新';
    extra.textContent = text;
  }
  if (mini) {
    let text = '余额 ' + formatApiMoney(b.available, sym);
    if (b.imagesLeft !== null && b.imagesLeft !== undefined) text += ' · 约可生成 ' + b.imagesLeft + ' 张';
    mini.textContent = text;
  }
}

async function refreshApiBalance() {
  if (!API_STATE.key) throw makeApiError('请先填写 API Key', 'auth');
  const seq = ++API_STATE.balanceSeq;
  const root = deriveApiRoot(API_STATE.baseUrl);
  const usageUrl = root + '/api/usage/token';
  const statusUrl = root + '/api/status';
  const logUrl = root + '/api/log/token?p=0&size=1';
  const auth = apiAuthHeaders();

  const jobs = await Promise.allSettled([
    apiHttp(usageUrl, { headers: auth, timeoutMs: 18000 }),
    apiHttp(statusUrl, { headers: { 'Accept': 'application/json' }, timeoutMs: 10000 }),
    apiHttp(logUrl, { headers: auth, timeoutMs: 15000 }),
  ]);

  try {
    if (jobs[0].status !== 'fulfilled') throw jobs[0].reason;
    const usage = jobs[0].value.data;
    if (!usage || usage.code === false) {
      const msg = sanitizeApiDetail((usage && (usage.message || usage.msg)) || '额度接口返回失败');
      throw makeApiError('读取余额失败：' + msg, 'protocol');
    }

    let quotaPerUnit = 500000; // 默认换算；/api/status 有 CORS 时自动校正
    let exchangeRate = 1;
    let currency = 'CNY';
    if (jobs[1].status === 'fulfilled' && jobs[1].value.data) {
      const st = jobs[1].value.data.data || jobs[1].value.data;
      const q = Number(st.quota_per_unit);
      const r = Number(st.usd_exchange_rate);
      if (Number.isFinite(q) && q > 0) quotaPerUnit = q;
      if (Number.isFinite(r) && r > 0) exchangeRate = r;
      if (typeof st.quota_display_type === 'string' && st.quota_display_type) currency = st.quota_display_type.toUpperCase();
    }
    const symbol = currency === 'USD' ? '$' : (currency === 'CNY' || currency === 'RMB' ? '¥' : currency + ' ');
    const userQuota = usage.data && usage.data.user_quota;
    if (!userQuota || !Number.isFinite(Number(userQuota.total_available)) || !Number.isFinite(Number(userQuota.total_used))) {
      throw makeApiError('余额接口格式不兼容（缺少 user_quota）', 'protocol');
    }
    const factor = exchangeRate / quotaPerUnit;
    const available = Math.max(0, Number(userQuota.total_available) * factor);
    const used = Math.max(0, Number(userQuota.total_used) * factor);

    let lastQuota = 0;
    if (jobs[2].status === 'fulfilled' && jobs[2].value.data) {
      const ld = jobs[2].value.data.data;
      const logs = Array.isArray(ld) ? ld : (ld && Array.isArray(ld.items) ? ld.items : []);
      lastQuota = Number(logs[0] && logs[0].quota) || 0;
    }
    let unitPrice = lastQuota > 0 ? lastQuota * factor : 0;
    if (!unitPrice && isNaiModel(selectedApiModel())) unitPrice = 0.1;
    const imagesLeft = unitPrice > 0 ? Math.floor((available + 1e-9) / unitPrice) : null;

    const balance = {
      available: available,
      used: used,
      total: available + used,
      unitPrice: unitPrice,
      imagesLeft: imagesLeft,
      unit: currency,
      symbol: symbol,
      quotaPerUnit: quotaPerUnit,
      checkedAt: Date.now(),
    };
    if (seq !== API_STATE.balanceSeq) return balance;
    API_STATE.balance = balance;
    API_STATE.lastBalanceError = '';
    updateApiBalanceUi();
    if (typeof window.syncArtistLabAccount === 'function') { try { window.syncArtistLabAccount(); } catch (e) { } }
    return balance;
  } catch (e) {
    if (seq === API_STATE.balanceSeq) {
      API_STATE.lastBalanceError = e && e.message ? e.message : '余额接口暂不可用';
      API_STATE.balance = null;
      updateApiBalanceUi();
      syncArtistLabAccountState();
    }
    throw e;
  }
}

function setApiBusy(busy) {
  const btn = $('apiRefreshBtn');
  if (!btn) return;
  btn.disabled = !!busy;
  btn.textContent = busy ? '正在验证…' : '🔄 刷新模型与余额';
}

async function refreshApiCatalog(options) {
  options = options || {};
  if (!API_STATE.key) {
    setApiHealth('missing', '请填写 API Key');
    setApiSettingsMessage('请填写接口地址和 API Key，再点「保存并连接」。', '');
    return false;
  }
  const seq = ++API_STATE.catalogSeq;
  setApiHealth('checking', '');
  setApiBusy(true);
  setApiSettingsMessage('正在验证 API Key，并读取模型列表与账户余额…', '');
  updateApiBalanceUi();

  const results = await Promise.allSettled([fetchApiModels(), refreshApiBalance()]);
  if (seq !== API_STATE.catalogSeq) return false;
  setApiBusy(false);
  if (!isApiMode() && drawingSetup?.mode !== 'api') return false;

  const modelsOk = results[0].status === 'fulfilled';
  const balanceOk = results[1].status === 'fulfilled';
  if (!modelsOk && !balanceOk) {
    const errors = results.filter(function (r) { return r.status === 'rejected'; }).map(function (r) { return r.reason || {}; });
    const primary = errors.find(function (e) { return e.kind === 'auth'; }) ||
      errors.find(function (e) { return e.kind === 'network' || e.kind === 'timeout'; }) || errors[0] || {};
    const msg = primary.message || '无法连接在线 API';
    setApiHealth('error', msg);
    setApiSettingsMessage('❌ ' + msg, 'error');
    if (options.announce) toast('在线 API 连接失败：' + msg, 4000);
    return false;
  }

  setApiHealth('ok', '');
  let msg = '✅ 已连接 ' + apiProviderLabel();
  let kind = 'success';
  if (modelsOk) msg += ' · 可用模型 ' + API_STATE.models.length + ' 个';
  else msg += ' · 模型列表不可用，保留内置 NAI 模型';
  if (balanceOk && API_STATE.balance) {
    msg += ' · 余额 ' + formatApiMoney(API_STATE.balance.available, API_STATE.balance.symbol);
  } else if (!balanceOk) {
    kind = 'warn';
    const reason = results[1].reason && results[1].reason.message ? results[1].reason.message : '接口不兼容';
    msg += '；余额暂不可用（' + reason + '）';
  }
  if (!modelsOk) kind = 'warn';
  setApiSettingsMessage(msg, kind);
  if (options.announce) toast(kind === 'warn' ? '已连接，部分账户信息不可用' : '✅ 在线 API 连接成功', 2600);
  return true;
}

async function refreshApiAccount() {
  if (S.generating) { toast('正在生成，请稍候'); return; }
  if (!API_STATE.key) {
    toast('请先填写并保存 API Key');
    $('apiKeyBox') && $('apiKeyBox').focus();
    return;
  }
  await refreshApiCatalog({ announce: true });
  syncArtistLabAccountState();
}

function generationOwnerBusy() { return !!window.COMFY_GENERATION_LOCK; }

function refreshApiBalanceManual() {
  if (S.generating || generationOwnerBusy()) { toast('正在生成，请稍候'); return; }
  refreshApiAccount();
}

async function refreshApiBalanceAfterGeneration() {
  if (!API_STATE.key || !isApiMode()) return;
  try { await refreshApiBalance(); } catch (e) { }
}

/* ============================================================
   设置保存 / 清除
   ============================================================ */

// Show the relevant connection card without losing the current drawing or
// changing the selected backend just to configure online artist trials.
let drawingSetup = null;
function openDrawingSetup(page = 'draw', mode = 'api') {
  drawingSetup = {page, mode};
  showPage('settings');
  jumpSettings('draw');
  const card = $(mode === 'api' ? 'apiSettings' : 'comfySettings');
  if (mode === 'api') card.classList.remove('api-only');
  const input = mode === 'api' ? $(API_STATE.baseUrl ? 'apiKeyBox' : 'apiBaseBox') : $('hostBox');
  requestAnimationFrame(() => {
    if (document.body.dataset.page !== 'settings') return;
    card?.scrollIntoView({block:'start'});
    input?.focus({preventScroll:true});
  });
}

function finishDrawingSetup(mode) {
  updateDockSummary();
  if (drawingSetup?.mode === mode && document.body.dataset.page === 'settings' &&
      $('page-settings').dataset.section === 'draw') {
    showPage(drawingSetup.page);
  }
}

function leaveDrawingSetup() {
  drawingSetup = null;
  $('apiSettings')?.classList.add('api-only');
}

async function saveApiSettings() {
  if (S.generating) { toast('正在生成，请稍候'); return; }
  const baseRaw = $('apiBaseBox') ? $('apiBaseBox').value : API_STATE.baseUrl;
  let base;
  try { base = normalizeApiBase(baseRaw); }
  catch (e) { toast(e.message, 3000); setApiSettingsMessage('❌ ' + e.message, 'error'); return; }

  const inputKey = $('apiKeyBox') ? $('apiKeyBox').value.replace(/\s+/g, '') : '';
  if (!inputKey && API_STATE.key && base !== API_STATE.baseUrl) {
    setApiSettingsMessage('接口地址已变更，请重新输入对应的 API Key。', 'warn');
    $('apiKeyBox')?.focus();
    return;
  }
  if (!inputKey && !API_STATE.key) {
    toast('请粘贴 API Key');
    $('apiKeyBox') && $('apiKeyBox').focus();
    return;
  }

  if (inputKey) {
    const saved = saveApiSecret(JSON.stringify({ base, key: inputKey }));
    if (!saved.ok) {
      toast('API Key 保存失败，请重试', 3000);
      setApiSettingsMessage('❌ 系统安全存储暂时不可用，Key 没有保存', 'error');
      return;
    }
    API_STATE.key = inputKey;
    API_STATE.hasStoredKey = !!saved.persistent;
  }
  API_STATE.baseUrl = base;
  try {
    localStorage.setItem('comfydraw_api_base', base);
    localStorage.setItem('comfydraw_api_model', API_STATE.model);
  } catch (e) { }
  if ($('apiBaseBox')) $('apiBaseBox').value = base;
  if ($('apiKeyBox')) $('apiKeyBox').value = '';
  API_STATE.balance = null;
  API_STATE.lastBalanceError = '';
  updateApiSettingsIndicators();
  syncArtistLabAccountState();
  updateDockSummary();
  if (await refreshApiCatalog({ announce: true })) finishDrawingSetup('api');
}

async function clearApiSettingsKey() {
  if (S.generating) { toast('正在生成，请稍候'); return; }
  if (!API_STATE.key) return;
  const ok = await uiConfirm('模型选择、API 地址和历史图片都会保留，只是下次使用在线生图时需要重新输入 Key。', {
    title: '移除在线绘图 API Key？', confirmText: '移除 Key', danger: true, tone: 'danger',
  });
  if (!ok) return;
  clearApiSecret();
  API_STATE.key = '';
  API_STATE.hasStoredKey = false;
  API_STATE.balance = null;
  API_STATE.lastBalanceError = '';
  API_STATE.catalogSeq++;
  API_STATE.modelSeq++;
  API_STATE.balanceSeq++;
  setApiBusy(false);
  setApiHealth('missing', '请填写 API Key');
  setApiSettingsMessage('已移除 API Key。', '');
  if ($('apiKeyBox')) $('apiKeyBox').value = '';
  updateApiSettingsIndicators();
  updateApiBalanceUi();
  syncArtistLabAccountState();
  updateDockSummary();
  toast('已移除 API Key');
}

/* ============================================================
   在线生图
   ============================================================ */

function detectApiImageMime(raw) {
  if (raw.startsWith('/9j/')) return 'image/jpeg';
  if (raw.startsWith('UklGR')) return 'image/webp';
  if (raw.startsWith('R0lGOD')) return 'image/gif';
  if (raw.startsWith('iVBOR')) return 'image/png';
  return 'image/png';
}

function apiFileExtension(mime) {
  if (mime === 'image/jpeg') return '.jpg';
  if (mime === 'image/webp') return '.webp';
  if (mime === 'image/gif') return '.gif';
  return '.png';
}

function makeApiFilename(mime) {
  const d = new Date();
  const pad = function (n, len) { return String(n).padStart(len || 2, '0'); };
  const stamp = d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '_' +
    pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  const rand = Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0');
  return 'api_' + stamp + '_' + rand + apiFileExtension(mime);
}

function inspectApiImage(dataUrl, signal) {
  return new Promise(resolve => {
    if (typeof Image === 'undefined' || signal?.aborted) return resolve(null);
    const img = new Image();
    const failed = () => finish(null);
    const finish = value => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', failed);
      img.onload = img.onerror = null;
      if (!value) img.removeAttribute('src');
      resolve(value);
    };
    const timer = setTimeout(failed, 30000);
    signal?.addEventListener('abort', failed, {once:true});
    img.onload = async () => {
      try {
        if (img.decode) await img.decode();
        if (!img.naturalWidth || !img.naturalHeight) return failed();
        finish({width: img.naturalWidth, height: img.naturalHeight});
      } catch (_) { failed(); }
    };
    img.onerror = failed;
    img.referrerPolicy = 'no-referrer';
    img.src = dataUrl;
  });
}

function extractApiImage(data) {
  if (!data || typeof data !== 'object') throw makeApiError('服务商返回的内容不是 JSON', 'protocol');
  let item = null;
  if (Array.isArray(data.data) && data.data.length) item = data.data[0];
  else if (Array.isArray(data.images) && data.images.length) {
    const first = data.images[0];
    item = typeof first === 'string' ? { b64_json: first } : first;
  }
  if (!item) {
    const msg = sanitizeApiDetail((data.error && data.error.message) || data.message || '');
    throw makeApiError('服务商没有返回图片' + (msg ? '：' + msg : ''), 'protocol');
  }
  let raw = item.b64_json || item.b64 || item.base64 || item.image;
  if (raw && typeof raw === 'string') {
    raw = raw.trim();
    if (raw.startsWith('data:image/')) {
      const m = raw.match(/^data:(image\/[a-z0-9.+-]+);base64,/i);
      if (!m) throw makeApiError('服务商返回的图片数据无效', 'protocol');
      return { cacheSource: raw, mime: m[1].toLowerCase(), revisedPrompt: item.revised_prompt || '' };
    }
    raw = raw.replace(/\s+/g, '');
    const mime = detectApiImageMime(raw);
    return { cacheSource: 'data:' + mime + ';base64,' + raw, mime: mime, revisedPrompt: item.revised_prompt || '' };
  }
  if (item.url && typeof item.url === 'string') {
    let url = item.url;
    if (!/^(https?:|data:image\/)/i.test(url)) {
      try { url = new URL(url, API_STATE.baseUrl).toString(); } catch (e) { }
    }
    if (/^https?:\/\//i.test(url)) return { cacheSource: url, mime: 'image/png', revisedPrompt: item.revised_prompt || '' };
    if (/^data:image\//i.test(url)) {
      const m = url.match(/^data:(image\/[a-z0-9.+-]+);base64,/i);
      return { cacheSource: url, mime: m ? m[1].toLowerCase() : 'image/png', revisedPrompt: item.revised_prompt || '' };
    }
  }
  throw makeApiError('服务商返回格式不兼容：既没有 b64_json，也没有可用的图片 URL', 'protocol');
}

function apiReadFileAsDataUrl(file) {
  return new Promise(function (resolve, reject) { const r = new FileReader(); r.onload = function () { resolve(String(r.result || '')); }; r.onerror = function () { reject(new Error('读取参考图失败')); }; r.readAsDataURL(file); });
}
function apiPrepareReference(dataUrl) {
  return new Promise(function (resolve, reject) {
    const img = new Image();
    img.onload = function () {
      const w = img.naturalWidth, h = img.naturalHeight, scale = Math.min(1, 1280 / Math.max(w, h));
      const cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
      const c = document.createElement('canvas'); c.width = cw; c.height = ch; const ctx = c.getContext('2d'); if (!ctx) { reject(new Error('当前设备无法处理参考图')); return; }
      ctx.drawImage(img, 0, 0, cw, ch);
      try { resolve({ dataUrl: c.toDataURL('image/jpeg', 0.9), width: cw, height: ch, mime: 'image/jpeg' }); } catch (e) { reject(new Error('参考图压缩失败')); }
    };
    img.onerror = function () { reject(new Error('无法解码参考图，请换成 JPG / PNG / WebP')); }; img.src = dataUrl;
  });
}
function apiSyncReferenceUi() {
  const on = !!($('apiImg2ImgEnabled') && $('apiImg2ImgEnabled').checked);
  const card = $('apiImg2ImgCard');
  if (card) {
    card.classList.toggle('off', !on);
    $('apiImg2ImgBody').inert = !on;
  }
  const ref = API_STATE.reference;
  if ($('apiReferencePreview')) $('apiReferencePreview').style.display = ref ? 'flex' : 'none';
  if ($('apiReferencePickBtn')) $('apiReferencePickBtn').style.display = ref ? 'none' : 'flex';
  if (ref) { if ($('apiReferenceImg')) $('apiReferenceImg').src = ref.dataUrl; if ($('apiReferenceName')) $('apiReferenceName').textContent = ref.name || '参考图'; if ($('apiReferenceDims')) $('apiReferenceDims').textContent = ref.width + ' × ' + ref.height + ' · 已生成 JPEG 内存副本'; }
  const slider = $('apiImg2ImgStrength'); if ($('apiStrengthValue') && slider) $('apiStrengthValue').textContent = Number(slider.value).toFixed(2);
  if ($('apiStrengthRow')) $('apiStrengthRow').style.display = ref ? 'block' : 'none';
}
function apiPickReference() {
  if (S.generating) { toast('正在生成，请稍后再换参考图'); return; }
  const input = $('apiReferenceInput'); if (input) { input.value = ''; input.click(); }
}
async function apiPickReferenceChange(input) {
  const file = input && input.files && input.files[0]; if (!file) return;
  if (!/^image\//i.test(file.type || '')) { toast('请选择 JPG / PNG / WebP 图片'); return; }
  if (file.size > 25 * 1024 * 1024) { toast('参考图源文件请小于 25 MB', 2600); return; }
  try {
    const raw = await apiReadFileAsDataUrl(file); const prepared = await apiPrepareReference(raw);
    API_STATE.reference = { dataUrl: prepared.dataUrl, name: String(file.name || '参考图').slice(0, 100), width: prepared.width, height: prepared.height, mime: prepared.mime };
    if ($('apiImg2ImgEnabled')) $('apiImg2ImgEnabled').checked = true;
    apiSyncReferenceUi(); toast('已载入参考图，可调整强度后生成', 2200);
  } catch (e) { toast(e.message || '参考图处理失败', 3000); }
}
function apiClearReference() {
  if (S.generating) { toast('正在生成，请稍后再移除参考图'); return; }
  API_STATE.reference = null; if ($('apiReferenceInput')) $('apiReferenceInput').value = ''; apiSyncReferenceUi();
}
function apiDataUrlToBlob(dataUrl) {
  const parts = String(dataUrl || '').split(','); if (parts.length !== 2) throw makeApiError('参考图数据无效，请重新选择', 'local');
  const mime = (parts[0].match(/^data:([^;]+);base64$/) || [])[1] || 'image/jpeg';
  const bin = atob(parts[1]); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

async function decodeApiResult(extracted, signal, negativeOmitted) {
  const actual = await inspectApiImage(extracted.cacheSource, signal);
  if (signal?.aborted) throw makeApiError('已取消等待图片', 'cancelled');
  if (!actual) {
    const remote = /^https?:/i.test(extracted.cacheSource);
    throw makeApiError(remote ? '取图失败，链接可能已过期' : '图片无法解码，返回数据可能不完整',
      'image_decode', {extracted, negativeOmitted});
  }
  return {dataUrl: extracted.cacheSource, mime: extracted.mime, ...actual,
    revisedPrompt: extracted.revisedPrompt || '', negativeOmitted};
}

async function requestOneApiImage(params) {
  const edit = !!params.imageDataUrl;
  const endpoint = API_STATE.baseUrl + (edit ? '/images/edits' : '/images/generations');
  const headers = apiAuthHeaders(edit ? {} : {'Content-Type': 'application/json'});
  const fields = {model: params.model, prompt: params.prompt, n: 1, size: params.w + 'x' + params.h, response_format: 'b64_json'};
  if (params.neg) fields.negative_prompt = params.neg;
  const send = () => {
    let body;
    if (edit) {
      body = new FormData();
      body.append('image', apiDataUrlToBlob(params.imageDataUrl), 'reference.jpg');
      for (const [name, value] of Object.entries(fields)) body.append(name, value);
      body.append('strength', String(Math.max(0.05, Math.min(0.95, Number(params.strength) || 0.55))));
    } else body = JSON.stringify(fields);
    return apiHttp(endpoint, {method: 'POST', headers, body, timeoutMs: API_TIMEOUT_MS, signal: params.signal});
  };
  let result, negativeOmitted = false;
  try {
    result = await send();
  } catch (e) {
    if (edit && e.kind === 'http' && /404|405|not found|method not allowed|不支持.*(?:编辑|参考|图生图)|unsupported/i.test(e.message)) {
      throw makeApiError('当前渠道不支持图生图编辑接口（/images/edits）。请切换渠道或关闭参考图。', 'img2img_unsupported', {status:e.status});
    }
    if (e.kind !== 'negative_prompt' || !params.neg || params.naiStudio || params.signal?.aborted) throw e;
    params.onStage?.('服务拒绝了负向词，请选择如何处理');
    const accepted = await uiConfirm(e.message + '\n可返回修改，或仅本张忽略负向词再发一次请求。再次提交可能计费。', {
      title: '负向词未通过校验', cancelText:'返回修改', confirmText:'忽略并重试', danger:true
    });
    if (params.signal?.aborted) throw makeApiError('已取消本次在线请求', 'cancelled');
    if (!accepted) throw e;
    delete fields.negative_prompt;
    negativeOmitted = true;
    params.onStage?.('已按选择忽略负向词，正在重新提交…');
    result = await send();
  }
  params.onStage?.('已收到响应，正在加载图片…');
  const extracted = extractApiImage(result.data);
  return decodeApiResult(extracted, params.signal, negativeOmitted);
}

function rememberApiMemoryImage(filename, source) {
  if (!filename || !source || !/^(?:data:image\/|https?:\/\/)/i.test(source)) return;
  if (!API_STATE.ephemeral[filename]) API_STATE.ephemeralOrder.push(filename);
  API_STATE.ephemeral[filename] = source;
  while (API_STATE.ephemeralOrder.length > 8) {
    const old = API_STATE.ephemeralOrder.shift();
    delete API_STATE.ephemeral[old];
  }
}

function getApiMemoryImage(filename) {
  return API_STATE.ephemeral[filename] || '';
}

function presentApiResult(result, ctx) {
  const filename = makeApiFilename(result.mime);
  let cached = false;
  try { cached = cacheHistoryImage(filename, result.dataUrl); } catch (e) { cached = false; }
  if (!cached) rememberApiMemoryImage(filename, result.dataUrl);
  const showUrl = cachedImageUrl(filename) || result.dataUrl;

  const img = $('previewImg');
  img.onload = function () { fitImage(); };
  img.src = showUrl;
  img.style.display = 'block';
  $('previewEmpty').style.display = 'none';
  $('previewBox').classList.remove('is-empty');
  $('previewTools').style.display = 'flex';
  $('zoomBadge').style.display = 'block';
  $('saveBtn').style.display = 'flex';
  $('progressBar').style.width = (ctx.total > 1 ? ((ctx.index + 1) / ctx.total * 100) : 100) + '%';

  const w = result.width || ctx.w;
  const h = result.height || ctx.h;
  S.curImage = { filename: filename, seed: 0, w: w, h: h, backend: 'api', dataUrl: result.dataUrl };
  S.lastSeed = 0;
  S.batchImages = [{ filename: filename, url: showUrl }];
  S.batchIdx = 0;

  const exist = S.history.findIndex(function (x) { return x.filename === filename; });
  if (exist >= 0) S.history.splice(exist, 1);
  let promptSnapshot = null;
  const source = ctx.prompt || S.lastGen;
  if (source) {
    promptSnapshot = {...source, negativeOmitted: !!result.negativeOmitted};
    if (result.negativeOmitted) {
      promptSnapshot.originalNeg = source.neg;
      promptSnapshot.neg = '';
    }
  }
  S.history.unshift({
    filename: filename,
    seed: 0,
    w: w,
    h: h,
    ts: Date.now(),
    prompt: promptSnapshot,
    cached: !!cached,
    backend: 'api',
    model: ctx.model,
    mime: result.mime,
  });
  const historySaved = typeof persistHistory === 'function' && persistHistory();
  const state = {cached: !!cached, historySaved: !!historySaved, filename};
  if (cached && historySaved) setStatus('已保存到作品 · ' + w + '×' + h);
  return state;
}

// NovelAI documents a plain-text alternative to its character prompt boxes:
// `base | character 1 | character 2 ...`. Keep empty middle slots so prompts
// cannot shift to the wrong character when the user deliberately skips one.
function apiSnapshotNaiStudio() {
  if (!window.NaiStudio || typeof window.NaiStudio.snapshot !== 'function') return null;
  const value = window.NaiStudio.snapshot();
  return value ? JSON.parse(JSON.stringify(value)) : null;
}

function apiComposeNaiStudioPositive(snapshot) {
  const blocks = [String(snapshot.base || '').trim()];
  const characters = Array.isArray(snapshot.characters) ? snapshot.characters : [];
  for (const character of characters) blocks.push(String(character && character.positive || '').trim());
  // Trailing empty boxes carry no later character prompt to misroute. Interior
  // empty boxes must remain because the pipe count determines each slot.
  while (blocks.length > 1 && !blocks[blocks.length - 1]) blocks.pop();
  return blocks.join('|');
}

function startApiProgressTicker(index, total) {
  const started = Date.now();
  const tick = function () {
    const sec = (Date.now() - started) / 1000;
    const base = index / total * 100;
    const span = 100 / total;
    const fraction = Math.min(0.92, 0.08 + sec / 25 * 0.82);
    $('progressBar').style.width = Math.min(92, base + span * fraction) + '%';
    setStatus('在线生成 ' + (index + 1) + '/' + total + ' · 已等待 ' + Math.round(sec) + ' 秒（通常 12–25 秒）');
  };
  tick();
  const timer = setInterval(tick, 1000);
  return function () { clearInterval(timer); };
}

function registerApiGenerationError(err) {
  if (!err) return;
  // 试验台请求失败也应用真实的账户健康状态；不把 Key 或服务端详情打到日志。
  if (typeof window.syncArtistLabAccount === 'function') { try { syncArtistLabAccount(); } catch (e) { } }
  if (err.kind === 'auth' || err.kind === 'network' || err.kind === 'timeout') {
    setApiHealth('error', err.message || '连接失败');
  } else if (err.kind === 'image_decode' || err.kind === 'protocol') {
    setApiHealth('image_error', err.message);
  } else if (isApiMode()) {
    updateApiHeader();
  }
  setApiSettingsMessage('❌ ' + (err.message || '在线生成失败'), 'error');
}

function showApiSaveWarning(state, paused) {
  const warning = (!state.cached ? '图片仅本次可见，请立即保存' : '图片已缓存，请先另存') +
    (!state.historySaved ? ' · 历史未写入' : '') + (paused ? ' · 后续生成已暂停' : '');
  setStatus(warning);
  toast(warning, 5000);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn';
  button.textContent = '重试保存到作品';
  button.onclick = async () => {
    if (S.generating || generationOwnerBusy()) return;
    button.disabled = true;
    const item = S.history.find(entry => entry.filename === state.filename);
    if (!item) return setStatus('记录已清除');
    try {
      if (!state.cached && getApiMemoryImage(state.filename)) {
        const data = getApiMemoryImage(state.filename);
        state.cached = await cacheHistoryImage(state.filename, data, true);
        if (state.cached) {
          item.cached = true;
          delete API_STATE.ephemeral[state.filename];
          API_STATE.ephemeralOrder = API_STATE.ephemeralOrder.filter(key => key !== state.filename);
        }
      }
      state.historySaved = persistHistory();
      if (state.cached && state.historySaved) {
        historyViewKey = '';
        setStatus('图片和参数已保存到作品');
        return;
      }
      toast(historyStore.locked ? '请先在作品页恢复历史' : '写入仍失败，请先另存图片');
    } finally { button.disabled = false; }
  };
  $('status').appendChild(button);
}

// Keep the provider response only in memory. A retry loads the same image,
// never sends another generation request or persists an expiring signed URL.
function offerImageRetry(error, ctx) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn';
  button.textContent = '仅重试取图';
  button.onclick = async () => {
    if (S.generating || generationOwnerBusy() || !isApiMode()) return;
    window.COMFY_GENERATION_LOCK = 'draw';
    S.generating = true;
    API_STATE.cancelReason = '';
    API_STATE.abortCtrl = new AbortController();
    $('genBtn').disabled = true;
    $('stopBtn').style.display = 'flex';
    setStatus('正在重新读取图片，不会重新生成…');
    try {
      const result = await decodeApiResult(error.extracted, API_STATE.abortCtrl.signal, error.negativeOmitted);
      const state = await presentApiResult(result, ctx);
      setApiHealth('ok', '');
      if (!state.cached || !state.historySaved) showApiSaveWarning(state, false);
      else {
        setApiSettingsMessage('已重新取图并保存到作品', 'success');
      }
    } catch (e) {
      setStatus(e.message);
      if (e.kind === 'image_decode' || e.kind === 'cancelled') $('status').appendChild(button);
    } finally {
      S.generating = false;
      window.COMFY_GENERATION_LOCK = null;
      API_STATE.abortCtrl = null;
      $('genBtn').disabled = false;
      $('stopBtn').style.display = 'none';
      updateDockSummary();
      window.syncArtistLabBusy?.();
    }
  };
  $('status').appendChild(button);
}

async function generateOnline() {
  if (!API_STATE.baseUrl || !API_STATE.key) return openDrawingSetup('draw');
  let naiStudio;
  try { naiStudio = apiSnapshotNaiStudio(); }
  catch (e) { toast('NAI 画图内容读取失败，请检查提示词后重试', 3600); return; }
  let pos = '';
  if (naiStudio) {
    if ([naiStudio.base, ...naiStudio.characters.map(c => c.positive)].some(text => text.includes('|'))) {
      toast('竖线会改变角色顺序，请把各段分别填入 Base 和角色框', 3600);
      return;
    }
    pos = apiComposeNaiStudioPositive(naiStudio);
  } else if (S.isDual) {
    const b = $('baseBox'), l = $('leftBox'), r = $('rightBox');
    pos = [b && b.value.trim(), l && l.value.trim(), r && r.value.trim()].filter(Boolean).join(', ');
  } else {
    pos = $('posBox').value.trim();
  }
  if (!pos) {
    toast('正向提示词为空');
    if (naiStudio) window.NaiStudio.reveal();
    else $('posBox').focus();
    return;
  }
  const img2imgOn = !!($('apiImg2ImgEnabled') && $('apiImg2ImgEnabled').checked);
  if (img2imgOn && !API_STATE.reference) { toast('已开启参考图生图：请先选择一张参考图，或关闭图生图开关', 3500); const pick = $('apiReferencePickBtn'); if (pick && pick.scrollIntoView) pick.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
  const img2imgStrength = Math.max(0.25, Math.min(0.85, Number($('apiImg2ImgStrength') && $('apiImg2ImgStrength').value) || 0.55));
  const referenceForRequest = img2imgOn ? API_STATE.reference : null;

  let model = selectedApiModel();
  const modelBox = $('apiModelBox');
  if (modelBox && modelBox.value) model = modelBox.value;
  if (naiStudio && !/^nai-diffusion-5-(?:full|curated)$/i.test(model)) {
    toast('NAI 画图模式需要 NovelAI V5 Full 或 V5 Curated 模型，请先切换在线模型', 4200);
    return;
  }
  if (!API_STATE.models.some(function (m) { return m.id === model; })) {
    if (naiStudio) {
      toast('当前 API 模型列表里没有选中的 NovelAI V5 模型，请刷新模型列表后再生成', 4200);
      return;
    }
    model = API_STATE.models[0] ? API_STATE.models[0].id : API_DEFAULT_MODEL;
  }
  const characters = naiStudio && Array.isArray(naiStudio.characters) ? naiStudio.characters : [];
  if (naiStudio && characters.length > 22) {
    toast('当前编辑器最多支持 22 个角色提示词框', 3600);
    return;
  }
  if (naiStudio && characters.some(function (character) { return character && character.position != null; })) {
    toast('当前 OpenAI 兼容接口无法传递角色坐标；请将角色位置设为自动后再生成', 4200);
    return;
  }
  if (naiStudio && characters.some(function (character) { return character && String(character.negative || '').trim(); })) {
    toast('当前 OpenAI 兼容接口只支持全局负面提示词；请清空角色独立负面词后再生成', 4200);
    return;
  }
  const neg = naiStudio
    ? String(naiStudio.negative || '').trim()
    : (S.isDual
    ? (($('dualNegBox') && $('dualNegBox').value.trim()) || '')
    : (($('negBox') && $('negBox').value.trim()) || ''));

  let w = parseInt($('wBox').value, 10) || 832;
  let h = parseInt($('hBox').value, 10) || 1216;
  w = Math.max(64, Math.min(2048, Math.floor(w / 32) * 32));
  h = Math.max(64, Math.min(2048, Math.floor(h / 32) * 32));
  $('wBox').value = w;
  $('hBox').value = h;
  const total = Math.max(1, Math.min(8, parseInt(S.batch, 10) || 1));

  S.lastGen = {
    backend: 'api',
    model: model,
    pos: pos,
    neg: neg,
    naiStudio: naiStudio,
    steps: 0,
    cfg: 0,
    w: w,
    h: h,
    seed: -1,
    ckpt: model,
    sampler: '',
    scheduler: '',
    workflow: '',
    loras: [],
    isDual: false,
    base: '',
    left: '',
    right: '',
    batch: total,
    queueMode: false,
    img2img: !!referenceForRequest,
    strength: referenceForRequest ? img2imgStrength : null,
    referenceName: referenceForRequest ? referenceForRequest.name : '',
  };

  beginDrawPreview();
  S.generating = true;
  S.stopRequested = false;
  API_STATE.cancelReason = '';
  API_STATE.abortCtrl = new AbortController();
  $('genBtn').disabled = true;
  $('stopBtn').style.display = 'flex';
  $('saveBtn').style.display = 'none';
  $('progressBar').style.width = '0%';
  setStatus('在线生成 ' + 1 + '/' + total + ' · 正在提交…');
  updateDockSummary();

  const completed = [];
  let lastError = null;
  let incompleteSave = null;
  let cancelled = false;

  for (let i = 0; i < total; i++) {
    if (API_STATE.cancelReason === 'cancel') { cancelled = true; break; }
    const stopTicker = startApiProgressTicker(i, total);
    let result;
    try {
      result = await requestOneApiImage({
        model: model,
        prompt: pos,
        neg: neg,
        w: w,
        h: h,
        signal: API_STATE.abortCtrl.signal,
        imageDataUrl: referenceForRequest ? referenceForRequest.dataUrl : '',
        strength: referenceForRequest ? img2imgStrength : 0.55,
        naiStudio: !!naiStudio,
        onStage(message) { stopTicker(); setStatus(message); },
      });
      stopTicker();
    } catch (e) {
      stopTicker();
      if (e && e.kind === 'cancelled') { cancelled = true; break; }
      lastError = e || makeApiError('在线生成失败', 'unknown');
      break;
    }
    try {
      const state = await presentApiResult(result, {index:i, total, w, h, model, naiStudio});
      completed.push({width:result.width, height:result.height});
      if (!state.cached || !state.historySaved) {
        incompleteSave = state;
        break;
      }
    } catch (e) {
      lastError = makeApiError('图片已返回，但显示或保存失败：' + (e.message || e), 'local');
      break;
    }
  }

  API_STATE.abortCtrl = null;
  S.generating = false;
  window.COMFY_GENERATION_LOCK = null;
  if (typeof window.syncArtistLabBusy === 'function') { try { window.syncArtistLabBusy(); } catch (e) { } }
  $('genBtn').disabled = false;
  $('stopBtn').style.display = 'none';
  updateDockSummary();

  if (incompleteSave) {
    setApiHealth('ok', '');
    showApiSaveWarning(incompleteSave, completed.length < total);
  } else if (lastError) {
    registerApiGenerationError(lastError);
    if (completed.length) {
      setStatus('已完成 ' + completed.length + ' / ' + total + ' 张，第 ' + (completed.length + 1) + ' 张失败');
      toast('已完成 ' + completed.length + ' 张；后续失败：' + lastError.message, 5000);
    } else {
      $('progressBar').style.width = '0%';
      setStatus('失败：' + lastError.message);
      toast('在线生成失败：' + lastError.message, 5000);
    }
    if (lastError.kind === 'image_decode') {
      setStatus((completed.length ? '已完成 ' + completed.length + ' 张 · ' : '') + lastError.message);
      offerImageRetry(lastError, {index:0, total:1, w, h, model, prompt: S.lastGen});
    }
  } else if (cancelled) {
    if (!completed.length) $('progressBar').style.width = '0%';
    setStatus(completed.length ? '已取消等待 · 已完成 ' + completed.length + ' 张' : '已取消等待');
    toast('已取消等待；服务端可能仍会完成本次生成并计费', 4500);
  } else {
    const last = completed[completed.length - 1];
    const actual = last ? ((last.width || w) + '×' + (last.height || h)) : (w + '×' + h);
    $('progressBar').style.width = '100%';
    setStatus(total > 1 ? ('完成 ' + completed.length + ' 张 · 最后一张 ' + actual + ' · 在线 API') : ('完成 ' + actual + ' · 在线 API'));
    toast(total > 1 ? ('✅ ' + completed.length + ' 张已生成') : '✅ 出图完成', 2600);
    setApiHealth('ok', '');
    setApiSettingsMessage('✅ 在线生成成功 · 实际尺寸 ' + actual + ' · 已请求刷新余额', 'success');
  }

  // 成功后自动刷新真实余额；不阻塞已显示的图片。
  if (completed.length) setTimeout(refreshApiBalanceAfterGeneration, 250);
}

function cancelApiGeneration() {
  if (!isApiMode() || !S.generating) return;
  API_STATE.cancelReason = 'cancel';
  S.stopRequested = true;
  setStatus('正在取消在线请求…');
  try { if (API_STATE.abortCtrl) API_STATE.abortCtrl.abort(); } catch (e) { }
}
