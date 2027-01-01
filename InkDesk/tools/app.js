/* ============================================================
   ComfyUI 手机绘图台 · 主逻辑
   ============================================================ */

// ===== 全局状态 =====
const historyStore = { locked: false, backup: null, pending: false };
const historyKey = 'comfy_history';
const historyBackupKey = 'comfy_history_backup';

function historySnapshot(read) {
  try {
    const raw = read();
    if (raw === null) return null;
    const list = JSON.parse(raw);
    if (Array.isArray(list) && list.every(item => item && typeof item.filename === 'string' && item.filename.trim())) {
      return list;
    }
  } catch (_) { /* An inaccessible index is not an empty gallery. */ }
  return false;
}

function newestHistory(first, second) {
  if (!first) return second;
  if (!second) return first;
  const latest = rows => rows.reduce((time, item) => Math.max(time, Number(item.ts) || 0), 0);
  const diff = latest(second) - latest(first);
  return (diff > 0 || (diff === 0 && second.length > first.length)) ? second : first;
}

function readPersistedHistory() {
  const bridge = window.AndroidBridge;
  const native = typeof bridge?.loadGenerationHistory === 'function';
  const readNative = read => historySnapshot(() => {
    const raw = read();
    if (typeof raw !== 'string') throw new Error();
    return raw === '' ? null : raw;
  });
  const main = native ? readNative(() => bridge.loadGenerationHistory()) : null;
  const local = historySnapshot(() => localStorage.getItem(historyKey));
  const active = newestHistory(main, local);
  historyStore.locked = main === false || local === false;
  historyStore.pending = native && !!local && active === local;
  historyStore.backup = null;
  if (historyStore.locked || !active) {
    const backup = native && typeof bridge.loadGenerationHistoryBackup === 'function'
      ? readNative(() => bridge.loadGenerationHistoryBackup())
      : historySnapshot(() => localStorage.getItem(historyBackupKey));
    if (backup !== null) historyStore.locked = true;
    if (historyStore.locked) historyStore.backup = newestHistory(active, backup) || null;
  }
  return (active || historyStore.backup || []).slice();
}

function persistHistory(clearing = false) {
  if (historyStore.locked) return false;
  const snapshot = JSON.stringify(S.history);
  const bridge = window.AndroidBridge;
  const native = typeof bridge?.saveGenerationHistory === 'function';
  if (native) {
    try {
      if (bridge.saveGenerationHistory(snapshot)) {
        historyStore.pending = false;
        try { localStorage.removeItem(historyKey); } catch (_) {}
        return true;
      }
    } catch (_) { /* Save a newer fallback for the next launch. */ }
    if (clearing) return false;
  }
  try {
    localStorage.setItem(historyKey, snapshot);
  } catch (_) {
    if (native) return false;
    // Under quota pressure sacrifice only a redundant mirror. The primary index
    // stays intact even if the new write still does not fit.
    try {
      const previous = localStorage.getItem(historyKey);
      if (!previous || previous !== localStorage.getItem(historyBackupKey)) return false;
      localStorage.removeItem(historyBackupKey);
      try { localStorage.setItem(historyKey, snapshot); }
      catch (_) { localStorage.setItem(historyBackupKey, previous); return false; }
    } catch (_) { return false; }
  }
  historyStore.pending = native;
  if (!native) {
    // A full browser store must not lose the working copy merely to create a backup.
    try { localStorage.setItem(historyBackupKey, snapshot); }
    catch (_) { if (clearing) try { localStorage.removeItem(historyBackupKey); } catch (_) {} }
  }
  return true;
}

async function recoverHistory(fromBackup) {
  if (S.generating || window.COMFY_GENERATION_LOCK) return toast('请等本次生成结束再恢复');
  const current = S.history;
  let recovered;
  if (fromBackup) {
    const backup = historyStore.backup;
    if (!backup || !await uiConfirm('将用可读取的 ' + backup.length + ' 条记录恢复索引，保留本次新增记录和原有图片。', {
      title: '从备份恢复作品？', confirmText: '恢复记录'
    })) return;
    if (S.generating || window.COMFY_GENERATION_LOCK) return toast('请等本次生成结束再恢复');
    recovered = backup;
    historyStore.locked = false;
  } else {
    recovered = readPersistedHistory();
    if (historyStore.locked) {
      renderHistory();
      return toast('历史仍无法读取，已保留原有数据');
    }
  }
  const known = new Set(recovered.map(item => item.filename));
  S.history = [...current.filter(item => !known.has(item.filename)), ...recovered];
  if ((fromBackup || historyStore.pending || S.history.length > recovered.length) && !persistHistory()) {
    historyStore.locked = true;
    historyStore.backup = recovered;
    toast('恢复写入失败，已保留原图');
  } else {
    historyStore.backup = null;
    toast(historyStore.pending ? '已保留备用记录，手机文件仍无法写入' : '历史记录已恢复');
  }
  renderHistory();
}

function showHistoryRecovery(grid) {
  if (!historyStore.locked && !historyStore.pending) return;
  const panel = document.createElement('div');
  panel.style.cssText = 'grid-column:1/-1;padding:14px;line-height:1.6;font-size:13px';
  panel.setAttribute('role', 'status');
  panel.textContent = historyStore.locked
    ? '历史索引异常，已暂停写入和清理。新作品请先另存。'
    : '手机文件写入失败，正在使用备用记录。';
  const add = (label, fromBackup) => {
    const b = document.createElement('button');
    b.className = 'btn';
    b.textContent = label;
    b.onclick = () => recoverHistory(fromBackup);
    panel.appendChild(b);
  };
  add(historyStore.locked ? '重新读取' : '重试保存', false);
  if (historyStore.backup) add('从备份恢复', true);
  grid.appendChild(panel);
}

const S = {
  host: localStorage.getItem('comfy_host') || '',
  // 默认启用新增的在线 API；原有用户切回 ComfyUI 后会记住选择。
  backend: localStorage.getItem('comfydraw_backend') === 'comfy' ? 'comfy' : 'api',
  clientId: localStorage.getItem('comfy_client_id') || '',
  progressWs: null,
  progress: null,
  generating: false,
  stopRequested: false,
  currentPromptId: null,
  history: readPersistedHistory(),
  inlineCat: (window.PROMPT_CATS && window.PROMPT_CATS[0]) || '人数',
  chosenTags: new Set(),
  imgScale: 1, imgX: 0, imgY: 0, imgDragging: false, imgLastX: 0, imgLastY: 0,
  fitscale: 1,
  // 工作流
  workflows: [],        // [{name, path, info}]
  curWorkflow: null,    // 选中的工作流对象（null = 内置）
  curWfJson: null,      // 工作流原始 JSON
  workflowLoraWeights: {},
  currentModelFamily: 'sdxl',
  catalogLoaded: false,
  workflowLoadSeq: 0,
  // LoRA
  allLoras: [],         // 全部可用 LoRA
  activeLoras: [],      // [{name, weight}]
  tmpLoras: [],         // 弹层里编辑中的副本
  loraLockedByWorkflow: false,
  // 采样器
  samplers: [],
  schedulers: [],
  // 种子生成后行为：randomize / fixed / increment / decrement
  afterGen: localStorage.getItem('comfy_aftergen') || 'randomize',
  lastSeed: 0,
  curImage: null,      // 当前图片的 {filename, seed, w, h}
  // 双人分区
  isDual: false,
  activeBoxId: 'posBox',   // 当前激活的框
  // 数量
  batch: parseInt(localStorage.getItem('comfy_batch') || '1'),
  batchImages: [],     // 本次 batch 的所有图片 {filename, url}
  batchIdx: 0,
  queueMode: localStorage.getItem('comfy_queuemode') === '1',
  presetStack: localStorage.getItem('comfy_stack') === '1',   // 预设叠加
  appliedPresets: [],
  // 每个框记录「用户点过哪些标签」，解决共享子词误高亮
  activeTags: {},
  // 上一次生成用到的全部参数（存进历史）
  lastGen: null,
  // 自定义预设 { pos: [...], neg: [...] }
  customPresets: JSON.parse(localStorage.getItem('comfy_custom_presets') || '{"pos":[],"neg":[]}'),
};

const SIZES = [
  ['832×1216  竖图 2:3（推荐）', 832, 1216],
  ['768×1120  竖图 2:3 省显存', 768, 1120],
  ['1024×1496 竖图 2:3 高清', 1024, 1496],
  ['1216×832  横图 3:2', 1216, 832],
  ['1024×1024 方形 1:1', 1024, 1024],
  ['896×1192  竖图 3:4', 896, 1192],
  ['1344×768  横图 16:9', 1344, 768],
  ['✎ 自定义…', 0, 0],
];

// Keep the unlimited history lightweight in WebView: render 60 cards at a time.
const HISTORY_PAGE_SIZE = 60;
let historyRenderedCount = 0;

// 分离式模型需要配套的文本编码器、VAE 和专属采样节点。
const MODEL_PROFILES = {
  qwen21: {
    family: 'qwen', loader: 'UNETLoader', name: 'qwen_image_2.1_int8_convrot.safetensors',
    label: '✨ Qwen 2.1 · 中文写实（20步）',
    steps: 20, cfg: 4, sampler: 'euler', scheduler: 'simple',
    clip: 'qwen3vl_8b_int8_convrot.safetensors', clipType: 'qwen_image',
    vae: 'qwen_image_2.1_vae_bf16.safetensors',
  },
  qwen21turbo: {
    family: 'qwen', loader: 'UNETLoader', name: 'qwen_image_2.1_turbo_int8_convrot.safetensors',
    label: '⚡ Qwen 2.1 Turbo · 中文快速（5步）',
    steps: 5, cfg: 1, sampler: 'euler', scheduler: 'simple',
    clip: 'qwen3vl_8b_int8_convrot.safetensors', clipType: 'qwen_image',
    vae: 'qwen_image_2.1_vae_bf16.safetensors',
    requiredLora: { name: 'p_q_image_2.1_5_steps_v0.1_comfyui_bf16.safetensors', weight: 1.0 },
  },
  krea2: {
    family: 'krea2', loader: 'UNETLoader', name: 'krea2_turbo_nvfp4.safetensors',
    label: '📷 Krea2 · 真实照片（8步）',
    steps: 8, cfg: 1, sampler: 'euler', scheduler: 'simple',
    clip: 'krea2_te_abliterated_fp8.safetensors', clipType: 'krea2',
    vae: 'qwen_image_vae.safetensors',
  },
  zimage: {
    family: 'zimage', loader: 'UnetLoaderGGUF', name: 'z_image_nsfw_v2-Q8_0.gguf',
    label: '⚡ Z-Image · 快速亚洲脸（8步）',
    steps: 8, cfg: 1, sampler: 'euler', scheduler: 'simple',
    clip: 'qwen_3_4b_fp8_mixed.safetensors', clipType: 'lumina2', vae: 'ae.safetensors',
  },
};

const FAMILY_LORA_DEFAULTS = {
  sdxl: [],
  qwen: [
    { name: 'qwen_nsfw_f23gg.safetensors', weight: 0.75 },
    { name: 'qwen_anatomy_fix.safetensors', weight: 0.60 },
  ],
  krea2: [{ name: 'krea2_nsfw_knp_v2.safetensors', weight: 0.80 }],
  zimage: [],
};

// 每个 LoRA 的作用说明与内置模板推荐权重。外部工作流仍以 JSON 原始权重为默认值。
const LORA_INFO = {
  'anatomy_v1_3': { defaultWeight: 0.40, description: 'Z-Image 人体与局部解剖增强；建议 0.35–0.50，过高容易产生多余结构。' },
  'hmfemme_v1': { defaultWeight: 0.40, description: 'Qwen 成年女性整体写实与身材自然度增强；建议 0.3–0.6。' },
  'kimeo_v5_style_v1': { defaultWeight: 0.75, description: 'Kimeo 自炼画风：微调冷脸、脸型与冷色气质；建议 0.70–0.85，1.0 以上容易高光过曝。' },
  'kimeo_v5_style_v1-step00000630': { defaultWeight: 0.70, description: 'Kimeo 自炼第 630 步中间权重：变化较克制，适合低权重试跑。' },
  'kimeo_v5_style_v1-step00001260': { defaultWeight: 0.85, description: 'Kimeo 自炼第 1260 步中间权重：冷脸与脸型变化比早期版本更明显。' },
  'shiny_nai_ilxl_goofy_remade': { defaultWeight: 0.40, description: 'Illustrious 动漫亮面与高光质感增强；建议 0.25–0.5，过高皮肤和头发会偏油亮。' },
  'stylemix_v2': { defaultWeight: 0.30, description: 'Kimeo 风格混合辅助：调整柔和度、线条与脸部观感；建议 0.2–0.5。' },
  'kmnstyle_v2': { defaultWeight: 0.85, description: '韩漫自炼早期版：脸型更媚、更接近参考画风；建议 0.75–0.9。' },
  'kmnstyle_v4': { defaultWeight: 0.80, description: '韩漫自炼 v4：线条更硬，服装、黑丝与褶皱更强；建议 0.75–0.9。' },
  'kmnstyle_v5': { defaultWeight: 0.85, description: '韩漫自炼 v5：细硬线、平涂与成熟脸型的通用版本；建议 0.75–0.9。' },
  'kmnstyle_v5_e8': { defaultWeight: 0.85, description: 'kmnstyle v5 的第 8 轮训练快照：效果接近 v5，适合作为过渡权重。' },
  'kmnstyle_v6': { defaultWeight: 0.85, description: '韩漫自炼 v6：增强人物比例与脸部一致性；建议 0.75–0.9。' },
  'kmnstyle_v6-000008': { defaultWeight: 0.85, description: 'kmnstyle v6 第 8 保存点：比最终版更早期，适合对比风格强弱。' },
  'kmnstyle_v6-000012': { defaultWeight: 0.85, description: 'kmnstyle v6 第 12 保存点：接近最终版，稳定性较好。' },
  'kmnstyle_v8': { defaultWeight: 0.85, description: '韩漫自炼 v8：当前主用版本，强化成熟脸型、线条与身体表现；建议 0.8–0.95。' },
  'kmnstyle_v8-000012': { defaultWeight: 0.85, description: 'kmnstyle v8 第 12 保存点：最终版附近的中间权重，适合风格对比。' },
  'krea2_better_pussy': { defaultWeight: 0.70, description: 'Krea2 成年女性局部解剖细节增强；建议 0.55–0.8，过高容易锁定特写构图。' },
  'krea2_detail_slider': { defaultWeight: 0.40, description: 'Krea2 细节与锐度滑块；建议 0.3–0.6，超过 0.7 容易锐化过度和白边。' },
  'krea2_nsfw_anal': { defaultWeight: 0.60, description: 'Krea2 成人局部场景与后庭内容强化；建议 0.5–0.8，按提示词启用。' },
  'krea2_nsfw_helper_slider': { defaultWeight: 0.50, description: 'Krea2 衣物/裸露程度辅助滑块；数值越高越偏向裸露，建议从 0.4–0.6 试起。' },
  'krea2_nsfw_knp_v2': { defaultWeight: 0.80, description: 'Krea2 通用 NSFW 能力开关；建议 0.6–0.85，过低会保守或遮挡，过高动作易僵硬。' },
  'krea2_nsfw_v5_verite': { defaultWeight: 0.80, description: 'Krea2 写实成人内容增强；建议 0.65–0.85，用来提升真实感与露骨程度。' },
  'krea2_real_cum': { defaultWeight: 0.85, description: 'Krea2 体液质感与白浊痕迹增强；建议 0.5–0.9，配合 cum on face/body 等提示词。' },
  'manhwa-artstyle-webtoon-xl': { defaultWeight: 0.65, description: '通用韩漫/条漫插画风 LoRA；建议 0.5–0.75，与 kmnstyle 叠加时注意总权重别过高。' },
  'mssnpvlrxlrd': { defaultWeight: 0.65, description: 'SDXL 多人/异性成人场景与视角增强；建议 0.5–0.8，过高容易固定卧室构图。' },
  'p_q_image_2.1_5_steps_v0.1_comfyui_bf16': { defaultWeight: 1.00, description: 'Qwen 2.1 的五步加速 LoRA；Turbo 模型会自动以 1.0 强度附带。' },
  'pussy_lily_v5_xl': { defaultWeight: 0.70, description: 'SDXL 成年女性私处解剖写实增强；建议 0.6–0.75，低于 0.5 结构模糊，过高容易锁特写。' },
  'pussymia_v1': { defaultWeight: 0.70, description: 'SDXL 成年女性局部私处细节 LoRA；建议 0.6–0.8，可补足近景解剖结构。' },
  'qwen_anatomy_fix': { defaultWeight: 0.60, description: 'Qwen 人体与局部解剖修正；建议 0.5–0.7，过高会让动作生硬。' },
  'qwen_facial_cumshots': { defaultWeight: 0.80, description: 'Qwen 颜射与面部成人细节增强；建议 0.7–0.9，提示词需写清面部动作。' },
  'qwen_mcnl_nsfw': { defaultWeight: 0.70, description: 'Qwen 通用 NSFW 内容增强；建议 0.6–0.85，按画风与底模配合调整。' },
  'qwen_nipples_gmr': { defaultWeight: 0.60, description: 'Qwen 胸部与乳头细节增强；建议 0.5–0.75，过高容易过曝或夸张。' },
  'qwen_nsfw_f23gg': { defaultWeight: 0.75, description: 'Qwen 尺度开关与成人内容能力；建议 0.7–0.85，低于 0.6 容易规避或遮挡。' },
  'qwen_realistic_skin_gmr': { defaultWeight: 0.45, description: 'Qwen 写实皮肤、毛孔与细纹；建议 0.3–0.55，超过 0.6 人物容易显老。' },
  'qwen_snofs_nsfw': { defaultWeight: 0.60, description: 'Qwen 综合 NSFW 能力增强；建议 0.55–0.85，是综合成人工作流的主 LoRA。' },
  'qwen_thick_cum': { defaultWeight: 0.60, description: 'Qwen 浓稠体液、拉丝与垂落效果；建议 0.4–0.9，越高越浓密夸张。' },
  'qwen_uncensored_omni': { defaultWeight: 0.40, description: 'Qwen 解除内容限制与提高题材自由度；建议 0.3–0.5，过高可能影响提示词服从度。' },
  'realisticpenis_v1': { defaultWeight: 0.50, description: 'Z-Image 男性器官写实增强；建议 0.4–0.65，过高容易抢占构图。' },
  'realisticsnapshot-zimage-turbov5': { defaultWeight: 0.55, description: 'Z-Image 真实抓拍与摄影质感增强；建议 0.45–0.7，让画面更接近生活实拍。' },
  'sdxl_creampie': { defaultWeight: 0.60, description: 'SDXL 内射与液体流出形态；建议 0.35–0.7，超过 0.8 容易抢戏或出现杂色。' },
  'sdxl_real_cum': { defaultWeight: 0.75, description: 'SDXL 体液主体：白浊条纹、滴落与喷溅；建议 0.6–0.9，过高可能出现金属感。' },
  'skin_texture_style_v4': { defaultWeight: 0.45, description: 'SDXL 皮肤纹理、毛孔与去塑料感；建议 0.35–0.6，超过 0.7 颗粒感明显。' },
};

function getLoraInfo(name) {
  const leaf = String(name || '').replace(/\\/g, '/').split('/').pop()
    .toLowerCase().replace(/\.safetensors$/, '');
  if (LORA_INFO[leaf]) return LORA_INFO[leaf];
  if (leaf.startsWith('kmnstyle')) return { defaultWeight: 0.85, description: 'kmnstyle 韩漫自炼系列：细线、平涂与成熟脸型增强；建议 0.75–0.9。' };
  const fam = getLoraFamily(name);
  if (fam === 'qwen') return { defaultWeight: 0.60, description: 'Qwen 专用 LoRA：按名称对应内容增强，建议先用 0.5–0.75。' };
  if (fam === 'krea2') return { defaultWeight: 0.60, description: 'Krea2 专用 LoRA：建议先用 0.5–0.75。' };
  if (fam === 'zimage') return { defaultWeight: 0.50, description: 'Z-Image 专用 LoRA：建议先用 0.4–0.65。' };
  return { defaultWeight: 0.75, description: 'SDXL LoRA：建议先用 0.6–0.85，再按构图与细节调整。' };
}

const STD_NEG = '3d, realistic, photo, sketch, thick lines, bold outlines, blurry, soft focus, depth of field, haze, glow, cute face, moe, chibi, speech bubble, comic, text, bar censor, censored, bad anatomy, bad hands, extra digits, multiple views, watermark, lowres, worst quality';

// ===== 工具函数 =====
const $ = id => document.getElementById(id);

// Shared appearance presets. The desktop shell and the embedded/mobile page
// read the same localStorage value so changing it in either place updates both.
const STUDIO_THEMES = Object.freeze({
  mint:   {label:'薄荷青', swatch:'#84dfc7', background:'#101418', light:false},
  violet: {label:'雾紫',   swatch:'#b69cff', background:'#11111d', light:false},
  blue:   {label:'晴蓝',   swatch:'#8ecbff', background:'#101820', light:false},
  rose:   {label:'玫瑰',   swatch:'#ff9eb6', background:'#1a1118', light:false},
  amber:  {label:'琥珀',   swatch:'#ffd27f', background:'#19150d', light:false},
  slate:  {label:'石板',   swatch:'#b5c4d8', background:'#11161d', light:false},
  light:  {label:'晴白',   swatch:'#6554dc', background:'#f4f6fb', light:true},
  dark:   {label:'夜间深色', swatch:'#101418', background:'#101418', light:false},
});

function studioThemeKey(name) {
  return Object.prototype.hasOwnProperty.call(STUDIO_THEMES, name) ? name : 'mint';
}

function applyStudioTheme(name, announce = false) {
  const key = studioThemeKey(name);
  const theme = STUDIO_THEMES[key];
  document.documentElement.dataset.theme = key;
  if (document.body) document.body.dataset.theme = key;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme.background;
  document.querySelectorAll('[data-theme-choice]').forEach(button => {
    const selected = button.dataset.themeChoice === key;
    button.classList.toggle('on', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  try { localStorage.setItem('comfydraw_theme', key); } catch (e) { }
  // Android updates the actual status/navigation bars, not just the WebView.
  try { window.AndroidBridge?.setThemeColors?.(theme.background, theme.light); } catch (e) { }
  // The desktop shell lives one level above this page. Keep its header and rail
  // in sync even when storage events do not fire in the source window.
  try {
    if (window.parent !== window && window.parent.location.origin === location.origin) {
      window.parent.postMessage({type:'huihua-theme', key, background:theme.background, light:theme.light}, location.origin);
    }
  } catch (e) { }
  if (announce) toast('已切换为「' + theme.label + '」主题', 1500);
  return key;
}

function initStudioTheme() {
  let saved = 'mint';
  try { saved = localStorage.getItem('comfydraw_theme') || 'mint'; } catch (e) { }
  applyStudioTheme(saved);
  const panel = $('themeSettings');
  if (panel) panel.querySelectorAll('[data-theme-choice]').forEach(button => {
    button.addEventListener('click', () => applyStudioTheme(button.dataset.themeChoice, true));
  });
  window.addEventListener('storage', event => {
    if (event.key === 'comfydraw_theme') applyStudioTheme(event.newValue || 'mint');
  });
}

function toast(msg, ms = 2000) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), ms);
}

function showLoading(text) {
  $('loadingText').textContent = text || '连接中…';
  $('loading').classList.add('show');
}
function hideLoading() { $('loading').classList.remove('show'); }

function setStatus(txt) { $('status').textContent = txt || ''; }

function api(path) {
  const h = (S.host || '').trim().replace(/^https?:\/\//, '').replace(/\/$/, '');
  if (!h) return '';
  return 'http://' + h + path;
}

// ===== 页面切换 =====
function updateBrandContext() {
  const sub = $('brandSub');
  if (!sub) return;
  const page = document.body.dataset.page || 'draw';
  $('pageTitle').textContent = ({
    draw:'绘图台', artists:'画师试验台', tags:'提示词', chat:'对话',
    history:'创作历史', settings:'设置'
  })[page] || '绘图台';
  if (page === 'chat') {
    sub.textContent = '语言模型 · ' + (typeof LLM_STATE !== 'undefined' ? LLM_STATE.model : 'OpenAI 兼容');
  } else if (page === 'artists') {
    sub.textContent = '单独试画 · 独立历史';
  } else if (isApiMode()) {
    sub.textContent = '在线 API · 图片生成';
  } else {
    sub.textContent = '电脑 ComfyUI · 局域网';
  }
}

// Keep the values visible even with the controls folded away.
function updateCanvasSpec() {
  const size = ($('wBox').value || '—') + ' × ' + ($('hBox').value || '—');
  const spec = size + '  ·  ' + (S.batch || 1) + ' 张';
  $('drawSpec').textContent = spec;
  $('canvasSpec').textContent = spec;
}
function updateLabSpec() {
  $('alSpec').textContent = $('alWidth').value + ' × ' + $('alHeight').value;
}
function revealDrawEditor() {
  if (window.NaiStudio?.isActive?.()) return window.NaiStudio.reveal();
  const box = S.isDual ? $(S.activeBoxId) : $('posBox');
  if (box) box.closest('.card').scrollIntoView({block:'nearest'});
}
function beginDrawPreview() {
  if (document.body.dataset.page !== 'draw') return;
  $('page-draw').scrollTop = 0;
}
function openDrawParams() {
  const panel = $('drawParams');
  if (!panel.open) panel.open = true;
  // Avoid a second forced layout in the click handler.
  requestAnimationFrame(()=>{
    if (panel.open && document.body.dataset.page==='draw') panel.scrollIntoView({block:'start'});
  });
}
function togglePromptSize(button) {
  const box = $(button.getAttribute('aria-controls'));
  StudioMotion.resize(box, () => box.classList.toggle('long-edit'));
  const expanded = box.classList.contains('long-edit');
  button.setAttribute('aria-expanded', String(expanded));
  button.textContent = expanded ? '收起编辑' : '展开编辑';
  button.closest('.prompt-card').scrollIntoView({block:'nearest'});
}
function jumpSettings(id) {
  const page = $('page-settings');
  const section = ({llmSettingsCard:'chat', consoleSettingsCard:'console'})[id] || id;
  page.dataset.section = section;
  page.querySelectorAll('.settings-tabs button').forEach(b =>
    b.setAttribute('aria-pressed',String(b.dataset.section === section)));
  page.scrollTop = 0;
}
function navigateTab(name) {
  if (name !== document.body.dataset.page) { showPage(name); return; }
  // An intentional second tap returns to the start, without rerunning network or list setup.
  const page = $('page-' + name);
  if (name !== 'chat') page.scrollTop = 0;
}
function initStudio() {
  initPageMotionSetting();
  document.querySelectorAll('.settings-tabs button').forEach(b => {
    b.onclick = () => {
      const page = $('page-settings');
      const changed = page.dataset.section !== b.dataset.section;
      jumpSettings(b.dataset.section);
      if (changed) StudioMotion.section(page);
    };
  });
  document.querySelectorAll('.dual-tabs button').forEach(b => {
    b.onclick = () => setActiveDualBox(b.getAttribute('aria-controls'), b.textContent);
  });
  for (const id of ['wBox','hBox']) {
    $(id).addEventListener('input', () => {
      const match = SIZES.findIndex(s => s[1] && s[1] === +$('wBox').value && s[2] === +$('hBox').value);
      const sel = $('sizeSelect');
      sel.selectedIndex = match < 0 ? SIZES.length - 1 : match;
      if (sel._syncLabel) sel._syncLabel();
      updateCanvasSpec();
    });
  }
  for (const id of ['alWidth','alHeight']) $(id).addEventListener('change', updateLabSpec);
  updateLabSpec();
  updateCanvasSpec();
  // A result can arrive while a different page is open. Fit it only once the canvas has dimensions.
  if ('ResizeObserver' in window) {
    new ResizeObserver(() => {
      if ($('previewBox').clientWidth && $('previewImg').naturalWidth && (S.needsFit || S.imgScale === S.fitscale)) fitImage();
    }).observe($('previewBox'));
  }
}

function initPageMotionSetting() {
  const toggle = $('pageMotionToggle');
  if (!toggle) return;
  const enabled = localStorage.getItem('comfydraw_page_motion') !== '0';
  toggle.checked = enabled;
  StudioMotion.setEnabled(enabled);
  toggle.addEventListener('change', () => {
    StudioMotion.setEnabled(toggle.checked);
    localStorage.setItem('comfydraw_page_motion', toggle.checked ? '1' : '0');
    toast(toggle.checked ? '页面过渡动画已开启' : '页面过渡动画已关闭', 1500);
  });
}
function updateDockSummary() {
  updateCanvasSpec();
  const label = $('genText');
  if (label) label.textContent = S.generating ? '正在生成' : isApiMode()
    ? (API_STATE.key && API_STATE.baseUrl ? '生成图片' : '配置在线绘图')
    : S.host ? '生成图片' : '连接电脑';
  const el = $('genMeta');
  if (!el) return;
  if (S.generating) {
    el.textContent = isApiMode() ? '正在连接在线模型，请稍候…' : '正在生成，请稍候…';
    return;
  }
  if (isApiMode()) {
    if (!API_STATE.key) { el.textContent = '先到设置填写接口地址和 Key'; return; }
    const id = selectedApiModel();
    const shortNames = {
      'nai-diffusion-5-full': 'NAI V5 Full',
      'nai-diffusion-5-curated': 'NAI V5 Curated',
      'nai-diffusion-furry-3': 'NAI Furry V3',
      'gpt-image-2.6-flare': 'GPT Image 2.6',
      'gpt-image-2.6-sunburst': 'GPT Image 2.6',
      'seedream-5.5': 'Seedream 5.5',
      'nano-banana-3': 'Nano Banana 3',
    };
    const name = shortNames[id] || id;
    const count = Math.max(1, parseInt(S.batch, 10) || 1);
    const cost = isNaiModel(id) ? (' · 约 ¥' + (0.10 * count).toFixed(2) + (count > 1 ? ' / ' + count + ' 张' : '')) : '';
    el.textContent = apiProviderLabel() + ' · ' + name + cost;
    return;
  }
  if (!S.host) { el.textContent = 'ComfyUI 尚未连接电脑'; return; }
  const m = getSelectedModel();
  let name = '等待载入模型';
  if (m) {
    if (m.profile && m.profile.label) name = m.profile.label.replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').split(' · ')[0];
    else name = friendlyModelName(m.name).replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').split(' · ')[0];
  }
  const comfyCount = Math.max(1, parseInt(S.batch, 10) || 1);
  el.textContent = 'ComfyUI · ' + name + ' · ' + comfyCount + ' 张';
}

function showPage(name) {
  const prev = document.body.dataset.page || 'draw';
  const page = $('page-' + name);
  if (!page || prev === name) return;
  if (prev === 'settings') leaveDrawingSetup();
  if (name === 'settings') window._studioSettingsReturnPage = prev;
  if (document.activeElement && document.activeElement.closest('.page')) document.activeElement.blur();
  $('page-' + prev).classList.remove('active');
  page.classList.add('active');
  document.body.dataset.page = name;
  // The embedded editor is already moving with the Studio shell.
  if (window === window.parent) {
    const order = ['draw','artists','tags','chat','history','workflows','console','settings'];
    StudioMotion.enter(page, order.indexOf(name) > order.indexOf(prev) ? 1 : -1);
  }
  document.querySelectorAll('.nav-item').forEach(item => {
    const current = item.dataset.page === name;
    item.classList.toggle('active', current);
    if (current) item.setAttribute('aria-current','page');
    else item.removeAttribute('aria-current');
  });
  if (name === 'draw') {
    updateCanvasSpec();
    if (S.needsFit) fitImage();
  }
  if (name === 'artists') updateLabSpec();
  if (name === 'settings') jumpSettings(prev === 'chat' ? prev : 'draw');
  if (name === 'tags') { renderCatChips(); renderTags(); }
  if (name === 'history' && historyViewKey !== currentHistoryKey()) renderHistory();
  if (typeof llmHandlePageChange === 'function') llmHandlePageChange(name, prev);
  if (name === 'artists' && typeof window.artistLabOnShow === 'function') { try { window.artistLabOnShow(); } catch (e) { } }
  updateBrandContext();
  window.deskTools?.changed(name);
}

// ===== 连接 =====
// 保存历史可用 IP，换网络时自动尝试
function getHostHistory() {
  try {
    const list = JSON.parse(localStorage.getItem('comfy_hosts') || '[]');
    return Array.isArray(list) ? list.filter(h => typeof h === 'string' && h.trim()).slice(0, 6) : [];
  } catch (e) { return []; }
}
function rememberHost(h) {
  let hist = getHostHistory().filter(x => x !== h);
  hist.unshift(h);
  hist = hist.slice(0, 6);
  localStorage.setItem('comfy_hosts', JSON.stringify(hist));
}

async function tryHost(host) {
  try {
    const r = await fetch('http://' + host + '/system_stats', { signal: AbortSignal.timeout(10000), cache: 'no-store' });
    if (r.ok) {
      const j = await r.json();
      return { ok: true, name: j.devices?.[0]?.name || 'GPU' };
    }
  } catch (e) { }
  return { ok: false };
}

async function checkConn() {
  if (!S.host) { updateConn(false, '未设置地址'); return false; }

  // 先试当前地址
  let r = await tryHost(S.host);
  if (r.ok) {
    updateConn(true, '已连接 · ' + r.name);
    rememberHost(S.host);
    return true;
  }

  // 失败则试历史地址（换 WiFi/热点时 IP 会变）
  const hist = getHostHistory();
  for (const h of hist) {
    if (h === S.host) continue;
    r = await tryHost(h);
    if (S.generating) return false;
    if (r.ok) {
      S.host = h;
      localStorage.setItem('comfy_host', h);
      const box = $('hostBox');
      if (box) box.value = h;
      updateConn(true, '已自动切换 · ' + r.name);
      toast('地址变了，已自动切到 ' + h);
      return true;
    }
  }

  updateConn(false, '连不上 ' + S.host);
  return false;
}

function updateConn(ok, text) {
  const el = $('conn');
  el.textContent = text;
  el.className = 'conn ' + (ok ? 'on' : 'off');
}

function saveHost() {
  if (S.generating || window.COMFY_GENERATION_LOCK) return toast('请等本次生成结束后再更换连接');
  let h = $('hostBox').value.trim();
  if (!h) { toast('请输入地址'); return; }
  h = h.replace(/^https?:\/\//, '').replace(/\/$/, '');
  if (!h.includes(':')) h += ':8188';
  S.host = h;
  localStorage.setItem('comfy_host', h);
  rememberHost(h);
  showLoading('连接中…');
  checkConn().then(ok => {
    hideLoading();
    if (ok) {
      toast('✅ 连接成功');
      finishDrawingSetup('comfy');
      loadRemoteCatalog();
    } else {
      toast('❌ 连不上，检查 IP 和端口');
    }
  });
}

// 只重试本人保存过的地址，不猜测电脑 IP 或探测其他设备。
async function autoDetect() {
  if (S.generating || window.COMFY_GENERATION_LOCK) return toast('请等本次生成结束后再更换连接');
  const addresses = [...new Set([S.host, ...getHostHistory()].filter(Boolean))];
  if (!addresses.length) {
    toast('还没有保存过地址，请先填写电脑的 ComfyUI 地址');
    return;
  }
  showLoading('正在检查已保存的地址…');
  try {
    const results = await Promise.all(addresses.map(tryHost));
    const i = results.findIndex(r => r.ok);
    if (i === -1) {
      toast('已保存的地址均无法连接，请检查电脑地址和端口');
      return;
    }
    if (S.generating || window.COMFY_GENERATION_LOCK) return;
    S.host = addresses[i];
    $('hostBox').value = S.host;
    localStorage.setItem('comfy_host', S.host);
    rememberHost(S.host);
    updateConn(true, '已连接 · ' + results[i].name);
    toast('已连接 ' + S.host);
    finishDrawingSetup('comfy');
    loadRemoteCatalog();
  } finally {
    hideLoading();
  }
}

// ===== 模型列表：checkpoint + Qwen/Krea2/ZImage 专用引擎 =====
function getLoraFamily(name) {
  const normalized = String(name || '').replace(/\\/g, '/').toLowerCase();
  const leaf = normalized.split('/').pop();
  if (leaf.includes('krea2')) return 'krea2';
  if (leaf.includes('qwen') || leaf === 'hmfemme_v1.safetensors') return 'qwen';
  if (leaf.includes('zimage') || leaf.includes('z_image') ||
      leaf === 'anatomy_v1_3.safetensors' || leaf === 'realisticpenis_v1.safetensors') return 'zimage';
  return 'sdxl';
}

function familyLabel(family) {
  return ({ sdxl: 'SDXL / Illustrious', qwen: 'Qwen', krea2: 'Krea2', zimage: 'Z-Image' })[family] || family;
}

function getSelectedModel() {
  const sel = $('ckptBox');
  const o = sel && sel.options && sel.options[sel.selectedIndex];
  if (!o) return null;
  const kind = o.dataset.kind || 'ckpt';
  const name = o.dataset.name || o.value;
  const id = o.dataset.profile || '';
  return {
    kind, name, id,
    family: o.dataset.family || 'sdxl',
    profile: id ? MODEL_PROFILES[id] : null,
  };
}

function saveCurrentFamilyLoras() {
  try {
    localStorage.setItem('comfy_loras_' + S.currentModelFamily, JSON.stringify(S.activeLoras || []));
  } catch (e) { }
}

function restoreFamilyLoras(family) {
  let saved = null;
  try {
    let raw = localStorage.getItem('comfy_loras_' + family);
    if (raw === null && family === 'sdxl') raw = localStorage.getItem('comfy_loras');
    if (raw !== null) saved = JSON.parse(raw);
  } catch (e) { }
  const source = saved !== null ? saved : (FAMILY_LORA_DEFAULTS[family] || []);
  S.activeLoras = Array.isArray(source) ? source.filter(x => x && x.name) : [];
  if (S.allLoras.length) S.activeLoras = S.activeLoras.filter(x => S.allLoras.includes(x.name));
}

function setSelectValue(id, value) {
  const el = $(id);
  if (!el) return;
  for (let i = 0; i < el.options.length; i++) {
    if (el.options[i].value === value) { el.selectedIndex = i; break; }
  }
  if (el._syncLabel) el._syncLabel();
}

function applyModelDefaults(model) {
  const p = model.profile;
  if (p) {
    $('stepsBox').value = p.steps;
    $('cfgBox').value = p.cfg;
    setSelectValue('samplerBox', p.sampler);
    setSelectValue('schedBox', p.scheduler);
  } else if (model.family === 'sdxl') {
    $('stepsBox').value = 30;
    $('cfgBox').value = 6;
    setSelectValue('samplerBox', 'euler_ancestral');
    setSelectValue('schedBox', 'normal');
  }
}

function updateModelHint() {
  const el = $('modelHint');
  if (!el) return;
  const m = getSelectedModel();
  if (!m) { el.textContent = '连接后自动载入全部本地模型'; return; }
  if (m.profile) {
    const extra = m.profile.requiredLora ? ' · 自动附带 5 步加速 LoRA' : '';
    el.textContent = familyLabel(m.family) + ' 专用流程 · ' + m.profile.steps + ' 步 / CFG ' + m.profile.cfg + extra;
  } else if (m.name.toLowerCase().includes('kimeo_style')) {
    el.textContent = 'Kimeo 自炼底模 · 可在 LoRA 面板选择 kimeo_style 自炼 LoRA';
  } else {
    el.textContent = 'SDXL 整合模型 · 通用内置流程';
  }
  updateDockSummary();
}

function onModelChange(isInitial) {
  if (S.loraLockedByWorkflow) return;
  const model = getSelectedModel();
  if (!model) return;
  if (!isInitial) saveCurrentFamilyLoras();
  S.currentModelFamily = model.family;
  restoreFamilyLoras(model.family);
  applyModelDefaults(model);
  try {
    const sel = $('ckptBox');
    const o = sel && sel.options[sel.selectedIndex];
    if (o) localStorage.setItem('comfy_model_value', o.value);
  } catch (e) { }
  renderActiveLoras();
  updateModelHint();
}

function friendlyModelName(name) {
  const leaf = String(name || '').replace(/\\/g, '/').split('/').pop();
  const low = leaf.toLowerCase();
  if (String(name).includes('kimeo_style')) return '🖌 Kimeo 自炼 · ' + leaf.replace('.safetensors', '');
  if (low.includes('realvisxl')) return '📷 RealVisXL · 写实摄影';
  if (low.includes('lustify')) return '📷 Lustify · 生活照';
  if (low.includes('bigasp')) return '📷 bigASP · 写实人体';
  if (low.includes('noobai')) return '🖌 NoobAI · 二次元厚涂';
  if (low.includes('illustrious')) return '🖌 Illustrious · 动漫插画';
  if (low.includes('pony')) return '🖌 Pony V6 · 动漫厚涂';
  return '📦 ' + leaf.replace('.safetensors', '');
}

async function fetchNodeOptions(node, field) {
  try {
    const r = await fetch(api('/object_info/' + node), { signal: AbortSignal.timeout(12000), cache: 'no-store' });
    if (!r.ok) return [];
    const j = await r.json();
    return j[node]?.input?.required?.[field]?.[0] || [];
  } catch (e) {
    console.warn(node + ' 列表失败', e);
    return [];
  }
}

async function loadRemoteCatalog() {
  if (!S.host) return;
  try {
    await Promise.allSettled([loadModels(), loadSamplers(), loadWorkflows(), loadLoras()]);
    S.catalogLoaded = true;
    renderActiveLoras();
    updateModelHint();
  } catch (e) { console.warn('远端目录刷新失败', e); }
}

async function loadModels() {
  if (!S.host) return;
  try {
    const [ckpts, unets, ggufs] = await Promise.all([
      fetchNodeOptions('CheckpointLoaderSimple', 'ckpt_name'),
      fetchNodeOptions('UNETLoader', 'unet_name'),
      fetchNodeOptions('UnetLoaderGGUF', 'unet_name'),
    ]);
    if (!ckpts.length && !unets.length && !ggufs.length) return;

    const sel = $('ckptBox');
    sel.innerHTML = '';

    const addOption = (value, text, kind, name, family, profileId) => {
      const o = document.createElement('option');
      o.value = value;
      o.textContent = text;
      o.dataset.kind = kind;
      o.dataset.name = name;
      o.dataset.family = family;
      if (profileId) o.dataset.profile = profileId;
      sel.appendChild(o);
    };

    // 分离式引擎排在最前，避免只看到 checkpoint。
    const profileEntries = [
      ['qwen21', unets], ['qwen21turbo', unets], ['krea2', unets], ['zimage', ggufs],
    ];
    for (const [id, pool] of profileEntries) {
      const p = MODEL_PROFILES[id];
      if (p && pool.includes(p.name)) addOption('profile::' + id, p.label, 'profile', p.name, p.family, id);
    }

    ckpts.filter(n => !/animagine-xl-4\.0/i.test(n)).sort().forEach(n => {
      addOption('ckpt::' + n, friendlyModelName(n), 'ckpt', n, 'sdxl', '');
    });

    const wanted = localStorage.getItem('comfy_model_value') || '';
    let idx = -1;
    for (let i = 0; i < sel.options.length; i++) {
      if (sel.options[i].value === wanted || sel.options[i].dataset.name === wanted) { idx = i; break; }
    }
    if (idx < 0) {
      for (let i = 0; i < sel.options.length; i++) {
        if ((sel.options[i].dataset.name || '').toLowerCase().includes('illustrious-x')) { idx = i; break; }
      }
    }
    sel.selectedIndex = idx >= 0 ? idx : 0;
    onModelChange(true);
    if (sel._syncLabel) sel._syncLabel();
  } catch (e) { console.warn('模型列表加载失败', e); }
}

// ===== 分辨率 =====
function initSizes() {
  const sel = $('sizeSelect');
  SIZES.forEach((s, i) => {
    const o = document.createElement('option');
    o.value = i; o.textContent = s[0];
    sel.appendChild(o);
  });
  sel.selectedIndex = 0;
  if (sel._syncLabel) sel._syncLabel();
}

function onSizeChange() {
  const s = SIZES[$('sizeSelect').selectedIndex];
  if (!s || s[1] === 0) return;
  $('wBox').value = s[1];
  $('hBox').value = s[2];
  updateCanvasSpec();
}

// ===== ComfyUI WebSocket 真实进度 =====
function ensureClientId() {
  if (!S.clientId) {
    try {
      S.clientId = (window.crypto && crypto.randomUUID)
        ? crypto.randomUUID()
        : ('mobile-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10));
    } catch (e) {
      S.clientId = 'mobile-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
    }
    try { localStorage.setItem('comfy_client_id', S.clientId); } catch (e) { }
  }
  return S.clientId;
}

function progressSocketUrl() {
  const raw = String(S.host || '').trim();
  const secure = /^https:\/\//i.test(raw);
  const host = raw.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  return (secure ? 'wss://' : 'ws://') + host + '/ws?clientId=' + encodeURIComponent(ensureClientId());
}

async function ensureProgressSocket() {
  ensureClientId();
  if (S.progressWs && (S.progressWs.readyState === 0 || S.progressWs.readyState === 1)) return true;
  if (typeof WebSocket === 'undefined') return false;
  return new Promise(resolve => {
    let done = false;
    const finish = ok => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(ok);
    };
    let ws;
    const timer = setTimeout(() => finish(false), 2500);
    try {
      ws = new WebSocket(progressSocketUrl());
      S.progressWs = ws;
      ws.onopen = () => finish(true);
      ws.onmessage = handleProgressMessage;
      ws.onerror = () => finish(false);
      ws.onclose = () => {
        if (S.progressWs === ws) S.progressWs = null;
        finish(false);
      };
    } catch (e) {
      S.progressWs = null;
      finish(false);
    }
  });
}

function closeProgressSocket() {
  const ws = S.progressWs;
  S.progressWs = null;
  if (ws) {
    try { ws.onclose = null; ws.close(); } catch (e) { }
  }
}

function progressSamplerIds(wf) {
  const names = new Set(['KSampler', 'KSamplerAdvanced', 'SamplerCustom', 'SamplerCustomAdvanced']);
  return Object.keys(wf || {}).filter(id => names.has(wf[id] && wf[id].class_type));
}

function setProgressPlan(promptId, wf) {
  S.progress = {
    promptId: promptId,
    nodeIds: progressSamplerIds(wf),
    nodeId: null,
    value: 0,
    max: 0,
    states: {},
    lastEventAt: 0,
    createdAt: Date.now(),
    done: false,
  };
}

function handleProgressMessage(ev) {
  const p = S.progress;
  if (!p || typeof ev.data !== 'string') return;
  let msg;
  try { msg = JSON.parse(ev.data); } catch (e) { return; }
  const data = msg.data || {};
  if (p.promptId && data.prompt_id && data.prompt_id !== p.promptId) return;

  if (msg.type === 'progress_state') {
    const nodes = data.nodes || {};
    p.states = nodes;
    let running = null;
    for (const key in nodes) {
      const n = nodes[key] || {};
      if (String(n.state || '').toLowerCase() === 'running') { running = n; break; }
    }
    if (running) {
      p.nodeId = String(running.node_id || running.real_node_id || running.display_node_id || p.nodeId || '');
      p.value = Number(running.value) || 0;
      p.max = Number(running.max) || 0;
    }
    p.lastEventAt = Date.now();
  } else if (msg.type === 'progress') {
    if (data.node !== undefined) p.nodeId = String(data.node);
    p.value = Number(data.value) || 0;
    p.max = Number(data.max) || 0;
    p.lastEventAt = Date.now();
  } else if (msg.type === 'executing') {
    if (data.node !== null && data.node !== undefined) {
      const id = String(data.node);
      if (p.nodeIds.includes(id)) {
        p.nodeId = id;
        p.lastEventAt = Date.now();
      }
    }
  } else if (msg.type === 'execution_success' || msg.type === 'execution_error' || msg.type === 'execution_interrupted') {
    p.done = true;
    p.lastEventAt = Date.now();
  }
}

function getProgressInfo(promptId) {
  const p = S.progress;
  if (!p || p.promptId !== promptId) return null;
  if (p.done) return { percent: 96, label: '解码 / 保存图片中…', detail: '' };

  const now = Date.now();
  const wsOpen = S.progressWs && S.progressWs.readyState === 1;
  if (p.lastEventAt && !wsOpen && now - p.lastEventAt > 15000) return null;
  const entries = Object.values(p.states || {});
  const running = entries.find(n => String((n || {}).state || '').toLowerCase() === 'running');
  const finishedIds = new Set();
  entries.forEach(n => {
    if (String((n || {}).state || '').toLowerCase() === 'finished') {
      finishedIds.add(String(n.node_id || n.real_node_id || n.display_node_id || ''));
    }
  });

  const total = Math.max(1, p.nodeIds.length);
  if (running) {
    p.nodeId = String(running.node_id || running.real_node_id || running.display_node_id || p.nodeId || '');
    p.value = Number(running.value) || 0;
    p.max = Number(running.max) || 0;
  }

  if (!p.lastEventAt) {
    if (now - p.createdAt < 12000) {
      return { percent: 2, label: '加载模型 / 编码提示词…', detail: '已等待 ' + Math.round((now - p.createdAt) / 1000) + 's' };
    }
    return null;
  }

  let stage = p.nodeIds.indexOf(String(p.nodeId || ''));
  if (stage < 0) {
    const doneStages = p.nodeIds.filter(id => finishedIds.has(String(id))).length;
    const overall = Math.min(1, doneStages / total);
    const percent = Math.max(2, Math.min(96, Math.round(2 + overall * 94)));
    return {
      percent,
      label: doneStages >= total ? '解码 / 保存图片中…' : ('准备下一阶段（' + doneStages + '/' + total + '）'),
      detail: ''
    };
  }

  const frac = p.max > 0 ? Math.max(0, Math.min(1, p.value / p.max)) : 0;
  const overall = (stage + frac) / total;
  const percent = Math.max(2, Math.min(96, Math.round(2 + overall * 94)));
  const step = p.max > 0 ? (' · ' + Math.round(p.value) + '/' + Math.round(p.max)) : '';
  return {
    percent,
    label: '采样中（阶段 ' + (stage + 1) + '/' + total + '）' + step,
    detail: ''
  };
}

// ===== 工作流构建 =====
function buildProfileWorkflow(model, params) {
  const p = model.profile;
  const wf = {};
  const loaderInputs = p.loader === 'UNETLoader'
    ? { unet_name: p.name, weight_dtype: 'default' }
    : { unet_name: p.name };
  wf['1'] = { class_type: p.loader, inputs: loaderInputs };
  wf['3'] = { class_type: 'CLIPLoader', inputs: { clip_name: p.clip, type: p.clipType } };
  wf['4'] = { class_type: 'VAELoader', inputs: { vae_name: p.vae } };

  const loras = [];
  if (p.requiredLora) loras.push({ name: p.requiredLora.name, weight: p.requiredLora.weight, required: true });
  for (const l of (S.activeLoras || [])) {
    if (!l || !l.name || getLoraFamily(l.name) !== p.family) continue;
    if (p.requiredLora && l.name === p.requiredLora.name) continue;
    loras.push({ name: l.name, weight: Number(l.weight) || 0.6 });
  }

  let lastModel = ['1', 0];
  let nid = 20;
  for (const l of loras) {
    wf[String(nid)] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: { model: lastModel, lora_name: l.name, strength_model: l.weight },
    };
    lastModel = [String(nid), 0];
    nid++;
  }

  let posRef, negRef;
  if (p.family === 'qwen') {
    wf['5'] = {
      class_type: 'TextEncodeQwenImage21',
      inputs: { clip: ['3', 0], prompt: params.pos, negative_prompt: params.neg, resolution: 1024 },
    };
    posRef = ['5', 0]; negRef = ['5', 1];
  } else {
    wf['5'] = { class_type: 'CLIPTextEncode', inputs: { text: params.pos, clip: ['3', 0] } };
    wf['6'] = { class_type: 'CLIPTextEncode', inputs: { text: params.neg, clip: ['3', 0] } };
    posRef = ['5', 0]; negRef = ['6', 0];
  }

  wf['7'] = {
    class_type: 'EmptySD3LatentImage',
    inputs: { width: params.w, height: params.h, batch_size: Math.max(1, Math.min(8, params.batchSize)) },
  };
  wf['8'] = {
    class_type: 'KSampler',
    inputs: {
      model: lastModel, positive: posRef, negative: negRef, latent_image: ['7', 0],
      seed: params.seed, steps: params.steps, cfg: params.cfg,
      sampler_name: params.sampler, scheduler: params.scheduler, denoise: 1.0,
    },
  };
  wf['9'] = { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['4', 0] } };
  wf['10'] = { class_type: 'SaveImage', inputs: { images: ['9', 0], filename_prefix: 'mobile_' + model.id } };
  return wf;
}

function buildWorkflow(forceBatch) {
  let w = parseInt($('wBox').value) || 832;
  let h = parseInt($('hBox').value) || 1216;
  w = Math.max(64, Math.min(2048, Math.floor(w / 32) * 32));
  h = Math.max(64, Math.min(2048, Math.floor(h / 32) * 32));
  $('wBox').value = w; $('hBox').value = h;

  const pos = $('posBox').value.trim();
  const neg = S.isDual
    ? (($('dualNegBox') && $('dualNegBox').value.trim()) || '')
    : $('negBox').value.trim();
  const steps = parseInt($('stepsBox').value) || 30;
  const cfg = parseFloat($('cfgBox').value) || 6;
  let seed = parseInt($('seedBox').value);
  // 按 afterGen 模式决定这一张用什么种子
  if (isNaN(seed) || seed < 0) {
    // -1 = 每次随机
    seed = Math.floor(Math.random() * 2147483647);
  } else if (S.afterGen === 'randomize') {
    // 有固定值但模式是 randomize → 也随机
    seed = Math.floor(Math.random() * 2147483647);
  }
  // fixed / increment / decrement 直接用框里的值
  const selectedModel = getSelectedModel();
  const ckpt = selectedModel ? selectedModel.name : 'Illustrious-XL-v1.1.safetensors';
  const sampler = $('samplerBox').value || 'euler_ancestral';
  const scheduler = $('schedBox').value || 'normal';

  // ===== 模式 A：外部工作流 =====
  if (S.curWfJson) {
    // 双人分区：按 title 传多个文本
    let overrides = null;
    if (S.isDual) {
      const b = $('baseBox'), l = $('leftBox'), r = $('rightBox'), dn = $('dualNegBox');
      overrides = {
        '【基础】': b ? b.value.trim() : '',
        '【左】':   l ? l.value.trim() : '',
        '【右】':   r ? r.value.trim() : '',
        '【负向】': dn ? dn.value.trim() : '',
      };
    }
    const apiWf = WF.convert(S.curWfJson, {
      positive: pos,
      negative: neg,
      width: w,
      height: h,
      seed: seed,
      ckpt: null,
      steps: steps,
      cfg: cfg,
      sampler: null,
      scheduler: null,
      loraWeights: S.workflowLoraWeights || {},
      textOverrides: overrides,
      batch: (forceBatch || S.batch),
    });
    return { wf: apiWf, seed, w, h, mode: 'workflow' };
  }

  // 分离式模型：自动拼出 Qwen / Krea2 / Z-Image 的完整专用流程。
  if (selectedModel && selectedModel.kind === 'profile' && selectedModel.profile) {
    const wf = buildProfileWorkflow(selectedModel, {
      pos, neg, w, h, seed, steps, cfg, sampler, scheduler,
      batchSize: (forceBatch || S.batch),
    });
    return { wf, seed, w, h, mode: 'profile' };
  }

  // ===== 模式 B：内置模板（含 LoRA 链）=====
  const wf = {
    "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: ckpt } },
    "3": { class_type: "CLIPTextEncode", inputs: { text: pos, clip: ["1", 1] } },
    "4": { class_type: "CLIPTextEncode", inputs: { text: neg, clip: ["1", 1] } },
    "5": { class_type: "EmptyLatentImage", inputs: { width: w, height: h, batch_size: (forceBatch || S.batch) } },
    "7": { class_type: "VAEDecode", inputs: { samples: [], vae: ["1", 2] } },
    "8": { class_type: "SaveImage", inputs: { images: ["7", 0], filename_prefix: "mobile" } },
  };

  // LoRA 链
  let lastModel = ["1", 0];
  let lastClip = ["1", 1];
  let nid = 2;
  for (const l of S.activeLoras) {
    wf[String(nid)] = {
      class_type: "LoraLoader",
      inputs: {
        model: lastModel,
        clip: lastClip,
        lora_name: l.name,
        strength_model: l.weight,
        strength_clip: l.weight,
      }
    };
    lastModel = [String(nid), 0];
    lastClip = [String(nid), 1];
    nid++;
  }

  // KSampler
  const ksId = nid++;
  wf[String(ksId)] = {
    class_type: "KSampler",
    inputs: {
      model: lastModel,
      positive: ["3", 0],
      negative: ["4", 0],
      latent_image: ["5", 0],
      seed: seed,
      steps: steps,
      cfg: cfg,
      sampler_name: sampler,
      scheduler: scheduler,
      denoise: 1.0
    }
  };
  wf["7"].inputs.samples = [String(ksId), 0];

  return { wf, seed, w, h, mode: 'builtin' };
}

// ===== 生成 =====
async function generate() {
  if (S.generating) return;
  // 在线试画和主绘图共用一把生成锁，覆盖连接检测等待期，防止连续点击并发计费。
  if (window.COMFY_GENERATION_LOCK) {
    toast(window.COMFY_GENERATION_LOCK === 'artists' ? '画师试验台正在试画，请稍候或到那里中止' : '主绘图正在生成，请稍候');
    return;
  }
  window.COMFY_GENERATION_LOCK = 'draw';
  if (typeof window.syncArtistLabBusy === 'function') { try { window.syncArtistLabBusy(); } catch (e) { } }
  try {
  if (isApiMode()) { await generateOnline(); return; }
  if (!S.host) return openDrawingSetup('draw', 'comfy');
  let pos = '';
  if (S.isDual) {
    const b = $('baseBox'), l = $('leftBox'), r = $('rightBox');
    for (const cfg of DUAL_BOXES.slice(0, 3)) {
      const field = $(cfg.id);
      if (!field.value.trim()) {
        setActiveDualBox(cfg.id, cfg.name);
        revealDrawEditor();
        field.focus();
        toast('请填写' + cfg.name + '提示词');
        return;
      }
    }
    pos = b.value.trim() + ', ' + l.value.trim() + ', ' + r.value.trim();
  } else {
    pos = $('posBox').value.trim();
    if (!pos) { toast('正向提示词为空'); $('posBox').focus(); return; }
  }

  // 连接检测：最多重试 3 次（ComfyUI 忙时可能短暂无响应）
  let connOk = false;
  for (let i = 0; i < 3; i++) {
    connOk = await checkConn();
    if (connOk) break;
    if (i < 2) {
      setStatus('连接检测中… (' + (i+2) + '/3)');
      await new Promise(r => setTimeout(r, 1200));
    }
  }
  if (!connOk) {
    toast('ComfyUI 连不上（试了 3 次）', 3000);
    setStatus('连不上 ComfyUI');
    return;
  }

  // ===== 记录本次生成的全部参数（给历史用）=====
  const negNow = S.isDual
      ? (($('dualNegBox') && $('dualNegBox').value.trim()) || '')
      : (($('negBox') && $('negBox').value.trim()) || '');
  S.lastGen = {
      pos: pos,
      neg: negNow,
      steps: parseInt($('stepsBox').value) || 30,
      cfg: parseFloat($('cfgBox').value) || 6.5,
      w: parseInt($('wBox').value) || 832,
      h: parseInt($('hBox').value) || 1216,
      seed: parseInt($('seedBox').value) || -1,
      ckpt: (getSelectedModel() && getSelectedModel().name) || '',
      sampler: ($('samplerBox') && $('samplerBox').value) || '',
      scheduler: ($('schedBox') && $('schedBox').value) || '',
      workflow: ($('wfBox') && $('wfBox').selectedIndex > 0)
                  ? ($('wfBox').options[$('wfBox').selectedIndex].text || '') : '',
      loras: S.curWfJson
        ? ((S.curWorkflow && S.curWorkflow.info && S.curWorkflow.info.loraDetails) || []).map(d => ({
            name: d.fileName, w: Number(S.workflowLoraWeights[d.nodeId]), nodeId: d.nodeId
          }))
        : (S.activeLoras || []).map(x => ({ name: x.name, w: Number(x.weight) })),
      isDual: !!S.isDual,
      base: (S.isDual && $('baseBox')) ? $('baseBox').value.trim() : '',
      left: (S.isDual && $('leftBox')) ? $('leftBox').value.trim() : '',
      right: (S.isDual && $('rightBox')) ? $('rightBox').value.trim() : '',
      batch: S.batch,
      queueMode: !!S.queueMode,
  };

  beginDrawPreview();
  S.generating = true;
  S.stopRequested = false;
  S.currentPromptId = null;
  S.directRun = {};
  S.directQueueUrl = api('/queue');
  updateDockSummary();
  $('genBtn').disabled = true;
  $('stopBtn').style.display = 'flex';
  $('saveBtn').style.display = 'none';   // 生成中隐藏，防止存到旧图
  $('progressBar').style.width = '0%';
  setStatus('提交中…');
  try {
    await ensureProgressSocket();
    if (S.stopRequested) return;
    if (S.queueMode && S.batch > 1) {
      const files = await queuedGenerate();
      if (files.length && !S.stopRequested) {
        setStatus('完成 ' + files.length + ' 张（排队）');
        toast('已完成 ' + files.length + ' 张', 2500);
      }
      return;
    }
    const { wf, seed, w, h } = buildWorkflow();
    const pid = await submitDirectPrompt(wf);
    if (S.stopRequested) return;
    setStatus('已提交，生成中…');
    await pollResult(pid, seed, w, h);
  } catch (e) {
    if (!S.stopRequested) {
      toast('失败: ' + e.message);
      setStatus('失败: ' + e.message);
    }
  } finally {
    closeProgressSocket();
    S.currentPromptId = null;
    S.generating = false;
    updateDockSummary();
    $('genBtn').disabled = false;
    $('stopBtn').style.display = 'none';
  }
  } finally {
    if (window.COMFY_GENERATION_LOCK === 'draw') window.COMFY_GENERATION_LOCK = null;
    if (typeof window.syncArtistLabBusy === 'function') { try { window.syncArtistLabBusy(); } catch (e) { } }
  }
}

async function submitDirectPrompt(wf) {
  S.currentPromptId = null;
  if (S.stopRequested || S.directQueueUrl !== api('/queue')) throw new Error('连接已改变，请重新提交');
  const r = await fetch(api('/prompt'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: wf, client_id: ensureClientId() }),
    signal: AbortSignal.timeout(60000)
  });
  if (!r.ok) throw new Error('提交失败 HTTP ' + r.status);
  const {prompt_id: pid} = await r.json();
  if (S.stopRequested) return null;
  if (typeof pid !== 'string' || !pid.trim()) throw new Error('未收到任务编号，请先检查电脑队列');
  S.currentPromptId = pid;
  setProgressPlan(pid, wf);
  return pid;
}

async function pollResult(pid, seed, w, h) {
  const t0 = Date.now();

  // 预估耗时
  const pxFactor = Math.max(0.4, Math.min(2.5, (w * h) / (832 * 1216)));
  const steps = parseInt($('stepsBox').value) || 30;
  const baseTime = steps * 0.75 * pxFactor;
  const estimated = Math.max(8, baseTime + (S.batch - 1) * baseTime * 0.35);

  // 超时：预估的 6 倍，最少 3 分钟，最多 15 分钟
  const hardTimeout = Math.min(900000, Math.max(180000, estimated * 6000));

  let tick = 0;
  let missingCount = 0;      // 连续几次既不在队列也不在历史
  let netErrCount = 0;       // 连续网络错误次数
  let stalledWarned = false; // 卡住预警只弹一次
  let lastQueueCheck = 0;
  let queueState = '';

  while (Date.now() - t0 < hardTimeout) {
    if (S.stopRequested) return;
    await new Promise(r => setTimeout(r, 1000));
    if (S.stopRequested) return;
    tick++;

    const sec = (Date.now() - t0) / 1000;

    // ===== 查历史 =====
    try {
      const r = await fetch(api('/history/' + pid), { signal: AbortSignal.timeout(12000) });
      const j = await r.json();
      if (S.stopRequested) return;
      const entry = j[pid];

      if (entry) {
        netErrCount = 0;
        // 检查是否出错
        const st = entry.status || {};
        if (st.status_str === 'error') {
          setStatus('生成出错');
          toast('ComfyUI 报错了，看电脑上的控制台');
          return;
        }

        const urls = [];
        for (const k in (entry.outputs || {})) {
          const imgs = entry.outputs[k].images;
          if (imgs && imgs.length) {
            imgs.forEach(im => {
              urls.push({
                filename: im.filename,
                url: api('/view?filename=' + encodeURIComponent(im.filename) + '&type=output')
              });
            });
          }
        }
        if (urls.length) {
          await showBatchResult(urls, seed, w, h);
          return;
        }
        // 有 entry 但没图 → 可能出错
        setStatus('生成出错（没有输出图片）');
        toast('没拿到图片，可能工作流有问题');
        return;
      }
    } catch (e) {
      // 网络抖动：计数，但连续太多次才放弃
      netErrCount = (netErrCount || 0) + 1;
      if (netErrCount > 20) {
        setStatus('网络持续失败，已放弃');
        toast('网络断了太多次，请检查手机和电脑的连接', 3000);
        return;
      }
    }

    // ===== 每 4 秒查一次队列：任务还在吗 =====
    if (sec - lastQueueCheck >= 4) {
      lastQueueCheck = sec;
      try {
        const qr = await fetch(api('/queue'), { signal: AbortSignal.timeout(10000) });
        const q = await qr.json();
        if (S.stopRequested) return;

        const inRunning = (q.queue_running || []).some(item => item[1] === pid);
        const inPending = (q.queue_pending || []).some(item => item[1] === pid);

        if (inRunning || inPending) {
          missingCount = 0;
          queueState = inRunning ? 'running' : 'pending';
        } else {
          missingCount++;
          // 连续两次查不到 → 任务丢了
          if (missingCount >= 2) {
            setStatus('任务已丢失');
            toast('任务不在 ComfyUI 队列里了，可能已崩溃或被清空，请重新生成', 3500);
            return;
          }
        }
      } catch (e) {
        // 队列查询失败不判定丢失（可能只是网络问题）
      }
    }

    // ===== 进度显示：优先 ComfyUI WebSocket 真实步数，断线时才回退到时间估算 =====
    const real = getProgressInfo(pid);
    let pct;
    let statusText;
    if (real) {
      pct = real.percent;
      statusText = real.label + (real.detail ? '  ' + real.detail : '') + '  ' + Math.round(sec) + 's';
    } else if (queueState === 'pending') {
      pct = 1;
      statusText = '排队等待前面的任务  ' + Math.round(sec) + 's';
    } else {
      pct = Math.min(95, sec / estimated * 95);
      const left = sec < estimated ? ('  剩约 ' + Math.max(1, Math.round(estimated - sec)) + 's') : '';
      const batchInfo = S.batch > 1 ? ('  ×' + S.batch) : '';
      statusText = '生成中（预计）' + batchInfo + '  ' + Math.round(sec) + 's' + left;
    }
    $('progressBar').style.width = pct + '%';

    // 超过预估 3 倍还没好 → 提示可能卡住
    if (!stalledWarned && sec > estimated * 3) {
      stalledWarned = true;
      setStatus('⚠ 已超时 ' + Math.round(sec) + 's，可能卡住了');
      toast('可停止等待；只会移除本次仍在排队的任务', 3500);
    } else if (!stalledWarned) {
      setStatus(statusText);
    }
  }

  setStatus('超时，已停止等待');
  toast('等待超时，请先检查电脑队列，避免重复提交');
}


async function showResult(filename, seed, w, h, skipHistory) {
  const remoteUrl = serverImageUrl(filename);
  let url = await cachedImageUrlAsync(filename) || remoteUrl;
  const img = $('previewImg');
  img.src = url;
  img.style.display = 'block';
  $('previewEmpty').style.display = 'none';
  $('previewBox').classList.remove('is-empty');
  $('previewTools').style.display = 'flex';
  $('zoomBadge').style.display = 'block';
  $('progressBar').style.width = '100%';
  setStatus(`完成 ${w}×${h}  种子 ${seed}`);

  img.onload = () => { fitImage(); };

  // 存历史（从历史页点进来时不重复写）
  if (!skipHistory) {
    const cached = await cacheHistoryImage(filename, remoteUrl);
    url = await cachedImageUrlAsync(filename) || remoteUrl;
    if (url && img.src !== url) img.src = url;
    // 先查重：同文件名不重复添加
    const exist = S.history.findIndex(x => x.filename === filename);
    if (exist >= 0) S.history.splice(exist, 1);
    S.history.unshift({ filename, seed, w, h, ts: Date.now(), prompt: S.lastGen || null, cached });
    persistHistory();
  }

  // 记下当前图片（给保存用）
  S.curImage = { filename, seed, w, h };
  S.lastSeed = seed;

  // 显示保存按钮
  $('saveBtn').style.display = 'flex';
  $('previewTools').style.display = 'flex';

  // 按 afterGen 模式更新种子框
  applyAfterGen(seed);

  if (!skipHistory) toast('✅ 出图完成');
}

// A legacy /interrupt may ignore prompt_id and stop another client's work.
// Only /queue {delete:[id]} has safe semantics across direct connections.
async function interrupt() {
  if (isApiMode()) { cancelApiGeneration(); return; }
  if (!S.generating || S.stopRequested || S.backend !== 'comfy') return;
  const run = S.directRun;
  const pid = S.currentPromptId;
  const queueUrl = S.directQueueUrl;
  S.stopRequested = true;
  $('stopBtn').style.display = 'none';
  $('progressBar').style.width = '0%';
  setStatus('正在停止等待…');
  let message = '已停止等待 · 未确认任务编号，电脑可能仍在生成';
  if (pid && queueUrl) {
    try {
      const response = await fetch(queueUrl, {
        method: 'POST', signal: AbortSignal.timeout(6000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({delete: [pid]})
      });
      if (!response.ok) throw new Error();
      const check = await fetch(queueUrl, {signal: AbortSignal.timeout(5000)});
      if (!check.ok) throw new Error();
      const q = await check.json();
      if (!Array.isArray(q.queue_running) || !Array.isArray(q.queue_pending)) throw new Error();
      if (q.queue_running.some(row => row[1] === pid)) {
        message = '已停止等待 · 任务正在运行，直连不支持安全中断';
      } else if (q.queue_pending.some(row => row[1] === pid)) {
        message = '已停止等待 · 当前任务仍在排队';
      } else {
        message = '已停止等待 · 当前任务已离开队列';
      }
    } catch (_) { message = '已停止等待 · 无法确认电脑是否已取消当前任务'; }
  }
  if (!S.stopRequested || S.directQueueUrl !== queueUrl || S.directRun !== run) return;
  setStatus(message);
  toast(message, 3600);
}

/** 检查 ComfyUI 队列状态（手动用） */
async function checkQueue() {
  try {
    const q = await (await fetch(api('/queue'), { signal: AbortSignal.timeout(8000) })).json();
    const running = (q.queue_running || []).length;
    const pending = (q.queue_pending || []).length;
    if (running === 0 && pending === 0) {
      toast('队列是空的，没有卡住的任务');
    } else {
      toast('队列里还有 ' + running + ' 个在跑，' + pending + ' 个在等');
    }
    return { running, pending };
  } catch (e) {
    toast('查队列失败：' + e.message);
    return null;
  }
}


// ===== 图片缩放拖拽 =====
function applyTransform() {
  const img = $('previewImg');
  $('previewBox').classList.toggle('is-zoomed', S.imgScale > S.fitscale + 0.001);
  img.style.transform = `translate(-50%,-50%) translate(${S.imgX}px,${S.imgY}px) scale(${S.imgScale})`;
  $('zoomBadge').textContent = Math.round(S.imgScale * 100) + '%';
}

function fitImage() {
  const img = $('previewImg');
  const box = $('previewBox');
  if (!img.naturalWidth || !box.clientWidth || !box.clientHeight) { S.needsFit = true; return; }
  S.needsFit = false;
  const bw = box.clientWidth - 16, bh = box.clientHeight - 16;
  const fit = Math.min(bw / img.naturalWidth, bh / img.naturalHeight);
  S.fitscale = fit;
  S.imgScale = fit;
  S.imgX = 0; S.imgY = 0;
  applyTransform();
}

function zoomTo(scale) {
  S.imgScale = scale;
  S.imgX = 0; S.imgY = 0;
  applyTransform();
}

function initPreviewGestures() {
  const box = $('previewBox');
  let lastDist = 0;
  const hasImage = () => !box.classList.contains('is-empty') && $('previewImg').naturalWidth > 0;
  const canPan = () => hasImage() && box.classList.contains('is-zoomed');

  box.addEventListener('touchstart', e => {
    if (!hasImage() || e.target.closest('button')) return;
    if (e.touches.length === 1) {
      S.imgDragging = canPan();
      S.imgLastX = e.touches[0].clientX;
      S.imgLastY = e.touches[0].clientY;
    } else if (e.touches.length === 2) {
      S.imgDragging = false;
      const d = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY);
      lastDist = d;
    }
  }, { passive: true });

  box.addEventListener('touchmove', e => {
    if (!hasImage() || (e.touches.length === 1 && !S.imgDragging)) return;
    if (e.cancelable) e.preventDefault();
    if (e.touches.length === 1 && S.imgDragging) {
      const dx = e.touches[0].clientX - S.imgLastX;
      const dy = e.touches[0].clientY - S.imgLastY;
      S.imgX += dx; S.imgY += dy;
      S.imgLastX = e.touches[0].clientX;
      S.imgLastY = e.touches[0].clientY;
      applyTransform();
    } else if (e.touches.length === 2) {
      const d = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY);
      if (lastDist > 0) {
        const ratio = d / lastDist;
        S.imgScale = Math.max(S.fitscale, Math.min(8, S.imgScale * ratio));
        if (S.imgScale === S.fitscale) { S.imgX = 0; S.imgY = 0; }
        applyTransform();
      }
      lastDist = d;
    }
  }, { passive: false });

  box.addEventListener('touchcancel', () => { S.imgDragging = false; lastDist = 0; });
  box.addEventListener('touchend', e => {
    S.imgDragging = false;
    lastDist = 0;
  });

  // 鼠标（桌面调试用）
  box.addEventListener('mousedown', e => {
    if (!canPan() || e.target.closest('button')) return;
    S.imgDragging = true;
    S.imgLastX = e.clientX; S.imgLastY = e.clientY;
  });
  box.addEventListener('mousemove', e => {
    if (!S.imgDragging) return;
    S.imgX += e.clientX - S.imgLastX;
    S.imgY += e.clientY - S.imgLastY;
    S.imgLastX = e.clientX; S.imgLastY = e.clientY;
    applyTransform();
  });
  box.addEventListener('mouseup', () => S.imgDragging = false);
  box.addEventListener('mouseleave', () => S.imgDragging = false);

  box.addEventListener('wheel', e => {
    if (!hasImage() || (!canPan() && !e.ctrlKey)) return;
    e.preventDefault();
    const ratio = e.deltaY > 0 ? 0.9 : 1.1;
    S.imgScale = Math.max(0.1, Math.min(8, S.imgScale * ratio));
    applyTransform();
  }, { passive: false });
}

// ===== 提示词标签 =====
let tagSearchTimer = 0;
let displayedTagKey = '';
function toggleTagPresets() {
  const section = $('tagPresets');
  section.hidden = !section.hidden;
  section.inert = section.hidden;
  $('tagPresetBtn').setAttribute('aria-expanded', String(!section.hidden));
  $('page-tags').scrollTop = 0;
}
function tagSets() {
  if (window.NaiStudio?.isActive?.()) return window.NaiStudio.tagSets();
  return [false, true].map(neg => {
    const el = getActiveTextBox(neg);
    return new Set(String(el ? el.value : '').split(',').map(normTag).filter(Boolean));
  });
}
function selectedTag(set, tag) {
  if (window.NaiStudio?.isActive?.()) return window.NaiStudio.selectedTag(set, tag);
  const tokens = tag.split(',').map(normTag).filter(Boolean);
  return tokens.length > 0 && tokens.every(token => set.has(token));
}
function updateTagContext() {
  if (window.NaiStudio?.isActive?.()) return window.NaiStudio.updateTagContext();
  const target = ({baseBox:'整体',leftBox:'左侧',rightBox:'右侧',dualNegBox:'负向'})[S.activeBoxId];
  const to = S.inlineCat === '负面词' && !$('tagSearch').value.trim() ? '负向' : (S.isDual ? target : '正向');
  $('tagContext').textContent = $('tagSearch').value.trim()
    ? '搜索结果 · 负面词单独写入负向框'
    : '写入' + to + '提示词 · 再点一次取消';
}
function shortcutScope() {
  return window.NaiStudio?.shortcutScope?.() || null;
}
function tagMatchesShortcutScope(tag, scope) {
  return !scope || !!window.NaiTags?.matchesScope?.(tag, scope);
}
function renderCatChips() {
  const box = $('catChips');
  box.innerHTML = '';
  const all = window.PROMPT_TAGS || [];
  const scope = shortcutScope();
  const categories = (window.PROMPT_CATS || []).filter(c => !scope ||
    all.some(tag => tag.c === c && tagMatchesShortcutScope(tag, scope)));
  if (scope && categories.length && !categories.includes(S.inlineCat)) S.inlineCat = categories[0];
  categories.forEach(c => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (c === S.inlineCat ? ' on' : '');
    b.setAttribute('aria-pressed', c === S.inlineCat ? 'true' : 'false');
    b.textContent = c;
    b.onclick = () => {
      clearTimeout(tagSearchTimer);
      tagSearchTimer = 0;
      S.inlineCat = c;
      $('tagSearch').value = '';
      box.querySelectorAll('button').forEach(chip => {
        chip.classList.toggle('on', chip === b);
        chip.setAttribute('aria-pressed', String(chip === b));
      });
      renderTags();
    };
    box.appendChild(b);
  });
}

function renderTags() {
  const q = ($('tagSearch').value || '').trim().toLowerCase();
  const scope = shortcutScope();
  const target = window.NaiStudio?.isActive?.() ? window.NaiStudio.targetLabel() : '';
  const key = JSON.stringify([q, S.inlineCat, scope, target]);
  $('page-tags').classList.toggle('searching', !!q);
  updateTagContext();
  refreshPresetSelection();
  if (displayedTagKey === key) { refreshTagHighlight(); return; }
  displayedTagKey = key;
  const sets = tagSets();
  const tags = (window.PROMPT_TAGS || []).filter(t => {
    if (!tagMatchesShortcutScope(t, scope)) return false;
    if (q) return t.zh.toLowerCase().includes(q) || t.en.toLowerCase().includes(q);
    return t.c === S.inlineCat;
  });

  // 按子分类分组
  const groups = {};
  const order = [];
  tags.forEach(t => {
    const k = t.s || '其他';
    if (!groups[k]) { groups[k] = []; order.push(k); }
    groups[k].push(t);
  });

  const box = document.createDocumentFragment();
  if (!tags.length) {
    const note = document.createElement('div');
    note.className = 'tags-none';
    note.textContent = '没有匹配的标签，试试更短的词';
    box.appendChild(note);
  }
  order.forEach(k => {
    if (order.length > 1) {
      const h = document.createElement('div');
      h.className = 'tag-group-title';
      h.textContent = `${k} (${groups[k].length})`;
      box.appendChild(h);
    }
    const row = document.createElement('div');
    row.className = 'chips';
    groups[k].forEach(t => {
      const isNeg = (t.c === '负面词');
      const on = selectedTag(sets[isNeg ? 1 : 0], t.en);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip' + (isNeg ? ' neg' : '') + (on ? ' on' : '');
      b.dataset.en = t.en;
      b.dataset.neg = isNeg ? '1' : '0';
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.textContent = t.zh;
      b.onclick = () => toggleTag(t.en, isNeg, b);
      row.appendChild(b);
    });
    box.appendChild(row);
  });
  $('tagGroups').replaceChildren(box);
  if (q) $('page-tags').scrollTop = 0;
}
window.addEventListener('nai-tag-filter-change', () => {
  if (document.body.dataset.page !== 'tags') return;
  displayedTagKey = '';
  renderCatChips();
  renderTags();
});

function toggleTag(en, isNeg, btn) {
  if (window.NaiStudio?.isActive?.()) return window.NaiStudio.toggleTag(en, isNeg);
  const box = getActiveTextBox(isNeg);
  if (!box) return;

  const subTags = String(en).split(',').map(function(x) { return x.trim(); })
                          .filter(Boolean);
  const needles = subTags.map(normTag).filter(Boolean);
  if (!needles.length) return;

  let parts = box.value.split(',').map(function(x) { return x.trim(); })
                        .filter(Boolean);

  // 全部子词都在框里 → 视为已选中 → 取消
  const allInBox = needles.every(function(n) {
    return parts.some(function(p) { return normTag(p) === n; });
  });

  if (allInBox) {
    // ===== 取消：把它的所有子词都删掉 =====
    var removedWords = [];
    parts = parts.filter(function(p) {
      var n = normTag(p);
      if (needles.indexOf(n) < 0) return true;
      removedWords.push(p);
      return false;
    });
    box.value = parts.join(', ');

    var msg = '已移除：' + en;
    if (removedWords.length > 1) {
      msg += '（' + removedWords.join(' + ') + '）';
    }
    toast(msg, 1200);
  } else {
    // ===== 添加 =====
    var added = 0;
    needles.forEach(function(n, i) {
      var exists = parts.some(function(p) { return normTag(p) === n; });
      if (!exists) { parts.push(subTags[i]); added++; }
    });
    box.value = parts.join(', ');
    if (added === 0) toast('这个词已在框里', 900);
    else if (added > 1) toast('已添加 ' + added + ' 个词：' + en, 1200);
  }

  updateCounts();
}

/** 只刷新标签按钮高亮，不重建整个列表（快） */
function refreshTagHighlight() {
  if (document.body.dataset.page !== 'tags') return;
  const sets = tagSets();
  document.querySelectorAll('#tagGroups .chip').forEach(b => {
    const on = selectedTag(sets[+b.dataset.neg], b.dataset.en);
    if (b.classList.contains('on') !== on) {
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
  });
}

function updateCounts() {
  window.PromptDraft?.save();
  if (window.NaiStudio?.isActive?.()) window.NaiStudio.capture();
  $('posCount').textContent = $('posBox').value.length + ' 字';
  $('negCount').textContent = $('negBox').value.length + ' 字';
  if (document.body.dataset.page === 'tags') {
    refreshTagHighlight();
    refreshPresetSelection();
    window.deskTools?.syncPrompt();
  }
}

// ===== 历史图片本地缓存（Android APP 私有目录） =====
function serverImageUrl(filename) {
  if (isApiMode()) return '';
  return S.host ? api('/view?filename=' + encodeURIComponent(filename) + '&type=output') : '';
}

function cachedImageUrl(filename) {
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.getCachedImageUrl === 'function') {
      const nativeUrl = window.AndroidBridge.getCachedImageUrl(filename) || '';
      if (nativeUrl) return nativeUrl;
    }
  } catch (e) { }
  // 普通浏览器调试没有 Android 原生缓存时，本次运行内仍可查看刚生成的在线图片。
  try {
    const url = typeof getApiMemoryImage === 'function' && getApiMemoryImage(filename);
    if (url) return url;
  } catch (e2) { }
  try { if (window.DeskMedia) return window.DeskMedia.peekUrl('draw', filename) || ''; } catch (e3) { }
  return '';
}

function historyImageUrl(item) {
  if (!item) return '';
  return cachedImageUrl(item.filename) || (item.backend ? '' : serverImageUrl(item.filename));
}

async function historyImageUrlAsync(item) {
  if (!item) return '';
  const cached = await cachedImageUrlAsync(item.filename);
  return cached || (item.backend ? '' : serverImageUrl(item.filename));
}

async function cachedImageUrlAsync(filename) {
  const current = cachedImageUrl(filename);
  if (current) return current;
  try { if (window.DeskMedia) return await window.DeskMedia.getUrl('draw', filename); } catch (e) { }
  return '';
}

async function cacheHistoryImage(filename, url, retry = false) {
  if (!filename) return false;
  if (!retry && await cachedImageUrlAsync(filename)) return true;
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.cacheImage === 'function' && url) {
      return !!window.AndroidBridge.cacheImage(url, filename);
    }
    if (window.DeskMedia && url) return await window.DeskMedia.put('draw', filename, url);
  } catch (e) {
    console.warn('缓存图片失败', filename, e);
  }
  return false;
}

function formatHistoryCacheBytes(value) {
  let bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) bytes = 0;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) { bytes /= 1024; unit++; }
  return (unit === 0 ? String(Math.round(bytes)) : bytes.toFixed(unit === 1 ? 0 : 1)) + ' ' + units[unit];
}

function historyCacheUsageText() {
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.getCachedImagesBytes === 'function') {
      return formatHistoryCacheBytes(window.AndroidBridge.getCachedImagesBytes());
    }
  } catch (e) { console.warn('读取本机图片缓存大小失败', e); }
  return '';
}

// ===== 历史 =====
let historyViewKey = '';
let historyRenderId = 0;
function currentHistoryKey() {
  // Retain already loaded pages while switching tabs. A new picture invalidates card indices.
  const list = S.history || [];
  return JSON.stringify([S.backend, S.host, list.length, list[0]?.filename, list[0]?.ts]);
}
async function renderHistory() {
  const renderId = ++historyRenderId;
  historyViewKey = currentHistoryKey();
  const grid = $('histGrid');
  if (!grid) return;
  grid.innerHTML = '';
  historyRenderedCount = 0;
  const more = $('histMore');
  if (more) more.hidden = true;
  // 空状态由本函数按后端/缓存情况绘制，旧的静态占位不要和有图时同时显示。
  if ($('histEmpty')) $('histEmpty').style.display = 'none';
  if ($('histCount')) {
    const total = Array.isArray(S.history) ? S.history.length : 0;
    const cacheUsage = historyCacheUsageText();
    $('histCount').textContent = total
      ? (total.toLocaleString('zh-CN') + ' 张作品' + (cacheUsage ? ' · ' + cacheUsage : ' · 不限条数'))
      : ('还没有本地作品' + (cacheUsage ? ' · ' + cacheUsage : ''));
  }

  showHistoryRecovery(grid);
  if (!S.history || !S.history.length) {
    if (historyStore.locked) return;
    grid.innerHTML = '<div class="history-blank"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="4"/><circle cx="8" cy="9" r="1.4"/><path d="m4 17 5-5 3 3 3-3 5 5"/></svg><b>还没有作品</b><span>在线和电脑生成的图片都会保存在这里</span><button type="button" class="btn" id="startDrawing">去绘图</button></div>';
    $('startDrawing').onclick = () => showPage('draw');
    return;
  }

  historyRenderedCount = Math.min(HISTORY_PAGE_SIZE, S.history.length);
  await appendHistoryCards(0, historyRenderedCount);
  if (renderId !== historyRenderId) return;
  updateHistoryMore();
}

function createHistoryCard(item, idx, localUrl) {
    const remoteUrl = item.backend === 'api' || item.backend === 'studio' ? '' : serverImageUrl(item.filename);
    const temporary = !!getApiMemoryImage(item.filename);
    const card = document.createElement('div');
    card.className = 'hist-item';

    // 图片
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.decoding = 'async';
    const missing = () => {
      img.remove();
      const note = document.createElement('div');
      note.style.cssText = 'padding:18px 10px;text-align:center;font-size:12px;line-height:1.6';
      note.textContent = item.backend === 'api'
        ? '图片未缓存。可导入提示词和参数，或在服务商处查看原图。'
        : '图片不可用。请重新连接原电脑，或导入参数。';
      card.prepend(note);
      meta.textContent = timeText + ' · 缺少原图';
      btnSave.disabled = true;
    };
    img.onerror = () => {
      if (localUrl && remoteUrl && img.src !== remoteUrl) img.src = remoteUrl;
      else missing();
    };
    img.onclick = () => openHistViewer(idx);
    card.appendChild(img);

    // 时间
    const meta = document.createElement('div');
    meta.className = 'meta';
    const t = item.ts ? new Date(item.ts) : null;
    const timeText = t
      ? ((t.getMonth()+1) + '/' + t.getDate() + ' ' +
         String(t.getHours()).padStart(2,'0') + ':' +
         String(t.getMinutes()).padStart(2,'0'))
      : '';
    meta.textContent = timeText + (temporary ? ' · 仅本次可见，请立即保存' : localUrl ? ' · 已缓存' : '') + (item.backend === 'api' ? ' · 在线API' : '');
    card.appendChild(meta);
    if (item.prompt?.negativeOmitted) {
      const detail = document.createElement('details');
      detail.style.cssText = 'padding:4px 8px;font-size:12px;overflow-wrap:anywhere';
      const summary = document.createElement('summary');
      summary.textContent = '未使用负向词';
      detail.append(summary, document.createTextNode('原输入：' + item.prompt.originalNeg));
      card.appendChild(detail);
    }

    // 按钮行：保存 | 导入
    const row = document.createElement('div');
    row.className = 'hist-btn-row';

    const btnSave = document.createElement('button');
    btnSave.className = 'hist-btn save';
    btnSave.textContent = '⬇ 保存';
    if (!localUrl && !remoteUrl) { btnSave.disabled = true; btnSave.style.opacity = '.35'; }
    btnSave.onclick = (e) => { e.stopPropagation(); saveHistItem(idx); };

    const btnImport = document.createElement('button');
    btnImport.className = 'hist-btn import';
    btnImport.textContent = '↩ 导入';
    btnImport.onclick = (e) => { e.stopPropagation(); applyHistoryPrompt(idx); };

    // 没有提示词的旧记录，导入按钮禁用
    if (!item.prompt) {
      btnImport.disabled = true;
      btnImport.style.opacity = '.35';
      btnImport.title = '这张图是旧版本生成的，没记录提示词';
    }

    row.appendChild(btnSave);
    row.appendChild(btnImport);
    card.appendChild(row);
    if (localUrl || remoteUrl) img.src = localUrl || remoteUrl;
    else missing();
    return card;
}

async function appendHistoryCards(start, end) {
  const grid = $('histGrid');
  if (!grid || !Array.isArray(S.history)) return;
  const renderId = historyRenderId;
  const page = S.history.slice(start, end);
  const urls = await Promise.all(page.map(item => cachedImageUrlAsync(item.filename)));
  if (historyRenderId !== renderId || S.history[start] !== page[0]) return;
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < page.length; i++) {
    const card = createHistoryCard(page[i], start + i, urls[i]);
    if (card) fragment.appendChild(card);
  }
  grid.appendChild(fragment);
}

function updateHistoryMore() {
  const more = $('histMore');
  if (!more) return;
  const total = Array.isArray(S.history) ? S.history.length : 0;
  const remaining = Math.max(0, total - historyRenderedCount);
  more.hidden = remaining === 0;
  more.textContent = '继续显示 ' + Math.min(HISTORY_PAGE_SIZE, remaining) + ' 张 · 还剩 ' + remaining.toLocaleString('zh-CN') + ' 张';
}

async function showMoreHistory() {
  const total = Array.isArray(S.history) ? S.history.length : 0;
  if ($('histMore')) $('histMore').hidden = true;
  const start = Math.min(historyRenderedCount, total);
  historyRenderedCount = Math.min(total, start + HISTORY_PAGE_SIZE);
  await appendHistoryCards(start, historyRenderedCount);
  updateHistoryMore();
}

/** HTML 转义 */
function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 把历史里的提示词导入到绘图页 */
function applyHistoryPrompt(idx) {
  const item = S.history[idx];
  if (!item) { toast('找不到这张图'); return; }
  if (!item.prompt) {
    toast('这张图是旧版本生成的，没记录提示词', 2500);
    return;
  }
  const pr = item.prompt;

  // ===== 双人模式 =====
  if (pr.isDual) {
    const wfBox = $('wfBox');
    let needSwitch = false;
    if (wfBox && !S.isDual) {
      // 找双人工作流
      let found = -1;
      for (let i = 0; i < wfBox.options.length; i++) {
        if (wfBox.options[i].text.indexOf('双人') >= 0) { found = i; break; }
      }
      if (found >= 0) {
        wfBox.selectedIndex = found;
        if (wfBox._syncLabel) wfBox._syncLabel();
        wfBox.dispatchEvent(new Event('change', { bubbles: true }));
        needSwitch = true;
      }
    }
    const fill = () => {
      if ($('baseBox')) $('baseBox').value = pr.base || '';
      if ($('leftBox')) $('leftBox').value = pr.left || '';
      if ($('rightBox')) $('rightBox').value = pr.right || '';
      if ($('dualNegBox')) $('dualNegBox').value = pr.neg || '';
      finishApply(pr, item);
    };
    if (needSwitch) setTimeout(fill, 450);
    else fill();
    return;
  }

  // ===== 单人模式 =====
  if (S.isDual) {
    const wfBox = $('wfBox');
    if (wfBox) {
      wfBox.selectedIndex = 0;
      if (wfBox._syncLabel) wfBox._syncLabel();
      wfBox.dispatchEvent(new Event('change', { bubbles: true }));
    }
    setTimeout(() => {
      if ($('posBox')) $('posBox').value = pr.pos || '';
      if ($('negBox')) $('negBox').value = pr.neg || '';
      finishApply(pr, item);
    }, 450);
    return;
  }

  if ($('posBox')) $('posBox').value = pr.pos || '';
  if ($('negBox')) $('negBox').value = pr.neg || '';
  finishApply(pr, item);
}

/** 填完参数后的收尾 */
function finishApply(pr, item) {
  if (pr.steps && $('stepsBox')) $('stepsBox').value = pr.steps;
  if (pr.cfg && $('cfgBox')) $('cfgBox').value = pr.cfg;
  if (pr.w && $('wBox')) $('wBox').value = pr.w;
  if (pr.h && $('hBox')) $('hBox').value = pr.h;
  if (item.seed && $('seedBox')) $('seedBox').value = item.seed;

  updateCounts();
  if (typeof refreshTagHighlight === 'function') refreshTagHighlight();

  toast('✅ 已导入提示词和参数', 2000);
  showPage('draw');
  revealDrawEditor();
}


/** HTML 转义 */
function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 把历史里的提示词套回绘图页 */
function applyHistoryPrompt(idx) {
  const item = S.history[idx];
  if (!item || !item.prompt) { toast('这张图没有提示词记录'); return; }
  const pr = item.prompt;
  if (isApiMode() && pr.backend === 'api') selectApiModel(pr.model || pr.ckpt);
  if (pr.naiStudio && isApiMode()) {
    window.NaiStudio?.applySnapshot?.(pr.naiStudio);
    finishApply(pr, item);
    return;
  }
  if (window.NaiStudio?.isActive?.()) window.NaiStudio.disable();

  // 双人模式
  if (pr.isDual) {
    const wfBox = $('wfBox');
    // 尝试切回双人
    if (wfBox) {
      // 找双人工作流
      let found = -1;
      for (let i = 0; i < wfBox.options.length; i++) {
        if (wfBox.options[i].text.indexOf('双人') >= 0) { found = i; break; }
      }
      if (found >= 0 && wfBox.selectedIndex !== found) {
        wfBox.selectedIndex = found;
        if (wfBox._syncLabel) wfBox._syncLabel();
        // 触发切换
        wfBox.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    // 等切换完再填
    setTimeout(() => {
      if ($('baseBox')) $('baseBox').value = pr.base || '';
      if ($('leftBox')) $('leftBox').value = pr.left || '';
      if ($('rightBox')) $('rightBox').value = pr.right || '';
      if ($('dualNegBox')) $('dualNegBox').value = pr.neg || '';
      finishApply(pr, item);
    }, 400);
    return;
  }

  // 单人模式
  if (S.isDual) {
    // 退出双人
    const wfBox = $('wfBox');
    if (wfBox) {
      wfBox.selectedIndex = 0;
      if (wfBox._syncLabel) wfBox._syncLabel();
      wfBox.dispatchEvent(new Event('change', { bubbles: true }));
    }
    setTimeout(() => {
      if ($('posBox')) $('posBox').value = pr.pos || '';
      if ($('negBox')) $('negBox').value = pr.neg || '';
      finishApply(pr, item);
    }, 400);
    return;
  }

  if ($('posBox')) $('posBox').value = pr.pos || '';
  if ($('negBox')) $('negBox').value = pr.neg || '';
  finishApply(pr, item);
}

/** 填完参数后的收尾 */
function finishApply(pr, item) {
  // 参数
  if (pr.steps && $('stepsBox')) $('stepsBox').value = pr.steps;
  if (pr.cfg && $('cfgBox')) $('cfgBox').value = pr.cfg;
  if (pr.w && $('wBox')) $('wBox').value = pr.w;
  if (pr.h && $('hBox')) $('hBox').value = pr.h;
  if (pr.w && pr.h) $('wBox').dispatchEvent(new Event('input'));

  // 种子：用这张图的实际种子
  if (item.seed && $('seedBox')) $('seedBox').value = item.seed;

  updateCounts();
  if (typeof refreshTagHighlight === 'function') refreshTagHighlight();

  toast('✅ 已套用提示词和参数', 2000);
  showPage('draw');
  revealDrawEditor();
}


/* ============================================================
   历史大图查看器
   ============================================================ */
let hvIndex = -1;
let hvScale = 1;

async function openHistViewer(idx) {
  const item = S.history[idx];
  if (!item) return;
  let imageUrl = await historyImageUrlAsync(item);
  if (!imageUrl) { toast('这张旧图没有本地缓存，需要连接电脑后才能查看'); return; }
  if (!cachedImageUrl(item.filename) && S.host) {
    if (await cacheHistoryImage(item.filename, serverImageUrl(item.filename))) {
      imageUrl = await historyImageUrlAsync(item) || imageUrl;
      item.cached = true;
      persistHistory();
    }
  }

  hvIndex = idx;
  hvScale = 1;

  const v = $('histViewer');
  const img = $('hvImg');
  const meta = $('hvMeta');

  img.src = imageUrl;
  img.style.transform = 'scale(1)';

  const t = item.ts ? new Date(item.ts) : null;
  let info = [];
  if (t) info.push(t.getFullYear() + '/' + (t.getMonth()+1) + '/' + t.getDate() + ' ' +
                  String(t.getHours()).padStart(2,'0') + ':' +
                  String(t.getMinutes()).padStart(2,'0'));
  if (item.seed) info.push('seed ' + item.seed);
  if (item.w && item.h) info.push(item.w + '×' + item.h);
  meta.textContent = info.join('   ');

  v.classList.add('show');
  document.body.style.overflow = 'hidden';

  // 绑定双指缩放（只绑一次）
  bindHvZoom();
}

function closeHistViewer() {
  const v = $('histViewer');
  if (v) v.classList.remove('show');
  document.body.style.overflow = '';
  hvIndex = -1;
}

/** 双指缩放 + 双击放大 */
let hvBound = false;
function bindHvZoom() {
  if (hvBound) return;
  hvBound = true;

  const wrap = $('hvWrap');
  const img = $('hvImg');
  if (!wrap || !img) return;

  let startDist = 0, startScale = 1, pinch = false;

  wrap.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      pinch = true;
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      startDist = Math.hypot(dx, dy);
      startScale = hvScale;
    }
  }, { passive: true });

  wrap.addEventListener('touchmove', (e) => {
    if (pinch && e.touches.length === 2) {
      e.preventDefault();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const d = Math.hypot(dx, dy);
      if (startDist > 0) {
        hvScale = Math.max(0.5, Math.min(6, startScale * d / startDist));
        img.style.transform = 'scale(' + hvScale + ')';
      }
    }
  }, { passive: false });

  wrap.addEventListener('touchend', () => { pinch = false; });

  // 双击切换 1x / 2.5x
  let lastTap = 0;
  wrap.addEventListener('touchend', (e) => {
    if (e.touches.length > 0) return;
    const now = Date.now();
    if (now - lastTap < 300) {
      hvScale = hvScale > 1.5 ? 1 : 2.5;
      img.style.transform = 'scale(' + hvScale + ')';
      lastTap = 0;
    } else {
      lastTap = now;
    }
  });

  // 点空白关闭
  wrap.addEventListener('click', (e) => {
    if (e.target === wrap) closeHistViewer();
  });
}

/** 保存当前查看的图 */
function saveHistCurrent() {
  if (hvIndex >= 0) saveHistItem(hvIndex);
}

/** 保存指定历史图 */
async function saveHistItem(idx) {
  const item = S.history[idx];
  if (!item) { toast('找不到这张图'); return; }

  const url = await historyImageUrlAsync(item);
  if (!url) { toast('这张旧图没有本地缓存，需要连接电脑后才能保存'); return; }
  const saveName = drawSaveName(item.filename);

  // ① 优先走 Android 原生桥（存相册）
  if (window.AndroidBridge && typeof window.AndroidBridge.saveImage === 'function') {
    try {
      toast('正在保存…');
      // 参数必须是: 真实URL, 文件名, 数字, 数字, 数字
      window.AndroidBridge.saveImage(
        url,
        saveName,
        Number(item.seed) || 0,
        Number(item.w) || 0,
        Number(item.h) || 0
      );
      return;
    } catch (e) {
      console.warn('桥接失败，转浏览器下载', e);
    }
  }

  // ② 浏览器兜底
  try {
    toast('正在下载…');
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const blob = await r.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = saveName;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 1000);
    toast('已下载');
  } catch (e) {
    toast('保存失败: ' + e.message);
  }
}




function loadHistory() {
  // 从 ComfyUI output 目录拉（如果能拿到）
  toast('已刷新');
  renderHistory();
}

async function clearHistory() {
  if (historyStore.locked) return toast('请先恢复历史记录；已保护原图');
  if (S.generating || window.COMFY_GENERATION_LOCK) return toast('请等本次生成结束再清空');
  const ok = await uiConfirm('会删除本机上的历史记录和已缓存图片，不影响 ComfyUI 电脑上的输出文件。', {
    title: '清空本地历史？', confirmText: '清空本地', danger: true, tone: 'danger',
  });
  if (!ok) return;
  if (S.generating || window.COMFY_GENERATION_LOCK) return toast('请等本次生成结束再清空');
  const previous = S.history;
  S.history = [];
  if (!persistHistory(true)) {
    S.history = previous;
    return toast('未能写入历史，未清空原图');
  }
  API_STATE.ephemeral = Object.create(null);
  API_STATE.ephemeralOrder = [];
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.clearCachedImages === 'function') {
      window.AndroidBridge.clearCachedImages();
    }
  } catch (e) { }
  try { if (window.DeskMedia && !window.AndroidBridge) await window.DeskMedia.clear('draw'); } catch (e) { console.warn('清空绘图图片失败', e); }
  renderHistory();
  toast('已清空');
}

// ===== 初始化 =====
function init() {
  initStudioTheme();
  initSizes();
  initStudio();
  initPreviewGestures();
  renderCatChips();
  updateCounts();
  // 没连上时至少要能显示 APK 内的离线工作流；连接成功后统一刷新模型/采样器/LoRA/线上工作流。
  if (!isApiMode()) loadWorkflows();
  // 恢复上次的 LoRA
  try {
    const saved = JSON.parse(localStorage.getItem('comfy_loras') || '[]');
    if (Array.isArray(saved)) S.activeLoras = saved;
  } catch (e) { }
  renderActiveLoras();
  // Never rewrite or prune an unlimited gallery on startup. Only explicit clear
  // removes cached images, after its empty index has been committed.
  if (historyStore.locked) setTimeout(() => toast('作品历史读取异常，已保护原图。请在作品页恢复记录。', 5000), 300);
  initLoraPanel();
  initPresets();
  initAfterGen();
  initBatchChips();
  initModeChips();
  initDualBoxes();
  enhanceAllSelects();
  initApiBackend();
  if (typeof llmInit === 'function') llmInit();
  updateBrandContext();
  updateDockSummary();

  $('posBox').addEventListener('input', updateCounts);
  $('negBox').addEventListener('input', updateCounts);
  $('tagSearch').addEventListener('input', () => {
    clearTimeout(tagSearchTimer);
    tagSearchTimer = setTimeout(() => { tagSearchTimer = 0; renderTags(); }, 75);
  });
  $('tagSearch').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) event.target.blur();
  });

  if (!isApiMode() && S.host) {
    $('hostBox').value = S.host;
    checkConn().then(ok => { if (ok) loadRemoteCatalog(); });
  } else if (!isApiMode()) {
    $('hostBox').value = '';
  }

  // 定时检测连接
  setInterval(() => {
    if (!isApiMode() && S.host && document.body.dataset.page !== 'console' && document.body.dataset.page !== 'chat') {
      checkConn().then(ok => { if (ok && !S.catalogLoaded) loadRemoteCatalog(); });
    }
  }, 15000);
}

document.addEventListener('DOMContentLoaded', init);


/* ============================================================
   采样器 / 调度器
   ============================================================ */
async function loadSamplers() {
  try {
    const r = await fetch(api('/object_info/KSampler'), { signal: AbortSignal.timeout(10000) });
    const j = await r.json();
    const req = j.KSampler?.input?.required || {};
    S.samplers = req.sampler_name?.[0] || ['euler_ancestral'];
    S.schedulers = req.scheduler?.[0] || ['normal'];

    const sb = $('samplerBox');
    sb.innerHTML = '';
    S.samplers.forEach(n => {
      const o = document.createElement('option');
      o.value = n; o.textContent = n;
      sb.appendChild(o);
    });
    const idx = S.samplers.indexOf('euler_ancestral');
    sb.selectedIndex = idx >= 0 ? idx : 0;

    const cb = $('schedBox');
    cb.innerHTML = '';
    S.schedulers.forEach(n => {
      const o = document.createElement('option');
      o.value = n; o.textContent = n;
      cb.appendChild(o);
    });
    const idx2 = S.schedulers.indexOf('normal');
    cb.selectedIndex = idx2 >= 0 ? idx2 : 0;

    // 模型选择可能和采样器列表并行加载；若已选中分离式引擎，再恢复它的推荐值。
    const selected = getSelectedModel();
    if (selected && selected.profile) applyModelDefaults(selected);

    // 同步自定义选择器
    if (sb._syncLabel) sb._syncLabel();
    if (cb._syncLabel) cb._syncLabel();
  } catch (e) { console.warn('采样器列表失败', e); }
}

/* ============================================================
   LoRA
   ============================================================ */
async function loadLoras() {
  try {
    const r = await fetch(api('/object_info/LoraLoader'), { signal: AbortSignal.timeout(10000) });
    const j = await r.json();
    S.allLoras = j.LoraLoader?.input?.required?.lora_name?.[0] || [];
    if (S.allLoras.length) {
      S.activeLoras = (S.activeLoras || []).filter(l => l && S.allLoras.includes(l.name));
    }
  } catch (e) { console.warn('LoRA 列表失败', e); }
}

function initLoraPanel() {
  const slider = $('loraWeight');
  const label = $('loraWeightVal');
  if (slider && label) {
    slider.addEventListener('input', () => {
      label.textContent = parseFloat(slider.value).toFixed(2);
    });
  }
  const search = $('loraSearch');
  if (search) search.addEventListener('input', renderLoraAll);
}

function openLoraPanel() {
  if (S.curWfJson) {
    toast('外部工作流的 LoRA 请直接调下方每个权重滑块', 2600);
    return;
  }
  // 复制一份到临时列表
  S.tmpLoras = S.activeLoras.map(l => {
    const meta = getLoraInfo(l.name);
    return { name: l.name, weight: l.weight,
             defaultWeight: Number.isFinite(Number(l.defaultWeight)) ? Number(l.defaultWeight) : Number(meta.defaultWeight) };
  });
  $('loraMask').classList.add('show');
  $('loraSheet').classList.add('show');
  renderLoraActive();
  renderLoraAll();
}

function closeLoraPanel() {
  $('loraMask').classList.remove('show');
  $('loraSheet').classList.remove('show');
}

function renderLoraActive() {
  const box = $('loraActiveBox');
  if (!box) return;
  box.innerHTML = '';
  $('loraActiveCount').textContent = S.tmpLoras.length + ' 个';

  if (!S.tmpLoras.length) {
    box.innerHTML = '<div style="color:var(--dim);font-size:12px;padding:10px 0">还没有添加 LoRA，从下面选一个</div>';
    return;
  }

  S.tmpLoras.forEach((l, i) => {
    const meta = getLoraInfo(l.name);
    const def = Number.isFinite(Number(l.defaultWeight)) ? Number(l.defaultWeight) : Number(meta.defaultWeight) || 0.75;
    S.tmpLoras[i].defaultWeight = def;
    const item = document.createElement('div');
    item.style.cssText = 'padding:7px 0;border-bottom:1px solid var(--line-soft)';
    const row = document.createElement('div');
    row.className = 'lora-row';
    row.style.paddingTop = '0';
    row.style.paddingBottom = '0';

    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = l.name.replace('.safetensors', '');

    const sl = document.createElement('input');
    sl.type = 'range'; sl.min = '0'; sl.max = String(Math.max(2, Math.ceil(Math.max(def, Number(l.weight) || 0) * 2) / 2)); sl.step = '0.05';
    sl.value = l.weight;
    const val = document.createElement('span');
    val.className = 'val';
    val.textContent = parseFloat(l.weight).toFixed(2);
    sl.addEventListener('input', () => {
      const v = parseFloat(sl.value);
      val.textContent = v.toFixed(2);
      S.tmpLoras[i].weight = v;
    });

    const reset = document.createElement('button');
    reset.className = 'del';
    reset.textContent = '↺';
    reset.title = '恢复推荐默认值 ' + def.toFixed(2);
    reset.onclick = () => {
      S.tmpLoras[i].weight = def;
      sl.value = String(def);
      val.textContent = def.toFixed(2);
    };

    const del = document.createElement('button');
    del.className = 'del';
    del.textContent = '×';
    del.onclick = () => {
      S.tmpLoras.splice(i, 1);
      renderLoraActive();
      renderLoraAll();
    };

    row.appendChild(name);
    row.appendChild(sl);
    row.appendChild(val);
    row.appendChild(reset);
    row.appendChild(del);
    const desc = document.createElement('div');
    desc.style.cssText = 'font-size:10.5px;color:var(--dim);line-height:1.45;margin-top:4px';
    desc.textContent = meta.description + '（默认 ' + def.toFixed(2) + '）';
    item.appendChild(row);
    item.appendChild(desc);
    box.appendChild(item);
  });
}

function renderLoraAll() {
  const box = $('loraAllBox');
  if (!box) return;
  const q = ($('loraSearch').value || '').trim().toLowerCase();
  const family = S.currentModelFamily || 'sdxl';
  const list = S.allLoras.filter(n => getLoraFamily(n) === family && (!q || n.toLowerCase().includes(q)));
  $('loraAllCount').textContent = list.length + ' 个 · ' + familyLabel(family);

  box.innerHTML = '';
  list.forEach(name => {
    const inActive = S.tmpLoras.some(l => l.name === name);
    const d = document.createElement('div');
    d.className = 'lora-all-item' + (inActive ? ' on' : '');
    d.title = getLoraInfo(name).description;

    // 分组标签
    const low = name.replace(/\\/g, '/').split('/').pop().toLowerCase();
    const lowFull = name.toLowerCase();
    let tag = '其他';
    if (low.startsWith('kmnstyle') || lowFull.includes('kimeo_style')) tag = '★自炼';
    else if (family === 'qwen') tag = 'Qwen';
    else if (family === 'krea2') tag = 'Krea2';
    else if (family === 'zimage') tag = 'Z-Image';
    else if (low.includes('pussy') || low.includes('cum') || low.includes('nsfw') || low.includes('penis') || low.includes('nipple')) tag = 'NSFW';
    else if (low.includes('skin') || low.includes('anatomy') || low.includes('detail')) tag = '质感';
    else if (low.includes('style') || low.includes('manhwa')) tag = '画风';

    const tagEl = document.createElement('span');
    tagEl.className = 'tag';
    tagEl.textContent = tag;

    const nameEl = document.createElement('span');
    nameEl.style.flex = '1';
    nameEl.style.overflow = 'hidden';
    nameEl.style.textOverflow = 'ellipsis';
    nameEl.style.whiteSpace = 'nowrap';
    nameEl.textContent = name.replace('.safetensors', '');

    d.appendChild(tagEl);
    d.appendChild(nameEl);

    d.onclick = () => {
      if (inActive) {
        S.tmpLoras = S.tmpLoras.filter(l => l.name !== name);
      } else {
        const w = parseFloat($('loraWeight').value) || 0.85;
        S.tmpLoras.push({ name, weight: w, defaultWeight: getLoraInfo(name).defaultWeight });
      }
      renderLoraActive();
      renderLoraAll();
    };
    box.appendChild(d);
  });
}

function clearAllLoras() {
  S.tmpLoras = [];
  renderLoraActive();
  renderLoraAll();
}

function applyLoras() {
  S.activeLoras = S.tmpLoras.map(l => ({
    name: l.name, weight: l.weight,
    defaultWeight: Number.isFinite(Number(l.defaultWeight)) ? Number(l.defaultWeight) : getLoraInfo(l.name).defaultWeight,
  }));
  localStorage.setItem('comfy_loras', JSON.stringify(S.activeLoras));
  saveCurrentFamilyLoras();
  renderActiveLoras();
  closeLoraPanel();
  toast('✅ 已应用 ' + S.activeLoras.length + ' 个 LoRA');
}

function renderWorkflowLoraSliders() {
  const box = $('loraActiveList');
  if (!box) return;
  const info = S.curWorkflow && S.curWorkflow.info;
  const details = (info && info.loraDetails) || [];
  $('loraCount').textContent = details.length + ' 个（可调权重）';
  box.innerHTML = '';
  if (!details.length) {
    box.innerHTML = '<div style="color:var(--dim);font-size:12px;padding:6px 0">（这个工作流不带 LoRA）</div>';
    return;
  }

  details.forEach(d => {
    const meta = getLoraInfo(d.fileName || d.name);
    const defaultWeight = Number.isFinite(Number(d.defaultWeight)) ? Number(d.defaultWeight) : Number(meta.defaultWeight) || 0;
    const row = document.createElement('div');
    row.style.cssText = 'padding:8px 0;border-bottom:1px solid var(--line-soft)';

    const name = document.createElement('div');
    name.style.cssText = 'font-size:12px;color:var(--txt);margin-bottom:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    name.textContent = d.name + '  #' + d.nodeId;

    const desc = document.createElement('div');
    desc.style.cssText = 'font-size:10.5px;color:var(--dim);line-height:1.45;margin-bottom:6px';
    desc.textContent = meta.description;

    const ctrl = document.createElement('div');
    ctrl.style.cssText = 'display:flex;align-items:center;gap:9px';
    const sl = document.createElement('input');
    sl.type = 'range';
    sl.min = '0';
    sl.max = String(Math.max(2, Math.ceil(Math.max(defaultWeight, Number(d.weight) || 0) * 2) / 2));
    sl.step = '0.05';
    sl.style.cssText = 'flex:1;min-width:0';
    const val = document.createElement('span');
    val.style.cssText = 'font-size:12px;width:42px;text-align:right;color:var(--txt)';
    const initial = Number(S.workflowLoraWeights[d.nodeId]);
    const w0 = Number.isFinite(initial) ? initial : defaultWeight;
    sl.value = String(w0);
    val.textContent = w0.toFixed(2);
    const reset = document.createElement('button');
    reset.className = 'del';
    reset.textContent = '↺';
    reset.title = '恢复工作流默认值 ' + defaultWeight.toFixed(2);
    reset.style.cssText = 'width:30px;height:28px;font-size:15px';
    const syncReset = () => { reset.style.opacity = Math.abs((Number(sl.value) || 0) - defaultWeight) < 0.001 ? '.35' : '1'; };
    syncReset();
    sl.addEventListener('input', () => {
      const w = Math.max(0, Math.min(Number(sl.max) || 2, parseFloat(sl.value) || 0));
      S.workflowLoraWeights[d.nodeId] = w;
      val.textContent = w.toFixed(2);
      syncReset();
    });
    reset.addEventListener('click', () => {
      S.workflowLoraWeights[d.nodeId] = defaultWeight;
      sl.value = String(defaultWeight);
      val.textContent = defaultWeight.toFixed(2);
      syncReset();
    });

    ctrl.appendChild(sl);
    ctrl.appendChild(val);
    ctrl.appendChild(reset);
    row.appendChild(name);
    row.appendChild(desc);
    row.appendChild(ctrl);
    box.appendChild(row);
  });
}

function renderActiveLoras() {
  const box = $('loraActiveList');
  if (!box) return;
  const dbgBtn = $('loraDebugBtn');
  if (S.curWfJson) {
    if (dbgBtn) { dbgBtn.disabled = true; dbgBtn.style.opacity = '.55'; dbgBtn.textContent = '外部工作流：请直接调上方各 LoRA 滑块'; }
    renderWorkflowLoraSliders();
    return;
  }
  if (dbgBtn) { dbgBtn.disabled = false; dbgBtn.style.opacity = '1'; dbgBtn.textContent = '⚙ 打开 LoRA 调试'; }
  $('loraCount').textContent = S.activeLoras.length + ' 个';

  if (!S.activeLoras.length) {
    box.innerHTML = '<div style="color:var(--dim);font-size:12px;padding:6px 0">（无）点下面按钮添加</div>';
    return;
  }
  box.innerHTML = S.activeLoras.map(l =>
    `<div style="font-size:12px;padding:4px 0;color:var(--txt)">
       · ${l.name.replace('.safetensors', '')} <span style="color:var(--dim)">× ${Number(l.weight).toFixed(2)}</span>
     </div>`
  ).join('');
}

/* ============================================================
   工作流
   ============================================================ */
async function loadWorkflows() {
  const sel = $('wfBox');
  const seq = ++S.workflowLoadSeq;
  const items = [{ value: '__builtin__', text: '📦 内置模板 · 模型和 LoRA 自己选' }];
  const seen = new Set(['__builtin__']);

  // 从 ComfyUI 的用户工作流目录拉（通过 /userdata API）
  let gotRemote = false;
  try {
    const r = await fetch(api('/userdata?dir=workflows&recurse=true&split=false'), { signal: AbortSignal.timeout(8000) });
    if (r.ok) {
      const j = await r.json();
      // 返回的是字符串数组
      const names = Array.isArray(j) ? j : [];
      gotRemote = names.length > 0;
      for (const n of names) {
        if (!n.endsWith('.json')) continue;
        const base = n.replace('.json', '').split('/').pop();
        if (base.startsWith('_')) continue;
        if (n.split('/').some(part => part.startsWith('_'))) continue;
        const value = 'user:' + n;
        if (seen.has(value)) continue;
        seen.add(value);
        items.push({ value, text: '📄 ' + base });
      }
    }
  } catch (e) { console.warn('工作流列表失败', e); }

  // 本地缓存的桌面版工作流（打包进 assets 的）
  // 只有连不上线上主库时才回退到 可选的本地缓存，避免重名和旧版本。
  if (!gotRemote && window.LOCAL_WORKFLOWS) {
    for (const w of window.LOCAL_WORKFLOWS) {
      const value = 'local:' + w.name;
      if (seen.has(value)) continue;
      seen.add(value);
      items.push({ value, text: '📄 ' + w.name + (w.info?.ckpt ? '  →  ' + WF.short(w.info.ckpt) : '') });
    }
  }

  // 页面初始化与连接成功刷新可能并发；旧请求晚回来时绝不能再次追加。
  if (seq !== S.workflowLoadSeq) return;
  sel.innerHTML = '';
  items.forEach(item => {
    const o = document.createElement('option');
    o.value = item.value;
    o.textContent = item.text;
    sel.appendChild(o);
  });
  sel.selectedIndex = 0;
  if (sel._syncLabel) sel._syncLabel();
}

async function onWorkflowChange() {
  const v = $('wfBox').value;
  S.curWfJson = null;
  S.curWorkflow = null;
  S.workflowLoraWeights = {};

  if (v === '__builtin__') {
    // 恢复可选：模型 + 采样器都解锁
    $('ckptBox').disabled = false;
    $('ckptBox').style.opacity = '1';
    $('ckptLock').style.display = 'none';
    setDualMode(false);
    $('samplerBox').disabled = false;
    $('samplerBox').style.opacity = '1';
    $('schedBox').disabled = false;
    $('schedBox').style.opacity = '1';
    $('wfInfo').textContent = '';
    S.loraLockedByWorkflow = false;
    onModelChange();
    updateModelHint();
    return;
  }

  $('progressBar').style.width = '0%';
  setStatus('');

  try {
    let uiJson = null;
    let label = '';

    if (v.startsWith('local:')) {
      const name = v.substring(6);
      const w = (window.LOCAL_WORKFLOWS || []).find(x => x.name === name);
      if (w) { uiJson = w.data; label = name; }
    } else if (v.startsWith('user:')) {
      const path = v.substring(5);
      // ComfyUI 的 /userdata/{file} 是单段路由：整段 workflows/文件名必须编码成一个 %2F。
      const r = await fetch(api('/userdata/' + encodeURIComponent('workflows/' + path)), { signal: AbortSignal.timeout(8000) });
      if (r.ok) {
        const text = await r.text();
        uiJson = JSON.parse(text);
        label = path.replace('.json', '').split('/').pop();
      }
    }

    if (!uiJson) { toast('工作流加载失败'); return; }

    S.curWfJson = uiJson;
    S.curWorkflow = { name: label, info: WF.info(uiJson) };

    // 锁定模型
    const info = S.curWorkflow.info;
    if (info.ckpt) {
      const cb = $('ckptBox');
      for (let i = 0; i < cb.options.length; i++) {
        if ((cb.options[i].dataset.name || '') === info.ckpt) { cb.selectedIndex = i; break; }
      }
      cb.disabled = true;
      cb.style.opacity = '.5';
      $('ckptLock').style.display = 'inline';
    }
    $('wfInfo').textContent = info.ckpt ? WF.short(info.ckpt) : '';
    if ($('modelHint')) $('modelHint').textContent = '外部工作流已锁定模型和专用节点；LoRA 权重可在下方分别调整';

    // 工作流里的每个 LoRA 节点单独初始化权重滑块
    S.loraLockedByWorkflow = true;
    S.workflowLoraWeights = {};
    (info.loraDetails || []).forEach(d => {
      const dw = Number.isFinite(Number(d.defaultWeight)) ? Number(d.defaultWeight) : (Number(d.weight) || 0);
      S.workflowLoraWeights[d.nodeId] = dw;
    });
    renderActiveLoras();

    // 双人分区：切换面板
    setDualMode(!!info.isDual);
    if (info.isDual) {
      // 填上工作流里的默认提示词
      const tmap = {};
      (info.texts || []).forEach(t => { tmap[t.title] = t.text; });
      for (const k in tmap) {
        if (k.indexOf('【基础】') >= 0 && $('baseBox')) $('baseBox').value = tmap[k];
        else if (k.indexOf('【左】') >= 0 && $('leftBox')) $('leftBox').value = tmap[k];
        else if (k.indexOf('【右】') >= 0 && $('rightBox')) $('rightBox').value = tmap[k];
        else if (k.indexOf('【负向】') >= 0 && $('dualNegBox')) $('dualNegBox').value = tmap[k];
      }
      toast('双人模式 · 先选区域，再添加标签', 2100);
    }

    // 采样器也锁定
    if (info.sampler) {
      const sb = $('samplerBox');
      for (let i = 0; i < sb.options.length; i++) {
        if (sb.options[i].value === info.sampler) { sb.selectedIndex = i; break; }
      }
      sb.disabled = true;
      sb.style.opacity = '.5';
    }
    if (info.scheduler) {
      const cb2 = $('schedBox');
      for (let i = 0; i < cb2.options.length; i++) {
        if (cb2.options[i].value === info.scheduler) { cb2.selectedIndex = i; break; }
      }
      cb2.disabled = true;
      cb2.style.opacity = '.5';
    }

    toast('已载入: ' + label);
  } catch (e) {
    console.error(e);
    toast('载入失败: ' + e.message);
  }
}


/* ============================================================
   预设（提示词快选）
   ============================================================ */
const PRESETS = [
  {
    name: '熟女',
    text: '1girl, solo, mature female, milf, onee san, tall, long legs, realistic proportions, ' +
          'slender, long black hair, detailed eyes, hooded eyes, sharp eyes, thick eyeliner, ' +
          'thin lips, large breasts, cowboy shot, standing, looking at viewer, indoors, ' +
          'soft lighting, masterpiece, best quality, highres',
    neg: 'mature'
  },
  {
    name: '熟女特写',
    text: '1girl, solo, mature female, milf, tall, realistic proportions, sharp eyes, ' +
          'mature face, defined jawline, thick eyeliner, thin lips, large breasts, ' +
          'upper body, looking at viewer, indoors, masterpiece, best quality',
    neg: 'mature'
  },
  {
    name: '极简',
    text: '1girl, solo, masterpiece, best quality, highres, asian, korean, ' +
          'pale skin, mature female, long wavy black hair, detailed eyes, hooded eyes, ' +
          'sharp eyes, thick eyeliner, thin lips, small nose, soft blush, large breasts, ' +
          'simple background',
    neg: null
  },
  {
    name: '双人',
    text: '2girls, multiple girls, masterpiece, best quality, highres, asian, ' +
          'korean, pale skin, two women, long hair, detailed eyes, thick eyeliner, ' +
          'thin lips, large breasts, simple background',
    neg: null
  },
  {
    name: '御姐OL',
    text: '1girl, solo, masterpiece, best quality, mature female, onee san, ' +
          'secretary, elegant, white shirt, pencil skirt, black pantyhose, high heels, ' +
          'looking at viewer, simple background',
    neg: 'mature'
  },
  {
    name: '赞妮风',
    text: 'masterpiece, best quality, anime style, no lineart, lineless, smooth shading, ' +
          'thick paint, korean illustration, 1girl, solo, mature female, detailed eyes, ' +
          'detailed hair, pale skin, simple background',
    neg: null
  },
  {
    name: '瘦高个',
    text: 'slender, tall, long legs, realistic proportions, thin waist, narrow shoulders, ' +
          'long limbs, lanky',
    neg: null
  },
  {
    name: '大胸大臀',
    text: 'large breasts, huge breasts, wide hips, thick thighs, curvy, hourglass figure, plump',
    neg: null
  },
  {
    name: '脸部精修',
    text: 'detailed face, beautiful detailed eyes, sharp eyes, hooded eyes, thick eyeliner, ' +
          'thin lips, small nose, defined jawline, mature face, pale skin, soft blush',
    neg: 'mature'
  },
  {
    name: '灯光氛围',
    text: 'cinematic lighting, rim light, soft lighting, depth of field, volumetric light, ' +
          'atmospheric',
    neg: null
  },
  {
    name: '写实·居家窗光',
    text: 'photorealistic portrait of an adult asian woman at home, natural window light, ' +
          'black long hair, casual knit sweater, relaxed pose, 50mm lens, f/2.0, ' +
          'real skin texture, visible pores, natural color grading, candid lifestyle photograph, RAW photo',
    neg: 'realistic'
  },
  {
    name: '写实·商业棚拍',
    text: 'professional studio portrait of an adult asian woman, seamless grey backdrop, softbox lighting, ' +
          'beauty dish, 85mm lens, sharp focus, realistic skin texture, subtle makeup, ' +
          'high-end commercial photography, editorial portrait, detailed hair, natural proportions',
    neg: 'realistic'
  },
  {
    name: '写实·咖啡馆',
    text: 'candid photograph of an adult asian woman sitting in a modern cafe, side window light, ' +
          'coffee cup on table, 35mm lens, shallow depth of field, natural makeup, soft smile, ' +
          'true-to-life colors, skin pores, lifestyle documentary photography',
    neg: 'realistic'
  },
  {
    name: '写实·夜景闪光',
    text: 'night street snapshot of an adult asian woman, direct camera flash, city lights bokeh, ' +
          'black dress, confident expression, 28mm lens, slight motion in background, ' +
          'raw candid photography, realistic skin, high contrast, authentic night color',
    neg: 'realistic'
  },
  {
    name: '写实·电影胶片',
    text: 'cinematic film still of an adult woman, 35mm Kodak Portra 400, warm practical lights, ' +
          'subtle grain, natural skin imperfections, muted teal and amber palette, ' +
          'medium shot, motivated lighting, realistic depth, analog photography',
    neg: 'realistic'
  },
  {
    name: '写实·晨光卧室',
    text: 'adult asian woman relaxing in a sunlit bedroom, white linen sheets, soft morning light, ' +
          'messy natural hair, bare shoulders, calm expression, 50mm lens, soft shadows, ' +
          'realistic skin texture, intimate lifestyle photograph, natural color',
    neg: 'realistic'
  },
  {
    name: '写实·浴室水汽',
    text: 'photorealistic adult woman in a modern bathroom, warm water vapor, wet hair, glass and tile reflections, ' +
          'soft diffused light, close portrait, realistic wet skin, natural proportions, ' +
          '35mm editorial photography, moisture droplets, high detail',
    neg: 'realistic'
  },
  {
    name: '写实·泳池日光',
    text: 'adult asian woman beside a sunny swimming pool, late afternoon sunlight, wet hair, swimwear, ' +
          'natural body proportions, 50mm lens, crisp highlights, water reflections, ' +
          'realistic skin and pores, vacation lifestyle photograph, vibrant natural colors',
    neg: 'realistic'
  },
  {
    name: '写实·街头随拍',
    text: 'street style candid photo of an adult asian woman walking in the city, overcast daylight, ' +
          'tailored coat, crossbody bag, 35mm lens, eye level, natural stride, ' +
          'realistic skin, authentic urban background, documentary fashion photography',
    neg: 'realistic'
  },
  {
    name: '写实·镜前自拍',
    text: 'realistic mirror selfie of an adult asian woman in a bedroom, smartphone camera perspective, ' +
          'natural indoor light, fitted top, relaxed pose, slight lens distortion, ' +
          'true skin texture, casual social media photo, authentic colors',
    neg: 'realistic'
  },
  {
    name: '写实·全身低机位',
    text: 'full body photograph of a tall adult asian woman, low camera angle, natural standing pose, ' +
          'black fitted dress, heels, 35mm lens, clean modern interior, balanced proportions, ' +
          'realistic skin, editorial fashion photography, full head to toe in frame',
    neg: 'realistic'
  },
  {
    name: '写实·半身肖像',
    text: 'half body portrait of a mature adult asian woman, 85mm lens, soft side light, ' +
          'black silk blouse, confident calm gaze, natural makeup, detailed eyes, ' +
          'fine skin texture, neutral background, premium editorial photography',
    neg: 'realistic'
  },
  {
    name: '写实·脸部特写',
    text: 'extreme close-up face portrait of an adult asian woman, 100mm macro lens, soft window light, ' +
          'natural skin pores, fine lines, individual eyelashes, subtle skin imperfections, ' +
          'brown eyes, natural lips, sharp focus, realistic color, beauty editorial photography',
    neg: 'realistic'
  },
  {
    name: '写实·皮肤毛孔',
    text: 'photorealistic adult woman portrait, visible skin pores, natural tiny blemishes, peach fuzz, ' +
          'mixed dry and oily skin texture, soft directional light, 85mm lens, ' +
          'no beauty filter, authentic human detail, high resolution, documentary portrait',
    neg: 'realistic'
  },
  {
    name: '写实·黑色礼服',
    text: 'elegant adult asian woman in a black evening dress, hotel lobby at night, warm chandelier light, ' +
          'full body fashion portrait, 50mm lens, realistic fabric folds, natural skin, ' +
          'confident pose, luxury editorial photography, balanced proportions',
    neg: 'realistic'
  },
  {
    name: '写实·白衬衫办公',
    text: 'professional adult asian woman in a white shirt and black trousers, modern office, ' +
          'large windows, natural daylight, half body, 50mm lens, realistic skin, ' +
          'natural expression, corporate lifestyle photography, clean composition',
    neg: 'realistic'
  },
  {
    name: '写实·成人私房',
    text: 'adult mature woman boudoir photography, hotel bedroom, soft warm bedside lamp, ' +
          'black lace lingerie, natural curves, relaxed confident pose, 50mm lens, ' +
          'realistic skin texture, tasteful intimate portrait, all subjects clearly adult',
    neg: 'realistic'
  },
  {
    name: '写实·成人情侣',
    text: 'photorealistic adult man and adult woman couple in a modern bedroom, natural morning light, ' +
          'warm intimate embrace, realistic proportions, detailed skin, 35mm candid photography, ' +
          'natural expressions, authentic body anatomy, all subjects clearly adult',
    neg: 'realistic'
  },
];

const STD_NEG_TEXT = '3d, realistic, photo, sketch, thick lines, bold outlines, blurry, soft focus, depth of field, haze, glow, cute face, moe, chibi, speech bubble, comic, text, bar censor, censored, bad anatomy, bad hands, extra digits, multiple views, watermark, lowres, worst quality';

function initPresets() {
  renderPosPresets();
  renderNegPresets();
  renderCustomPresets();
}

/* ---------- 正向预设 ---------- */
function activePresetNames() {
  if (!window.NaiStudio?.isActive?.()) return S.appliedPresets;
  const tags = tagSets()[0];
  return PRESETS.filter(p => selectedTag(tags, p.text)).map(p => p.name);
}

function refreshPresetSelection() {
  const names = activePresetNames();
  const neg = getActiveTextBox(true)?.value || '';
  $('presetChips')?.querySelectorAll('.chip').forEach((chip, i) => {
    const on = !!PRESETS[i] && names.includes(PRESETS[i].name);
    chip.classList.toggle('on', on);
    chip.classList.toggle('stacked', on && S.presetStack);
  });
  $('negPresetChips')?.querySelectorAll('.chip').forEach((chip, i) => {
    chip.classList.toggle('on', NEG_PRESETS[i]?.text === neg);
  });
}

function renderPosPresets() {
  const box = $('presetChips');
  if (!box) return;
  box.innerHTML = '';

  // 叠加开关状态
  const tg = $('stackToggle');
  if (tg) {
    tg.classList.toggle('on', S.presetStack);
    tg.textContent = S.presetStack ? '🔗 叠加中' : '🔗 叠加';
  }

  const applied = activePresetNames();
  PRESETS.forEach(p => {
    const on = applied.indexOf(p.name) >= 0;
    const b = document.createElement('button');
    b.className = 'chip' + (on ? ' on' : '') + (S.presetStack && on ? ' stacked' : '');
    b.textContent = p.name;
    b.onclick = () => applyPreset(p, b);
    box.appendChild(b);
  });

  const clr = document.createElement('button');
  clr.className = 'chip neg';
  clr.textContent = '清空';
  clr.onclick = () => {
    getActiveTextBox(false).value = '';
    S.appliedPresets = [];
    clearActiveTags('posBox');
    renderPosPresets();
    updateCounts();
    toast('已清空正向');
  };
  box.appendChild(clr);
}

/** 叠加开关 */
function togglePresetStack() {
  S.presetStack = !S.presetStack;
  localStorage.setItem('comfy_stack', S.presetStack ? '1' : '0');
  if (!S.presetStack) S.appliedPresets = [];
  renderPosPresets();
  toast(S.presetStack ? '叠加模式：点多个预设会累加' : '覆盖模式：每次替换');
}

/** 套用预设 */
function applyPreset(p, btn) {
  const box = getActiveTextBox(false);
  if (!box) return;
  const naiActive = !!window.NaiStudio?.isActive?.();
  const negEl = getActiveTextBox(true);

  const negText = (p.neg === 'mature') ? NEG_PRESETS_MASTER()
                : (p.neg === 'realistic' ? negRealisticText() : negStandardText());

  if (S.presetStack) {
    const applied = activePresetNames();
    const idx = applied.indexOf(p.name);
    if (idx >= 0) {
      // 取消：移除
      if (!naiActive) S.appliedPresets.splice(idx, 1);
      box.value = removePromptForActiveEditor(box.value, p.text);
      toast('已移除：' + p.name);
    } else {
      // 叠加（自动去重）
      if (!naiActive) S.appliedPresets.push(p.name);
      box.value = mergePromptForActiveEditor(box.value, p.text);
      if (negEl && !negEl.value.trim()) negEl.value = negText;
      toast('叠加：' + p.name + '（共 ' + (naiActive ? applied.length + 1 : S.appliedPresets.length) + ' 个）');
    }
  } else {
    // 覆盖
    box.value = naiActive ? (window.NaiTags?.sort?.(p.text) || p.text) : p.text;
    if (negEl) negEl.value = negText;
    if (!naiActive) S.appliedPresets = [p.name];
    toast('已套用：' + p.name);
  }

  renderPosPresets();
  updateCounts();
}

/* ---------- 负面词预设 ---------- */
const NEG_PRESETS = [
  {
    name: '标准',
    text: '3d, realistic, photo, sketch, thick lines, bold outlines, blurry, soft focus, ' +
          'depth of field, haze, glow, cute face, moe, chibi, speech bubble, comic, text, ' +
          'bar censor, censored, bad anatomy, bad hands, extra digits, multiple views, ' +
          'watermark, lowres, worst quality'
  },
  {
    name: '极简',
    text: 'lowres, worst quality, bad anatomy, bad hands, extra digits, watermark, text, 3d'
  },
  {
    name: '加强',
    text: '3d, realistic, photo, photographic, sketch, rough sketch, thick lines, bold outlines, ' +
          'blurry, soft focus, depth of field, haze, glow, bloom, lens flare, ' +
          'cute face, moe, chibi, childlike face, big eyes, ' +
          'speech bubble, comic, text, signature, watermark, username, logo, ' +
          'bar censor, mosaic censoring, censored, ' +
          'bad anatomy, bad hands, missing fingers, extra digits, fused fingers, ' +
          'extra limbs, extra arms, malformed limbs, disfigured, deformed, ' +
          'multiple views, multiple panels, cropped, out of frame, ' +
          'lowres, worst quality, low quality, jpeg artifacts, normal quality'
  },
  {
    name: '防分身',
    text: 'multiple views, multiple panels, split screen, character sheet, ' +
          'duplicate, clones, extra person, crowd, ' +
          'fused bodies, conjoined, merged, two heads on one body, ' +
          'same face, identical faces'
  },
  {
    name: '防女化',
    text: '1girl, female, woman, breasts, feminine face, makeup, lipstick, ' +
          'long hair, wide hips, curvy, cleavage'
  },
  {
    name: '写实基础',
    text: 'lowres, worst quality, low quality, normal quality, blurry, out of focus, ' +
          'overexposed, underexposed, oversaturated, plastic skin, wax skin, airbrushed, ' +
          'bad anatomy, bad hands, deformed hands, missing fingers, extra fingers, fused fingers, ' +
          'extra limbs, malformed limbs, text, watermark, logo, jpeg artifacts'
  },
  {
    name: '写实加强',
    text: 'lowres, worst quality, low quality, normal quality, blurry, soft focus, noisy, ' +
          'plastic skin, waxy skin, doll-like face, over-smoothed, HDR, oversaturated, color clipping, ' +
          'bad anatomy, disfigured, deformed, bad hands, missing fingers, extra digits, fused fingers, ' +
          'extra limbs, duplicate, clone, cropped, cut off, out of frame, text, watermark, logo, jpeg artifacts'
  },
  {
    name: '写实人像',
    text: 'cartoon, anime, illustration, 3d render, cgi, painting, plastic skin, airbrushed, ' +
          'doll face, over-smoothed skin, unnatural proportions, oversized eyes, small nose, ' +
          'bad hands, extra fingers, fused fingers, distorted face, asymmetrical eyes, ' +
          'cropped head, out of frame, blurry, lowres, text, watermark, logo'
  },
  {
    name: '写实解剖',
    text: 'bad anatomy, bad proportions, deformed body, extra limbs, missing limbs, extra arms, extra legs, ' +
          'fused limbs, third leg, extra torso, extra fingers, fused fingers, missing fingers, ' +
          'bad hands, twisted neck, broken wrists, duplicated body, conjoined, text, watermark, lowres'
  },
  {
    name: '写实去塑料',
    text: 'plastic skin, waxy skin, porcelain skin, rubber skin, airbrushed, beauty filter, ' +
          'over-smoothed skin, glowing skin, excessive makeup, doll-like face, cgi, 3d render, ' +
          'over-sharpened, halo, blurry, lowres, worst quality'
  },
  {
    name: '写实抗裁切',
    text: 'cropped, cut off head, cut off feet, out of frame, partial body, bad framing, ' +
          'multiple views, split screen, collage, text, watermark, logo, extra person, duplicate, lowres'
  },
];

function renderNegPresets() {
  const box = $('negPresetChips');
  if (!box) return;
  box.innerHTML = '';

  NEG_PRESETS.forEach(p => {
    const b = document.createElement('button');
    b.className = 'chip neg';
    b.textContent = p.name;
    b.onclick = () => {
      const el = getActiveTextBox(true);
      if (!el) return;
      el.value = p.text;
      updateCounts();
      document.querySelectorAll('#negPresetChips .chip').forEach(c => c.classList.remove('on'));
      b.classList.add('on');
      toast('已套用负面预设：' + p.name);
    };
    box.appendChild(b);
  });

  const clr = document.createElement('button');
  clr.className = 'chip';
  clr.textContent = '清空';
  clr.onclick = () => {
    const el = getActiveTextBox(true);
    if (el) el.value = '';
    updateCounts();
    box.querySelectorAll('.chip.on').forEach(b => b.classList.remove('on'));
    toast('已清空负向');
  };
  box.appendChild(clr);
}

/* ---------- 自定义预设 ---------- */
function renderCustomPresets() {
  const card = $('customPresetCard');
  const posList = $('customPosList');
  const negList = $('customNegList');
  const cnt = $('customCount');
  if (!posList || !negList) return;

  const posArr = S.customPresets.pos || [];
  const negArr = S.customPresets.neg || [];
  const total = posArr.length + negArr.length;

  if (!total) {
    if (card) card.style.display = 'none';
    return;
  }
  if (card) card.style.display = 'block';
  if (cnt) cnt.textContent = total + ' 个';

  // 渲染一栏
  const renderCol = (container, arr, type) => {
    container.innerHTML = '';
    if (!arr.length) {
      const e = document.createElement('div');
      e.className = 'col-empty';
      e.textContent = '还没有';
      container.appendChild(e);
      return;
    }
    arr.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'col-item';

      const t = document.createElement('span');
      t.className = 't';
      t.textContent = item.name;
      t.title = item.text;

      const x = document.createElement('button');
      x.className = 'x';
      x.textContent = '×';
      x.onclick = async (e) => {
        e.stopPropagation();
        const ok = await uiConfirm('只会删除保存在这台设备上的自定义预设，不影响提示词输入框中的内容。', {
          title: '删除预设「' + item.name + '」？', confirmText: '删除预设', danger: true, tone: 'danger',
        });
        if (!ok) return;
        S.customPresets[type].splice(idx, 1);
        saveCustomPresets();
        renderCustomPresets();
        toast('已删除');
      };

      row.onclick = () => {
        const box = getActiveTextBox(type === 'neg');
        if (!box) return;

        // 自定义预设也支持叠加
        if (S.presetStack && type === 'pos') {
          const before = box.value;
          box.value = mergePromptForActiveEditor(box.value, item.text);
          const added = window.NaiStudio?.isActive?.() && window.NaiTags
            ? Math.max(0, window.NaiTags.split(box.value).length - window.NaiTags.split(before).length)
            : countDiff(before, box.value);
          toast(added > 0 ? ('叠加：' + item.name + '（+' + added + ' 词）') : ('「' + item.name + '」的词都已存在'));
          if (added === 0) return;
        } else {
          box.value = window.NaiStudio?.isActive?.() && type === 'pos'
            ? (window.NaiTags?.sort?.(item.text) || item.text) : item.text;
          toast('已套用：' + item.name);
        }
        updateCounts();
        setTimeout(() => showPage('draw'), 380);
      };

      row.appendChild(t);
      row.appendChild(x);
      container.appendChild(row);
    });
  };

  renderCol(posList, posArr, 'pos');
  renderCol(negList, negArr, 'neg');
}


async function saveCustomPreset(type) {
  let text = '';
  if (type === 'pos') {
    if (window.NaiStudio?.isActive?.()) {
      text = getActiveTextBox(false)?.value || '';
    } else if (S.isDual) {
      const b = $('baseBox'), l = $('leftBox'), r = $('rightBox');
      text = [b && b.value, l && l.value, r && r.value].filter(Boolean).join(', ');
    } else {
      text = ($('posBox') && $('posBox').value) || '';
    }
  } else {
    text = window.NaiStudio?.isActive?.()
      ? (getActiveTextBox(true)?.value || '')
      : S.isDual
      ? (($('dualNegBox') && $('dualNegBox').value) || '')
      : (($('negBox') && $('negBox').value) || '');
  }

  if (!text.trim()) { toast('当前框是空的，填点内容再保存'); return; }

  const name = await uiPrompt('输入一个容易识别的名称，之后可以在「我的预设」里再次使用。', type === 'pos' ? '我的正向' : '我的负向', {
    title: '保存为自定义预设', confirmText: '保存预设', placeholder: '预设名称', maxLength: 24,
  });
  if (name === null) return;
  const cleanName = name.trim();
  if (!cleanName) { toast('预设名称不能为空'); return; }

  if (!S.customPresets[type]) S.customPresets[type] = [];
  const items = S.customPresets[type];
  const nameKey = cleanName.toLocaleLowerCase();
  const textKey = value => {
    if (window.NaiStudio?.isActive?.() && window.NaiTags) return window.NaiTags.split(value).map(window.NaiTags.key).filter(Boolean).sort().join(',');
    return String(value || '').split(',').map(part => part.trim().replace(/\s+/g, ' ').toLocaleLowerCase()).filter(Boolean).join(',');
  };
  const sameName = items.find(item => String(item.name || '').trim().toLocaleLowerCase() === nameKey);
  const sameText = items.find(item => textKey(item.text) === textKey(text));

  if (sameName && sameText === sameName) {
    await uiAlert('名称和内容都已保存在「' + sameName.name + '」，没有重复添加。', {title:'预设已存在'});
    return;
  }
  if (sameName) {
    const replace = await uiConfirm('已有同名预设「' + sameName.name + '」。要用当前提示词替换它吗？', {
      title:'发现同名预设', confirmText:'替换已有', cancelText:'返回',
    });
    if (!replace) return;
    sameName.text = text.trim();
    saveCustomPresets();
    renderCustomPresets();
    toast('已更新「' + sameName.name + '」');
    return;
  }
  if (sameText) {
    const proceed = await uiConfirm('这段提示词与「' + sameText.name + '」的内容相同，仍要另存一份吗？', {
      title:'发现重复提示词', confirmText:'仍要保存', cancelText:'取消保存',
    });
    if (!proceed) return;
  }

  items.push({ name: cleanName, text: text.trim() });
  saveCustomPresets();
  renderCustomPresets();
  toast('✅ 已保存「' + cleanName + '」');
}

function saveCustomPresets() {
  localStorage.setItem('comfy_custom_presets', JSON.stringify(S.customPresets));
}

/* ============================================================
   种子生成后控制（after_generate）
   ============================================================ */
const AFTERGEN_MODES = [
  { v: 'randomize', n: '随机', d: '每张都换种子' },
  { v: 'fixed', n: '固定', d: '一直用同一个种子' },
  { v: 'increment', n: '递增', d: '每张 +1' },
  { v: 'decrement', n: '递减', d: '每张 -1' },
];

function initAfterGen() {
  const box = $('afterGenChips');
  if (!box) return;
  box.innerHTML = '';

  AFTERGEN_MODES.forEach(m => {
    const b = document.createElement('button');
    b.className = 'chip' + (m.v === S.afterGen ? ' on' : '');
    b.textContent = m.n;
    b.title = m.d;
    b.onclick = () => {
      S.afterGen = m.v;
      localStorage.setItem('comfy_aftergen', m.v);
      document.querySelectorAll('#afterGenChips .chip').forEach(c => c.classList.remove('on'));
      b.classList.add('on');
      toast(m.n + '：' + m.d);
    };
    box.appendChild(b);
  });
}

function applyAfterGen(usedSeed) {
  const box = $('seedBox');
  if (!box) return;
  switch (S.afterGen) {
    case 'fixed':
      box.value = usedSeed;
      break;
    case 'increment':
      box.value = usedSeed + 1;
      break;
    case 'decrement':
      box.value = Math.max(0, usedSeed - 1);
      break;
    case 'randomize':
    default:
      box.value = -1;
      break;
  }
}

/* ============================================================
   保存图片到相册
   ============================================================ */
function drawSaveName(filename) {
  const name = (filename || 'image').replace(/[\\/:*?"<>|]/g, '_');
  return 'ComfyDraw_' + (/\.(?:png|jpe?g|webp|gif|avif|bmp)$/i.test(name) ? name : name + '.png');
}

async function saveImage() {
  if (!S.curImage) { toast('还没有图'); return; }
  const { filename, seed, w, h } = S.curImage;
  const url = await cachedImageUrlAsync(filename) || S.curImage.dataUrl || serverImageUrl(filename);
  if (!url) { toast('没有可保存的图片'); return; }
  const saveName = drawSaveName(filename);

  // 优先用 Android 桥接（能存到相册）
  if (window.AndroidBridge && typeof window.AndroidBridge.saveImage === 'function') {
    toast('正在保存…');
    try {
      window.AndroidBridge.saveImage(url, saveName, seed, w, h);
      return;
    } catch (e) {
      console.warn('桥接失败，走浏览器下载', e);
    }
  }

  // 浏览器兜底：fetch → blob → a[download]
  try {
    toast('正在下载…');
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const blob = await r.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = saveName;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 1000);
    toast('已下载到「下载」文件夹');
  } catch (e) {
    toast('保存失败: ' + e.message);
  }
}

// Java 回调：保存成功/失败
window.onSaveResult = function (ok, msg) {
  toast(ok ? '✅ 已保存到相册' : '保存失败: ' + msg, 3000);
};



/** 判断文本框里有没有某个标签（忽略权重括号） */
/**
 * 判断文本框里是否包含某个标签
 * 支持多词标签（如 "squatting, hugging own legs" = 两个词都要在）
 */
/**
 * 判断某个标签按钮该不该高亮
 * 两个条件都要满足：
 *   ① 用户点过这个标签（记录在 activeTags 里）
 *   ② 框里确实还有它的所有子词（手动删了要灭）
 *
 * 这样能解决「八头身 = 8 head proportions, tall」和
 * 「高挑身材 = tall」共享 tall 导致同时亮的问题。
 */
/**
 * 判断标签按钮该不该高亮
 *
 * 规则：只看框里有没有这个词（支持粘贴、手动输入）
 *   - 单字标签：那个词在框里 → 亮
 *   - 多词标签（"squatting, hugging own legs"）：全部子词都在 → 亮
 *
 * 注意：如果两个标签共享一个词（如 "tall"），
 * 框里有 tall 时两个都会亮 —— 这是正确行为，因为框里确实同时满足。
 */
function boxHasTag(text, tag, boxId) {
  if (!tag) return false;

  const needles = String(tag).split(',').map(normTag).filter(Boolean);
  if (!needles.length) return false;

  const parts = String(text || '').split(',').map(normTag).filter(Boolean);
  if (!parts.length) return false;

  return needles.every(function(n) { return parts.indexOf(n) >= 0; });
}

/** 兼容旧调用（保留但不再使用点击记录） */
function getActiveTagSet(boxId) {
  const id = boxId || S.activeBoxId || 'posBox';
  if (!S.activeTags) S.activeTags = {};
  if (!S.activeTags[id]) S.activeTags[id] = new Set();
  return S.activeTags[id];
}

function clearActiveTags(boxId) {
  const id = boxId || S.activeBoxId || 'posBox';
  if (!S.activeTags) S.activeTags = {};
  S.activeTags[id] = new Set();
}

/** 取某个框的「已点标签」集合 */

/** 清空某个框的点击记录 */

/* ============================================================
   数量选择
   ============================================================ */
function initBatchChips() {
  const box = $('batchChips');
  if (!box) return;
  box.innerHTML = '';
  [1, 2, 3, 4, 6, 8].forEach(n => {
    const b = document.createElement('button');
    b.className = 'chip' + (n === S.batch ? ' on' : '');
    b.textContent = n + ' 张';
    b.onclick = () => {
      S.batch = n;
      updateDockSummary();
      localStorage.setItem('comfy_batch', n);
      document.querySelectorAll('#batchChips .chip').forEach(c => c.classList.remove('on'));
      b.classList.add('on');
      if (isApiMode()) {
        if (typeof updateApiModelHint === 'function') updateApiModelHint();
        toast(isNaiModel(selectedApiModel())
          ? ('在线 API 将生成 ' + n + ' 张，参考费用约 ¥' + (0.10 * n).toFixed(2))
          : ('在线 API 将生成 ' + n + ' 张'), 2600);
      } else {
        toast('一次生成 ' + n + ' 张');
      }
    };
    box.appendChild(b);
  });
}

/* ============================================================
   双人分区：激活框切换
   ============================================================ */
const DUAL_BOXES = [
  { id: 'baseBox',    cardId: 'dualBaseCard',  name: '基础' },
  { id: 'leftBox',    cardId: 'dualLeftCard',  name: '左' },
  { id: 'rightBox',   cardId: 'dualRightCard', name: '右' },
  { id: 'dualNegBox', cardId: null,            name: '负向' },
];

function initDualBoxes() {
  DUAL_BOXES.forEach(cfg => {
    $(cfg.id).addEventListener('focus', () => {
      if (S.activeBoxId !== cfg.id) setActiveDualBox(cfg.id, cfg.name);
    });
  });
}
function setActiveDualBox(id, name) {
  if (!S.isDual) return;
  S.activeBoxId = id;
  DUAL_BOXES.forEach(cfg => {
    const box = $(cfg.id);
    box.closest('.card').hidden = cfg.id !== id;
    box.classList.toggle('dual-active',cfg.id === id);
  });
  document.querySelectorAll('.dual-tabs button').forEach(b => {
    b.setAttribute('aria-pressed',String(b.getAttribute('aria-controls') === id));
  });
  if (document.body.dataset.page === 'tags') renderTags();
}

/** 当前该往哪个框写标签 */
function getActiveTextBox(isNeg) {
  if (window.NaiStudio?.isActive?.()) return window.NaiStudio.targetBox(isNeg);
  if (isNeg) {
    // 负面词永远进负向框
    return S.isDual ? $('dualNegBox') : $('negBox');
  }
  if (S.isDual) {
    return $(S.activeBoxId) || $('baseBox');
  }
  return $('posBox');
}

/** 切换单人/双人显示 */
function setDualMode(dual) {
  S.isDual = dual;
  window.PromptDraft?.change();
  const single = $('singlePrompt');
  const dualEl = $('dualPrompt');
  if (single) single.style.display = dual ? 'none' : 'block';
  if (dualEl) dualEl.style.display = dual ? 'block' : 'none';

  if (dual) {
    setActiveDualBox('baseBox', '基础');
  } else {
    clearActiveTags('baseBox');
    clearActiveTags('leftBox');
    clearActiveTags('rightBox');
    clearActiveTags('dualNegBox');
    S.activeBoxId = 'posBox';
    setStatus('');
    if (document.body.dataset.page === 'tags') renderTags();
  }
}


/* ============================================================
   把所有原生 <select> 换成自定义选择器
   ============================================================ */
function enhanceAllSelects() {
  if (typeof enhanceSelect !== 'function') {
    console.warn('cselect.js 未加载');
    return;
  }
  const cfg = [
    ['sizeSelect', { title: '选择分辨率', compact: false }],
    ['apiModelBox',{ title: '选择在线模型' }],
    ['wfBox',      { title: '选择工作流' }],
    ['ckptBox',    { title: '选择模型' }],
    ['samplerBox', { title: '采样器', compact: true }],
    ['schedBox',   { title: '调度器', compact: true }],
  ];
  cfg.forEach(([id, opts]) => {
    const el = $(id);
    if (el) enhanceSelect(el, opts || {});
  });
}


/* ============================================================
   batch 结果展示（多图切换）
   ============================================================ */
async function showBatchResult(urls, seed, w, h) {
  if (!urls || !urls.length) return;
  S.batchImages = urls;
  S.batchIdx = urls.length - 1;

  // 主预览显示最后一张，但要给全部图片写历史
  const last = urls[urls.length - 1].filename;

  // 先写入全部的旧图（除最后一张），最后一张交给 showResult 写
  for (let i = 0; i < urls.length - 1; i++) {
    const fn = urls[i].filename;
    const cached = await cacheHistoryImage(fn, urls[i].url);
    const ex = S.history.findIndex(x => x.filename === fn);
    if (ex >= 0) S.history.splice(ex, 1);
    S.history.unshift({ filename: fn, seed, w, h, ts: Date.now(), prompt: S.lastGen || null, cached });
  }
  persistHistory();

  await showResult(last, seed, w, h);

  if (urls.length > 1) {
    setStatus('完成 ' + urls.length + ' 张  ' + w + '×' + h + '  种子 ' + seed);
  }
}

function renderBatchStrip() {
  // 缩略图条已移除，图片直接用预览区看
  return;
}


/* ============================================================
   生成方式（同时画 / 排队画）
   ============================================================ */
function initModeChips() {
  const box = $('modeChips');
  if (!box) return;
  box.innerHTML = '';

  const modes = [
    { v: false, n: '⚡ 同时画', tip: 'N 张一起算，快约 20%，显存多占约 0.3GB/张' },
    { v: true,  n: '🐢 排队画', tip: '一张一张画，显存几乎不涨，可以开很多张' },
  ];

  modes.forEach(m => {
    const b = document.createElement('button');
    b.className = 'chip' + (m.v === S.queueMode ? ' on' : '');
    b.textContent = m.n;
    b.title = m.tip;
    b.onclick = () => {
      S.queueMode = m.v;
      localStorage.setItem('comfy_queuemode', m.v ? '1' : '0');
      document.querySelectorAll('#modeChips .chip').forEach(c => c.classList.remove('on'));
      b.classList.add('on');
      toast(m.tip);
    };
    box.appendChild(b);
  });
}

/* ============================================================
   排队生成（一张一张画，省显存）
   ============================================================ */
async function queuedGenerate(flowBase) {
  const total = S.batch;
  const allFiles = [];

  for (let i = 0; i < total; i++) {
    if (S.stopRequested) return allFiles;

    const cur = i + 1;
    setStatus('排队生成 ' + cur + ' / ' + total + ' …');
    $('progressBar').style.width = ((cur - 1) / total * 100) + '%';

    // 强制 batch=1
    const built = buildWorkflow(1);
    const wf = built.wf;
    await ensureProgressSocket();

    let pid;
    try {
      pid = await submitDirectPrompt(wf);
      if (S.stopRequested) return allFiles;
    } catch (e) {
      if (S.stopRequested) return allFiles;
      throw new Error('第 ' + cur + ' 张提交失败: ' + e.message);
    }

    // 等这张完成
    const t0 = Date.now();
    let files = null;
    const estPerImg = Math.max(6, (parseInt($('stepsBox').value) || 30) * 0.5 *
                               Math.max(0.4, Math.min(2.5, (built.w * built.h) / (832 * 1216))));

    var missCount = 0;
    var lastQC = 0;
    var qT0 = Date.now();
    while (Date.now() - t0 < Math.max(180000, estPerImg * 6000)) {
      if (S.stopRequested) return allFiles;
      await new Promise(r => setTimeout(r, 900));
      if (S.stopRequested) return allFiles;

      // 每 4 秒检查任务是否还在队列
      var el2 = (Date.now() - qT0) / 1000;
      if (el2 - lastQC >= 4) {
        lastQC = el2;
        try {
          var qr2 = await fetch(api('/queue'), { signal: AbortSignal.timeout(6000) });
          var q2 = await qr2.json();
          if (S.stopRequested) return allFiles;
          var inQ = (q2.queue_running || []).some(function(x){ return x[1] === pid; }) ||
                    (q2.queue_pending || []).some(function(x){ return x[1] === pid; });
          if (inQ) { missCount = 0; }
          else {
            missCount++;
            if (missCount >= 2) {
              toast('第 ' + cur + ' 张任务丢失，跳过');
              break;
            }
          }
        } catch (e2) { }
      }

      try {
        const r = await fetch(api('/history/' + pid), { signal: AbortSignal.timeout(12000) });
        const j = await r.json();
        if (S.stopRequested) return allFiles;
        const entry = j[pid];
        if (entry) {
          const f = [];
          for (const k in (entry.outputs || {})) {
            const imgs = entry.outputs[k].images;
            if (imgs) imgs.forEach(im => f.push(im.filename));
          }
          if (f.length) { files = f; break; }
        }
        const sec = (Date.now() - t0) / 1000;
        const baseP = (cur - 1) / total * 100;
        const real = getProgressInfo(pid);
        if (real) {
          const span = 100 / total;
          $('progressBar').style.width = Math.min(97, baseP + span * real.percent / 100) + '%';
          setStatus('第 ' + cur + '/' + total + ' 张 · ' + real.label + '  ' + Math.round(sec) + 's');
        } else {
          const stepP = Math.min(95, sec / estPerImg * 95) / total;
          $('progressBar').style.width = Math.min(97, baseP + stepP) + '%';
          const left = sec < estPerImg ? ('  剩约 ' + Math.max(1, Math.round(estPerImg - sec)) + 's') : '';
          setStatus('排队 ' + cur + '/' + total + '  ' + Math.round(sec) + 's' + left);
        }
      } catch (e) { }
    }

    S.currentPromptId = null;
    if (S.stopRequested) return allFiles;
    if (!files) { toast('第 ' + cur + ' 张超时'); continue; }
    $('progressBar').style.width = (cur / total * 100) + '%';
    allFiles.push(...files);

    // ===== 每出一张就立刻显示 =====
    try {
      const urls = allFiles.map(fn => ({
        filename: fn,
        url: api('/view?filename=' + encodeURIComponent(fn) + '&type=output')
      }));
      S.batchImages = urls;
      S.batchIdx = urls.length - 1;

      // 主预览显示最新一张
      const img = $('previewImg');
      if (img) {
        img.src = urls[S.batchIdx].url;
        img.style.display = 'block';
      }
      $('previewEmpty').style.display = 'none';
      $('previewBox').classList.remove('is-empty');
      $('previewTools').style.display = 'flex';
      $('zoomBadge').style.display = 'block';
      $('saveBtn').style.display = 'flex';

      // 等图片加载完再适应
      if (img) {
        img.onload = () => { fitImage(); };
      }

      // 刷新缩略图条
      renderBatchStrip();

      // 更新当前图（给保存用）
      S.curImage = { filename: files[files.length - 1], seed: 0, w: 0, h: 0 };

      // 每张都进历史
      for (const fn of files) {
        const cached = await cacheHistoryImage(fn, api('/view?filename=' + encodeURIComponent(fn) + '&type=output'));
        const ex = S.history.findIndex(x => x.filename === fn);
        if (ex >= 0) S.history.splice(ex, 1);
        S.history.unshift({ filename: fn, seed: 0, w: 0, h: 0, ts: Date.now(), prompt: S.lastGen || null, cached });
      }
      persistHistory();

      setStatus('已出 ' + allFiles.length + ' / ' + total + ' 张  ·  继续排队…');
      toast('第 ' + allFiles.length + ' 张完成', 1200);
    } catch (e) { }
  }

  return allFiles;
}


/* ============================================================
   负面词辅助
   ============================================================ */
function negStandardText() {
  const std = (typeof NEG_PRESETS !== 'undefined')
    ? NEG_PRESETS.find(p => p.name === '标准')
    : null;
  return std ? std.text : 'lowres, worst quality, bad anatomy, bad hands, extra digits';
}

function negRealisticText() {
  const p = (typeof NEG_PRESETS !== 'undefined') ? NEG_PRESETS.find(x => x.name === '写实基础') : null;
  return p ? p.text : 'lowres, worst quality, low quality, blurry, plastic skin, bad anatomy, bad hands, extra fingers, text, watermark, jpeg artifacts';
}

function builtinDefaultNegativeText() {
  if (isApiMode()) return API_DEFAULT_NEGATIVE;
  const m = getSelectedModel();
  const family = m ? m.family : 'sdxl';
  if (family === 'qwen') {
    return '油画，绘画，插画，3D渲染，塑料感，磨皮，过度光滑，卡通，多余的手，多余的腿，身体粘连，文字，水印，模糊，低质量';
  }
  if (family === 'krea2' || family === 'zimage') {
    return '油画，插画，3D渲染，塑料感，磨皮，卡通，多余的手，多余的腿，身体粘连，文字，水印，模糊，低质量';
  }
  if (m && /kimeo_style/i.test(m.name || '')) return STD_NEG_TEXT;
  return negRealisticText();
}

function applyWorkflowDefaultNegative() {
  let text = '';
  let source = '';
  if (S.curWfJson) {
    const info = S.curWorkflow && S.curWorkflow.info;
    text = (info && (info.negativeText || ((info.negativeTexts || [])[0] || {}).text)) || '';
    source = S.curWorkflow ? S.curWorkflow.name : '当前工作流';
  } else {
    text = builtinDefaultNegativeText();
    source = '当前内置模型';
  }
  if (!text) { toast('这个工作流没有可用的默认负面提示词'); return; }

  const el = getActiveTextBox(true);
  if (!el) return;
  el.value = text;
  clearActiveTags(S.isDual ? 'dualNegBox' : 'negBox');
  updateCounts();
  if (typeof refreshTagHighlight === 'function') refreshTagHighlight();
  toast('已写入「' + source + '」的默认负面词', 2200);
}

/** 熟女专用：标准 + 压制头大/幼态 */
function NEG_PRESETS_MASTER() {
  return negStandardText() +
    ', big head, large head, small body, short stature, childlike proportions, ' +
    'loli, oversized head, big face, big eyes, round face, baby face, cute face';
}


/* ============================================================
   提示词合并去重
   ============================================================ */

/** 归一化一个 tag 用于比较（忽略大小写、外层括号、权重） */
function normTag(t) {
  let x = String(t).replace(/[\u00a0\u3000]/g, ' ').trim().toLowerCase();
  // 去掉外层 () [] {}
  x = x.replace(/^[\(\[{]+/, '').replace(/[\)\]}]+$/, '');
  // 去掉 :1.2 权重
  x = x.replace(/:\s*[\d.]+\s*$/, '');
  // 去多余空格
  x = x.replace(/\s+/g, ' ').trim();
  return x;
}

/** 合并两段提示词，自动去重，保留原顺序 */
function mergePrompt(existing, adding) {
  const seen = new Set();
  const out = [];

  const push = (raw) => {
    const t = String(raw).trim();
    if (!t) return;
    const k = normTag(t);
    if (!k) return;
    if (seen.has(k)) return;
    seen.add(k);
    out.push(t);
  };

  String(existing || '').split(',').forEach(push);
  String(adding || '').split(',').forEach(push);

  return out.join(', ');
}

function mergePromptForActiveEditor(existing, adding) {
  if (window.NaiStudio?.isActive?.() && window.NaiTags?.toggle) return window.NaiTags.toggle(existing, adding, true);
  return mergePrompt(existing, adding);
}

function removePromptForActiveEditor(existing, removing) {
  if (window.NaiStudio?.isActive?.() && window.NaiTags?.toggle) {
    return window.NaiTags.split(removing).reduce(function (prompt, tag) {
      return window.NaiTags.toggle(prompt, tag, false);
    }, existing || '');
  }
  const removeParts = String(removing || '').split(',').map(x => x.trim()).filter(Boolean);
  return String(existing || '').split(',').map(x => x.trim()).filter(x => x && removeParts.indexOf(x) < 0).join(', ');
}

/** 合并后增加了多少词 */
function countDiff(before, after) {
  const a = String(before || '').split(',').map(x => normTag(x)).filter(Boolean);
  const b = String(after || '').split(',').map(x => normTag(x)).filter(Boolean);
  return Math.max(0, b.length - a.length);
}
