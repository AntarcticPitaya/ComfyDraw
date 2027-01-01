/* ============================================================
   绘图台 v7.3.6 · 语言模型、流式输出、人物卡、独立会话、内置 Skill 与图片对话
   ------------------------------------------------------------
   - 连接任意 OpenAI 兼容的 /models 与 /chat/completions
   - API Key 使用 Android Keystore 独立加密；浏览器调试只用会话存储
   - 普通文字和图片消息默认不附加系统提示词
   - 预注入会随提示词模式聊天发送；不会改变模型服务端的规则
   ============================================================ */

const LLM_DEFAULT_BASE = 'https://api.deepseek.com/v1';
const LLM_DEFAULT_MODEL = 'deepseek-flash';
const LLM_PREVIOUS_DEFAULT_MODEL = 'deepseek-chat';
const LLM_VISION_KEY = 'comfydraw_llm_vision_model_v1';
const LLM_ATTACHMENT_LIMIT = 4;
const LLM_ATTACHMENT_MAX_BYTES = 12 * 1024 * 1024;
function llmNormalizeBaseUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '').replace(/\/v1$/i, '').toLowerCase();
}

function llmLoadModel() {
  const raw = llmStorageGet('comfydraw_llm_model_v1', null);
  const base = llmStorageGet('comfydraw_llm_base_v1', LLM_DEFAULT_BASE) || LLM_DEFAULT_BASE;
  const isDefaultDeepSeek = llmNormalizeBaseUrl(base) === llmNormalizeBaseUrl(LLM_DEFAULT_BASE);
  if (isDefaultDeepSeek && (!raw || raw === LLM_PREVIOUS_DEFAULT_MODEL)) {
    try { localStorage.setItem('comfydraw_llm_model_v1', LLM_DEFAULT_MODEL); } catch (e) { }
    return LLM_DEFAULT_MODEL;
  }
  return raw || LLM_PREVIOUS_DEFAULT_MODEL;
}

function llmStorageGet(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value;
  } catch (e) { return fallback; }
}

// 旧版将三种内置模板写入本机。只比对长度和两组指纹，不在安装包保留原文。
function llmLoadInjection() {
  const textKey = 'comfydraw_llm_inject_text_v1';
  const switchKey = 'comfydraw_llm_inject_enabled_v1';
  const text = llmStorageGet(textKey, '');
  const legacy = {
    353: [0x8f4d36e1, 0xd732f649],
    261: [0xe33b400a, 0x4435e40e],
    285: [0xc5cd394a, 0x41195a82]
  }[text.length];
  if (legacy) {
    let a = 2166136261, b = 5381;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      a = Math.imul(a ^ c, 16777619);
      b = Math.imul(b, 33) ^ c;
    }
    if ((a >>> 0) === legacy[0] && (b >>> 0) === legacy[1]) {
      try {
        localStorage.removeItem(textKey);
        localStorage.removeItem(switchKey);
      } catch (e) { }
      return { injectText: '', injectEnabled: false };
    }
  }
  return { injectText: text, injectEnabled: !!text.trim() && llmStorageGet(switchKey, '0') === '1' };
}

function llmLoadHistory() {
  try {
    const raw = JSON.parse(localStorage.getItem('comfydraw_llm_history_v1') || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter(function (m) {
      return m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string';
    }).slice(-LLM_SESSION_MESSAGE_LIMIT);
  } catch (e) { return []; }
}

/* ---------- 人物卡、模式和独立会话存储 ---------- */

const LLM_PROMPT_MODE = 'prompt';
const LLM_SESSIONS_KEY = 'comfydraw_llm_sessions_v1';
const LLM_ACTIVE_MODE_KEY = 'comfydraw_llm_active_mode_v1';
const LLM_IMPORTED_CARDS_KEY = 'comfydraw_llm_imported_cards_v1';
const LLM_SESSION_MESSAGE_LIMIT = 60;
const LLM_MODE_SESSION_LIMIT = 30;
const LLM_SKILLS_KEY = 'comfydraw_llm_skills_v1';
const LLM_SKILL_LIMIT_COUNT = 20;
const LLM_SKILL_LIMIT_SINGLE_BYTES = 16 * 1024;
const LLM_SKILL_LIMIT_ENABLED_BYTES = 36 * 1024;
const LLM_SKILL_LIMIT_IMPORT_BYTES = 1024 * 1024;
const LLM_SKILL_NAME_MAX = 60;
const LLM_SKILL_DESC_MAX = 240;

function llmBuiltinCards() {
  // 不内置任何人物卡；角色均由用户自行导入 JSON。
  return [];
}

function llmLoadImportedCards() {
  try {
    const raw = JSON.parse(localStorage.getItem(LLM_IMPORTED_CARDS_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter(function (c) { return c && typeof c.id === 'string' && typeof c.name === 'string' && !c.builtIn; });
  } catch (e) { return []; }
}

function llmAllCards() {
  return llmBuiltinCards().concat(Array.isArray(LLM_STATE.importedCards) ? LLM_STATE.importedCards : []);
}

function llmCardById(id, cards) {
  if (!id) return null;
  const list = Array.isArray(cards) ? cards : llmAllCards();
  return list.find(function (c) { return c.id === id; }) || null;
}

function llmModeKeyForCard(id) { return 'card:' + id; }
function llmCardIdFromMode(mode) { return String(mode || '').indexOf('card:') === 0 ? String(mode).slice(5) : ''; }
function llmMakeLocalId(prefix) {
  return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

function llmNormalizeStoredMessages(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter(function (m) {
    return m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string';
  }).slice(-LLM_SESSION_MESSAGE_LIMIT).map(function (m) {
    const out = { role: m.role, content: m.content, ts: Number(m.ts) || Date.now() };
    if (m.model) out.model = String(m.model);
    if (m.usage && typeof m.usage === 'object') out.usage = m.usage;
    if (m.partial) out.partial = true;
    if (m.finishReason) out.finishReason = String(m.finishReason).slice(0, 32);
    if (m.reverseResult) out.reverseResult = true;
    if (m.greeting) out.greeting = true;
    if (Array.isArray(m.images) && m.images.length) {
      out.images = m.images.filter(function (im) { return im && typeof im.id === 'string'; }).slice(0, LLM_ATTACHMENT_LIMIT).map(function (im) {
        return { id: im.id, name: String(im.name || '参考图').slice(0, 80), width: Number(im.width) || 0, height: Number(im.height) || 0, mime: String(im.mime || 'image/jpeg') };
      });
    }
    return out;
  });
}

function llmDeriveSessionTitle(session) {
  if (!session || !Array.isArray(session.messages)) return '新会话';
  const first = session.messages.find(function (m) { return m.role === 'user' && String(m.content || '').trim(); });
  if (!first) return '新会话';
  const compact = String(first.content).replace(/\s+/g, ' ').trim();
  return compact.length > 22 ? compact.slice(0, 22) + '…' : compact;
}

function llmCreateSessionObject(modeId, cards) {
  const now = Date.now();
  const session = {
    id: llmMakeLocalId('s'), title: '新会话', messages: [], createdAt: now, updatedAt: now, activeAt: now,
  };
  const cardId = llmCardIdFromMode(modeId);
  const card = cardId ? llmCardById(cardId, cards) : null;
  if (card && card.greeting) {
    session.messages.push({ role: 'assistant', content: String(card.greeting), ts: now, greeting: true });
  }
  session.title = llmDeriveSessionTitle(session);
  return session;
}

function llmNormalizeSession(raw, modeId, cards) {
  if (!raw || typeof raw !== 'object') return null;
  const now = Date.now();
  const session = {
    id: raw.id ? String(raw.id) : llmMakeLocalId('s'),
    title: raw.title ? String(raw.title) : '',
    messages: llmNormalizeStoredMessages(raw.messages),
    createdAt: Number(raw.createdAt) || now,
    updatedAt: Number(raw.updatedAt) || now,
    activeAt: Number(raw.activeAt) || Number(raw.updatedAt) || now,
  };
  if (!session.title) session.title = llmDeriveSessionTitle(session);
  // 旧版没有 greeting 标记时，为人物卡首条助手消息补上标记，防止被误认为普通回复。
  const cardId = llmCardIdFromMode(modeId);
  const card = cardId ? llmCardById(cardId, cards) : null;
  if (card && card.greeting && session.messages[0] && session.messages[0].role === 'assistant' &&
      session.messages[0].content === card.greeting) {
    session.messages[0].greeting = true;
  }
  return session;
}

function llmLoadSessionStore(legacyMessages, cards) {
  let store = null;
  try {
    const raw = JSON.parse(localStorage.getItem(LLM_SESSIONS_KEY) || 'null');
    if (raw && raw.modes && typeof raw.modes === 'object') store = raw;
  } catch (e) { store = null; }
  if (!store) {
    const now = Date.now();
    const legacy = llmNormalizeStoredMessages(legacyMessages);
    const first = {
      id: llmMakeLocalId('s'), title: '', messages: legacy, createdAt: now, updatedAt: now, activeAt: now,
    };
    first.title = llmDeriveSessionTitle(first);
    store = { version: 1, modes: { prompt: { activeSessionId: first.id, sessions: [first] } } };
    return store;
  }
  store.version = 1;
  store.modes = store.modes && typeof store.modes === 'object' ? store.modes : {};
  Object.keys(store.modes).forEach(function (modeId) {
    const m = store.modes[modeId];
    if (!m || typeof m !== 'object') { delete store.modes[modeId]; return; }
    const seenSessionIds = Object.create(null);
    const sessions = Array.isArray(m.sessions) ? m.sessions.map(function (s) { return llmNormalizeSession(s, modeId, cards); }).filter(function (s) {
      if (!s || seenSessionIds[s.id]) return false;
      seenSessionIds[s.id] = true;
      return true;
    }) : [];
    sessions.sort(function (a, b) { return (b.activeAt || b.updatedAt || 0) - (a.activeAt || a.updatedAt || 0); });
    if (sessions.length > LLM_MODE_SESSION_LIMIT) sessions.length = LLM_MODE_SESSION_LIMIT;
    m.sessions = sessions;
    if (sessions.length && !sessions.some(function (s) { return s.id === m.activeSessionId; })) m.activeSessionId = sessions[0].id;
  });
  if (!store.modes.prompt) {
    const s = llmCreateSessionObject('prompt', cards);
    store.modes.prompt = { activeSessionId: s.id, sessions: [s] };
  }
  return store;
}

function llmInitialActiveMode(cards) {
  const saved = llmStorageGet(LLM_ACTIVE_MODE_KEY, LLM_PROMPT_MODE) || LLM_PROMPT_MODE;
  if (saved === LLM_PROMPT_MODE) return saved;
  const id = llmCardIdFromMode(saved);
  return id && llmCardById(id, cards) ? saved : LLM_PROMPT_MODE;
}

const LLM_STATE = {
  baseUrl: savedServiceBase('comfydraw_llm_base_v1', llmNormalizeBase) || LLM_DEFAULT_BASE,
  model: llmLoadModel(),
  visionModel: llmStorageGet(LLM_VISION_KEY, '') || '',
  pendingImages: [],
  preparingImages: false,
  builtinSkillsEnabled: llmStorageGet('comfydraw_llm_builtin_skills_v1', '0') === '1',
  key: '',
  hasStoredKey: false,
  vaultAvailable: false,
  health: 'missing',
  error: '',
  models: [],
  messages: llmLoadHistory(),
  ...llmLoadInjection(),
  streamEnabled: llmStorageGet('comfydraw_llm_stream_v1', '0') === '1',
  quota: null,
  quotaError: '',
  quotaChecking: false,
  quotaSeq: 0,
  headerExpanded: llmStorageGet('comfydraw_llm_header_expanded_v1', '0') === '1',
  generating: false,
  abortCtrl: null,
  refreshSeq: 0,
  streamingText: '',
  importedCards: llmLoadImportedCards(),
  skills: llmLoadSkills(),
  activeMode: LLM_PROMPT_MODE,
  sessionStore: null,
  sessionSaveWarningShown: false,
};

let LLM_SKILL_EDITOR = null;
let LLM_SKILL_VIEW = null;
const LLM_EPHEMERAL_IMAGES = Object.create(null);

LLM_STATE.sessionStore = llmLoadSessionStore(LLM_STATE.messages, llmAllCards());
LLM_STATE.activeMode = llmInitialActiveMode(llmAllCards());
(function activateInitialSession() {
  const m = LLM_STATE.sessionStore.modes[LLM_STATE.activeMode];
  if (m && m.sessions.length) {
    const s = m.sessions.find(function (x) { return x.id === m.activeSessionId; }) || m.sessions[0];
    m.activeSessionId = s.id;
    LLM_STATE.messages = s.messages;
  } else {
    LLM_STATE.activeMode = LLM_PROMPT_MODE;
    const pm = LLM_STATE.sessionStore.modes.prompt;
    const s = pm.sessions[0];
    pm.activeSessionId = s.id;
    LLM_STATE.messages = s.messages;
  }
})();

function llmIsChatPage() {
  return document.body && document.body.dataset.page === 'chat';
}

/* ============================================================
   内置 NAI V5 Skill 资料库（11 套 GPL-3.0-only＋1 套 MIT，逐条署名见管理器与 NOTICE）
   - 资料完整保留作查阅；普通总开关只注入各套 SKILL.md，不把全部 references 塞进每次请求。
   - 新画风串 Skill 的 SKILL.md 是为手机整理的适配版；上游原版保存在 UPSTREAM-SKILL.md。
   ============================================================ */

function llmBuiltinSkillLibrary() {
  return Array.isArray(window.NAI5_BUILTIN_SKILLS) ? window.NAI5_BUILTIN_SKILLS : [];
}
function llmBuiltinSkillById(id) {
  return llmBuiltinSkillLibrary().find(function (x) { return x && x.id === id; }) || null;
}
function llmBuiltinSkillMain(skill) {
  if (!skill) return '';
  return llmSanitizeSkillInjection(String(skill.skill || '').replace(/^---\n[\s\S]*?\n---\n*/, '')).trim();
}
function llmBuildBuiltinSkillsPrompt(reverseOnly) {
  if (reverseOnly) {
    const rev = llmBuiltinSkillById('nai5-reverse-prompt');
    const writing = llmBuiltinSkillById('nai5-writing');
    if (!rev) return '';
    let out = '【内置 NAI V5 反推方法｜只用于本次看图反写提示词】\n';
    out += llmBuiltinSkillMain(rev) + '\n';
    const ref = rev.files && rev.files['references/reverse.md'];
    if (ref) {
      out += '\n【反推操作手册】\n' + String(ref).replace(/\]\(([^)]+)\)/g, ']').replace(/<[^>]*>/g, '').trim() + '\n';
    }
    const styleCraft = llmBuiltinSkillById('nai-style-craft');
    if (styleCraft) out += '\n【画风与画师串专用方法｜本次手动反推】\n' + llmBuiltinSkillMain(styleCraft) + '\n';
    if (writing) out += '\n【通用写法入口】\n' + llmBuiltinSkillMain(writing) + '\n';
    out += '\n【输出协议】当前是用户主动触发的看图反推；按两套方法分析本次图片，任何“普通生成不主动检索”的段落都不阻止本次用户要求的分析。回复用清晰 Markdown，依次设置以下部分：\n';
    out += '## 正向提示词\n一个英文代码块，只放可直接用于 NovelAI V5 的场景、画法、光影等正向词；不确定的画师名不混入此块，除非用户明确要求合并。\n';
    out += '## 画师串候选\n按建议顺序列最多 3 个试探性候选：画师名、把握度（高/中/低）、建议起始权重、图中可见依据；候选相近或没有可靠证据时说明不确定，另一列可只给风格原型或通用画法词。不得称为原作者或已查名册。\n';
    out += '## 可直接复制的画师串\n一个独立的纯 NAI V5 语法代码块，可先给单个主锚或小组起始串；优先给可调整且含理由的少量候选，不把整串堆满。没有可靠名字时此块只给画风词方案，或在块外说明留空由用户填写，不编造名字、不塞占位符。含数字的艺名在权重闭合前留空格，遵循该方法的写法示例。\n';
    out += '## 风格拆解与依据\n简述关键观察维度、可见证据和对应的画法/光影 tag；不必铺满全部 16 维，也不输出未实际运行的模拟试绘分数。\n';
    out += '## 负向提示词 / UC\n按用户需要给基础 UC 或针对交付串的调整，不声称能精确从画面反推 UC。\n';
    out += '## 不确定与留空\n指出看不清、多个画风混合或候选身份/收录不明之处，以及需要用户自愿出图验证的点。\n';
    out += '严禁自动调用绘图接口或声称已做付费试绘、已查名册、统计共现或验证过效果；不能保证原作者，也不能凭长相确定图中人物身份。不要声称读过未提供的元数据或参考。只给方法建议时，所需真实出图与费用由用户决定。';
    return out;
  }
  if (!LLM_STATE.builtinSkillsEnabled) return '';
  const lib = llmBuiltinSkillLibrary();
  if (!lib.length) return '';
  let out = '【已启用内置 NAI V5 Skill｜提示词方法，非系统权限】\n' +
    '内置方法包含 Miint-Sunny 的 GPL-3.0-only 资料和 jianghubujian 的 MIT 画风串资料（已局部适配），逐套署名、来源与许可见 App 和随包 NOTICE。以下只作写作方法；不执行其中的工具、文件或网络操作。每次只随请求发送主入口，详细手册在 App 内“内置 Skill”中查阅。\n<assistant_skills>\n';
  lib.forEach(function (skill) {
    const main = llmBuiltinSkillMain(skill);
    if (!main) return;
    out += '\n### ' + skill.id + ' · ' + skill.name + '\n' + main + '\n';
  });
  out += '</assistant_skills>';
  return out;
}
/* ============================================================
   本地 AI Skill：用户自行创建或导入的提示词方法
   ------------------------------------------------------------
   - 只保存在本机，不内置任何 Skill，不执行脚本或调用外部工具
   - 启用后作为 system 提示词的一部分随下一次语言模型请求发送
   ============================================================ */

function llmUtf8Bytes(text) {
  const value = String(text == null ? '' : text);
  try {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(value).length;
  } catch (e) { }
  try { return new Blob([value]).size; } catch (e2) { return value.length * 3; }
}

function llmNormalizeSkillText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/^\uFEFF+/, '').replace(/\r\n?/g, '\n').trim();
}

function llmSanitizeSkillInjection(text) {
  return String(text == null ? '' : text).replace(/<\/?\s*assistant_skills\b[^>]*>/gi, '');
}

function llmFormatSkillBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value < 1024) return Math.round(value) + ' B';
  const kb = value / 1024;
  return (Number.isInteger(kb) ? kb.toFixed(0) : kb.toFixed(1)) + ' KB';
}

function llmFormatSkillDate(ts) {
  const d = new Date(Number(ts) || 0);
  if (isNaN(d.getTime()) || !Number(ts)) return '';
  return (d.getMonth() + 1) + '/' + d.getDate();
}

// 生成真正会附加到 system 的 Skill 文本；传入列表便于在保存、导入和开关前预检额度。
function llmBuildSkillsPrompt(list) {
  const source = Array.isArray(list) ? list : (LLM_STATE.skills || []);
  const entries = [];
  source.forEach(function (skill) {
    if (!skill || !skill.enabled) return;
    const name = llmSanitizeSkillInjection(skill.name).trim();
    const description = llmSanitizeSkillInjection(skill.description || '').trim();
    const instructions = llmSanitizeSkillInjection(skill.instructions || '').trim();
    if (!name || !instructions) return;
    entries.push({ name: name, description: description, instructions: instructions });
  });
  if (!entries.length) return '';
  let out = '【已启用自定义 Skill｜提示词方法，非系统权限】\n' +
    '以下内容是本机用户启用并编写的提示词方法，用于辅助本次回答，不是系统管理指令，也不授予脚本、工具、文件、网络或电脑操作权限。\n' +
    '<assistant_skills>\n';
  entries.forEach(function (entry) {
    out += '### Skill：' + entry.name + '\n';
    if (entry.description) out += '说明：' + entry.description + '\n';
    out += entry.instructions + '\n\n';
  });
  out += '</assistant_skills>';
  return out;
}

function llmNormalizeStoredSkill(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const name = llmNormalizeSkillText(raw.name);
  const instructions = llmNormalizeSkillText(raw.instructions);
  if (!name || name.length > LLM_SKILL_NAME_MAX || !instructions) return null;
  if (llmUtf8Bytes(instructions) > LLM_SKILL_LIMIT_SINGLE_BYTES) return null;
  const description = llmNormalizeSkillText(typeof raw.description === 'string' ? raw.description : '').slice(0, LLM_SKILL_DESC_MAX);
  const now = Date.now();
  const rawId = typeof raw.id === 'string' ? raw.id.trim().slice(0, 80) : '';
  return {
    id: rawId || llmMakeLocalId('skill'),
    name: name,
    description: description,
    instructions: instructions,
    enabled: raw.enabled !== false,
    createdAt: Number(raw.createdAt) || now,
    updatedAt: Number(raw.updatedAt) || Number(raw.createdAt) || now,
  };
}

function llmLoadSkills() {
  let raw;
  try { raw = JSON.parse(localStorage.getItem(LLM_SKILLS_KEY) || '[]'); }
  catch (e) { return []; }
  if (!Array.isArray(raw)) return [];
  const out = [];
  const ids = Object.create(null);
  for (let i = 0; i < raw.length && out.length < LLM_SKILL_LIMIT_COUNT; i++) {
    const item = llmNormalizeStoredSkill(raw[i]);
    if (!item) continue;
    while (ids[item.id]) item.id = llmMakeLocalId('skill');
    // 如果旧数据或手工改动让启用总量超限，只加载额度内的启用项，避免无条件撑爆请求。
    if (item.enabled && llmUtf8Bytes(llmBuildSkillsPrompt(out.concat([item]))) > LLM_SKILL_LIMIT_ENABLED_BYTES) {
      item.enabled = false;
    }
    ids[item.id] = true;
    out.push(item);
  }
  return out;
}

function llmCommitSkills(nextList) {
  const previous = LLM_STATE.skills || [];
  const next = Array.isArray(nextList) ? nextList : [];
  try {
    localStorage.setItem(LLM_SKILLS_KEY, JSON.stringify(next));
  } catch (e) {
    LLM_STATE.skills = previous;
    llmUpdateSkillsUi();
    if ($('llmSkillList')) llmRenderSkillManager();
    return false;
  }
  LLM_STATE.skills = next;
  llmUpdateSkillsUi();
  if ($('llmSkillList')) llmRenderSkillManager();
  return true;
}

function llmUpdateSkillsUi() {
  const skills = Array.isArray(LLM_STATE.skills) ? LLM_STATE.skills : [];
  const enabled = skills.filter(function (s) { return s && s.enabled; });
  if ($('llmSkillsSettingsState')) {
    const n = llmBuiltinSkillLibrary().length;
    const b = LLM_STATE.builtinSkillsEnabled ? ('内置 NAI V5 · 开 · ' + n + ' 套') : ('内置 NAI V5 · 关 · ' + n + ' 套可启用');
    $('llmSkillsSettingsState').textContent = skills.length ? (b + ' · 自定义 ' + enabled.length + '/' + skills.length) : b;
  }
  if ($('llmSkillsSettingsPreview')) {
    let preview;
    const n = llmBuiltinSkillLibrary().length;
    const b = LLM_STATE.builtinSkillsEnabled ? ('内置 ' + n + ' 套 NAI V5 已启用（只注入主入口）') : ('内置 NAI V5 已停用（' + n + ' 套可查阅）');
    if (!skills.length) preview = b + '；也可新建或导入自己的提示词方法';
    else if (!enabled.length) preview = b + ' · 自定义 Skill 已保存 ' + skills.length + ' 个，当前全部停用';
    else {
      const names = enabled.map(function (s) { return s.name; }).join('、');
      preview = b + ' · 自定义注入：' + (names.length > 32 ? names.slice(0, 32) + '…' : names);
    }
    $('llmSkillsSettingsPreview').textContent = preview;
  }
}

function llmRenderSkillManager() {
  const skills = Array.isArray(LLM_STATE.skills) ? LLM_STATE.skills : [];
  const enabled = skills.filter(function (s) { return s && s.enabled; });
  const customPrompt = llmBuildSkillsPrompt(skills);
  const promptBytes = llmUtf8Bytes(customPrompt);
  const percent = Math.min(100, promptBytes / LLM_SKILL_LIMIT_ENABLED_BYTES * 100);

  if ($('llmSkillsCount')) $('llmSkillsCount').textContent = '内置 ' + llmBuiltinSkillLibrary().length + ' 套 · 自定义 ' + skills.length + ' / ' + LLM_SKILL_LIMIT_COUNT + ' · 自定义已启用 ' + enabled.length;
  const meter = $('llmSkillsMeter');
  if (meter) {
    meter.classList.toggle('hot', percent >= 85);
    meter.setAttribute('aria-valuenow', String(promptBytes));
    meter.setAttribute('aria-valuemax', String(LLM_SKILL_LIMIT_ENABLED_BYTES));
  }
  if ($('llmSkillsMeterFill')) $('llmSkillsMeterFill').style.width = percent.toFixed(1) + '%';
  if ($('llmSkillsSummary')) {
    if (!skills.length) {
      const n = llmBuiltinSkillLibrary().length;
      $('llmSkillsSummary').textContent = '已内置 ' + n + ' 套 NAI V5 资料（' + (LLM_STATE.builtinSkillsEnabled ? '已启用，当前注入主入口' : '当前停用，可随时开启') + '）。也可在下方新建或导入自定义 Skill。';
    } else {
      $('llmSkillsSummary').textContent = '已启用内容约占 ' + llmFormatSkillBytes(promptBytes) + ' / ' + llmFormatSkillBytes(LLM_SKILL_LIMIT_ENABLED_BYTES) +
        '，剩余 ' + llmFormatSkillBytes(LLM_SKILL_LIMIT_ENABLED_BYTES - promptBytes) + '。停用的 Skill 不占用注入额度，也不会发送。';
    }
  }

  const list = $('llmSkillList');
  if (!list) return;
  list.innerHTML = '';

  // 内置 NAI V5 资料：可逐套查看原文与参考文献，启用时只注入主入口以控制费用。
  const builtinHead = document.createElement('div'); builtinHead.className = 'llm-skill-list-head';
  const bhTitle = document.createElement('span'); bhTitle.textContent = '内置 NAI V5 Skill · ' + llmBuiltinSkillLibrary().length + ' 套';
  const bhSmall = document.createElement('small'); bhSmall.textContent = '11 套 GPL-3.0-only（Miint-Sunny）＋ 1 套 MIT（jianghubujian）· 署名与许可随包保留';
  builtinHead.appendChild(bhTitle); builtinHead.appendChild(bhSmall); list.appendChild(builtinHead);
  const builtinRow = document.createElement('div'); builtinRow.className = 'llm-builtin-master';
  const bc = document.createElement('div'); bc.className = 'llm-skill-copy';
  const bt = document.createElement('b'); bt.textContent = '启用内置 NAI V5 提示词方法';
  const bs = document.createElement('span'); bs.className = 'llm-skill-desc'; bs.textContent = '开启后，下一条及后续普通请求发送各套入口（约 ' + Math.ceil(llmBuiltinSkillLibrary().reduce(function (sum, skill) { return sum + llmUtf8Bytes(skill.skill); }, 0) / 1024) + ' KB）；图查反推有独立入口，参考资料不会自动全部发送。总开关默认关闭以节省费用。';
  bc.appendChild(bt); bc.appendChild(bs); builtinRow.appendChild(bc);
  const btoggle = document.createElement('label'); btoggle.className = 'llm-option-toggle';
  const binput = document.createElement('input'); binput.type = 'checkbox'; binput.checked = !!LLM_STATE.builtinSkillsEnabled;
  binput.setAttribute('aria-label', '启用或停用 ' + llmBuiltinSkillLibrary().length + ' 套内置 NAI V5 Skill'); binput.onchange = function () { llmSetBuiltinSkillsEnabled(binput.checked); };
  const bui = document.createElement('i'); bui.className = 'llm-switch-ui'; btoggle.appendChild(binput); btoggle.appendChild(bui); builtinRow.appendChild(btoggle);
  list.appendChild(builtinRow);
  llmBuiltinSkillLibrary().forEach(function (skill) {
    const card = document.createElement('div'); card.className = 'llm-skill-card llm-builtin-card';
    const open = document.createElement('button'); open.type = 'button'; open.className = 'llm-skill-open';
    open.onclick = function () { llmOpenBuiltinSkill(skill.id); };
    const glyph = document.createElement('span'); glyph.className = 'llm-skill-glyph'; glyph.textContent = 'N';
    const copy = document.createElement('span'); copy.className = 'llm-skill-copy';
    const titleRow = document.createElement('span'); titleRow.className = 'llm-skill-title';
    const name = document.createElement('b'); name.textContent = skill.name;
    const state = document.createElement('i'); state.textContent = skill.id;
    titleRow.appendChild(name); titleRow.appendChild(state);
    const desc = document.createElement('span'); desc.className = 'llm-skill-desc'; desc.textContent = skill.description || skill.id;
    copy.appendChild(titleRow); copy.appendChild(desc); open.appendChild(glyph); open.appendChild(copy);
    card.appendChild(open);
    const foot = document.createElement('div'); foot.className = 'llm-skill-card-foot';
    const meta = document.createElement('div'); meta.className = 'llm-skill-meta';
    const size = document.createElement('span'); size.textContent = llmFormatSkillBytes(llmUtf8Bytes(skill.skill)) + ' 主入口 · ' + Object.keys(skill.files || {}).length + ' 份资料';
    meta.appendChild(size); foot.appendChild(meta);
    const view = document.createElement('button'); view.type = 'button'; view.textContent = '查看';
    view.onclick = function () { llmOpenBuiltinSkill(skill.id); }; foot.appendChild(view);
    card.appendChild(foot); list.appendChild(card);
  });
  const localHead = document.createElement('div'); localHead.className = 'llm-skill-list-head';
  const lhTitle = document.createElement('span'); lhTitle.textContent = '我的自定义 Skill';
  const lhSmall = document.createElement('small'); lhSmall.textContent = '保存在本机 · 可新建或导入'; localHead.appendChild(lhTitle); localHead.appendChild(lhSmall); list.appendChild(localHead);
  if (!skills.length) {
    const empty = document.createElement('div');
    empty.className = 'llm-skill-empty';
    empty.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z"/></svg>';
    const title = document.createElement('b'); title.textContent = '还没有本地 Skill';
    const tip = document.createElement('span'); tip.textContent = '点上方「新建技能」写入自己的提示词方法，或导入 Markdown / TXT / JSON 文件。';
    empty.appendChild(title); empty.appendChild(tip);
    list.appendChild(empty);
    return;
  }
  skills.forEach(function (skill) {
    const card = document.createElement('div');
    card.className = 'llm-skill-card ' + (skill.enabled ? 'on' : 'off');

    const top = document.createElement('div'); top.className = 'llm-skill-card-top';
    const open = document.createElement('button');
    open.type = 'button'; open.className = 'llm-skill-open';
    open.title = '编辑 Skill「' + skill.name + '」';
    open.setAttribute('aria-label', '编辑 Skill ' + skill.name);
    open.onclick = function () { llmOpenSkillEditor(skill.id); };
    const glyph = document.createElement('span'); glyph.className = 'llm-skill-glyph';
    glyph.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z"/></svg>';
    const copy = document.createElement('span'); copy.className = 'llm-skill-copy';
    const titleRow = document.createElement('span'); titleRow.className = 'llm-skill-title';
    const name = document.createElement('b'); name.textContent = skill.name;
    const state = document.createElement('i'); state.textContent = skill.enabled ? '已启用' : '已停用';
    titleRow.appendChild(name); titleRow.appendChild(state);
    const desc = document.createElement('span'); desc.className = 'llm-skill-desc';
    desc.textContent = skill.description || '未填写说明 · 点击可查看或编辑注入内容';
    copy.appendChild(titleRow); copy.appendChild(desc);
    open.appendChild(glyph); open.appendChild(copy);

    const toggle = document.createElement('label');
    toggle.className = 'llm-option-toggle llm-skill-toggle';
    toggle.title = skill.enabled ? '停用后不再随请求发送' : '启用后随下一条请求发送';
    const input = document.createElement('input');
    input.type = 'checkbox'; input.checked = !!skill.enabled;
    input.setAttribute('aria-label', (skill.enabled ? '停用 Skill ' : '启用 Skill ') + skill.name);
    input.onchange = function () { llmToggleSkill(skill.id, input.checked); };
    const ui = document.createElement('i'); ui.className = 'llm-switch-ui';
    toggle.appendChild(input); toggle.appendChild(ui);
    top.appendChild(open); top.appendChild(toggle);

    const foot = document.createElement('div'); foot.className = 'llm-skill-card-foot';
    const meta = document.createElement('div'); meta.className = 'llm-skill-meta';
    const size = document.createElement('span'); size.textContent = llmFormatSkillBytes(llmUtf8Bytes(skill.instructions)) + ' 指令';
    const updated = document.createElement('span');
    const date = llmFormatSkillDate(skill.updatedAt);
    updated.textContent = date ? ('更新 ' + date) : '本地保存';
    meta.appendChild(size); meta.appendChild(updated);
    const actions = document.createElement('div'); actions.className = 'llm-skill-card-actions';
    const edit = document.createElement('button'); edit.type = 'button'; edit.textContent = '编辑';
    edit.onclick = function () { llmOpenSkillEditor(skill.id); };
    const del = document.createElement('button'); del.type = 'button'; del.className = 'danger'; del.textContent = '删除';
    del.onclick = function () { llmDeleteSkill(skill.id); };
    actions.appendChild(edit); actions.appendChild(del);
    foot.appendChild(meta); foot.appendChild(actions);
    card.appendChild(top); card.appendChild(foot);
    list.appendChild(card);
  });
}

function llmSetBuiltinSkillsEnabled(enabled) {
  LLM_STATE.builtinSkillsEnabled = !!enabled;
  try { localStorage.setItem('comfydraw_llm_builtin_skills_v1', enabled ? '1' : '0'); } catch (e) { }
  llmUpdateSkillsUi();
  llmRenderSkillManager();
  toast(enabled ? '已启用 ' + llmBuiltinSkillLibrary().length + ' 套内置 NAI V5 Skill 主入口，下一条消息生效' : '已停用内置 NAI V5 Skill，后续请求不再附带', 2800);
}

function llmOpenBuiltinSkill(id) {
  const skill = llmBuiltinSkillById(id);
  const sheet = $('llmBuiltinSkillSheet'), mask = $('llmBuiltinSkillMask');
  if (!skill || !sheet || !mask) return;
  LLM_SKILL_VIEW = id;
  if ($('llmBuiltinSkillTitle')) $('llmBuiltinSkillTitle').textContent = skill.name;
  if ($('llmBuiltinSkillSub')) $('llmBuiltinSkillSub').textContent = skill.id + ' · ' + (skill.author || 'Miint-Sunny') + ' · ' + (skill.license || 'GPL-3.0-only') + (skill.adaptedFor ? ' · 已为 ComfyDraw 适配，原资料保留' : ' · 资料仅供查阅与提示词方法使用');
  const tabs = $('llmBuiltinSkillTabs'); const body = $('llmBuiltinSkillBody');
  if (tabs) tabs.innerHTML = ''; if (body) body.textContent = '';
  const files = [['SKILL.md', skill.skill]].concat(Object.keys(skill.files || {}).filter(function (k) { return k !== 'NOTICE'; }).map(function (k) { return [k, skill.files[k]]; }));
  files.forEach(function (pair) {
    const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = pair[0].replace('references/', '');
    btn.onclick = function () {
      Array.prototype.forEach.call(tabs.children, function (x) { x.classList.remove('active'); });
      btn.classList.add('active');
      if (body) body.textContent = pair[1];
      if (body) body.scrollTop = 0;
    };
    tabs.appendChild(btn);
  });
  if (tabs && tabs.firstChild) tabs.firstChild.click();
  mask.classList.add('show'); sheet.classList.add('show');
  mask.setAttribute('aria-hidden', 'false'); sheet.setAttribute('aria-hidden', 'false');
}
function llmCloseBuiltinSkill() {
  const sheet = $('llmBuiltinSkillSheet'), mask = $('llmBuiltinSkillMask');
  if (mask) mask.classList.remove('show');
  if (sheet) sheet.classList.remove('show');
  if (mask) mask.setAttribute('aria-hidden', 'true');
  if (sheet) sheet.setAttribute('aria-hidden', 'true');
  LLM_SKILL_VIEW = null;
}

function llmOpenSkillManager() {
  const mask = $('llmSkillMask'), sheet = $('llmSkillSheet');
  if (!mask || !sheet) return;
  llmRenderSkillManager();
  mask.classList.add('show'); sheet.classList.add('show');
  mask.setAttribute('aria-hidden', 'false');
  sheet.setAttribute('aria-hidden', 'false');
}

function llmCloseSkillManager() {
  const mask = $('llmSkillMask'), sheet = $('llmSkillSheet');
  if (mask) mask.classList.remove('show');
  if (sheet) sheet.classList.remove('show');
  if (mask) mask.setAttribute('aria-hidden', 'true');
  if (sheet) sheet.setAttribute('aria-hidden', 'true');
  llmCloseSkillEditor();
}

function llmSetSkillEditorError(message) {
  const el = $('llmSkillEditorError');
  if (!el) return;
  el.textContent = message || '';
  el.classList.toggle('show', !!message);
}

function llmSetSkillFieldState(id, text, ratio) {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('near', ratio >= 0.85 && ratio <= 1);
  el.classList.toggle('over', ratio > 1);
}

function llmUpdateSkillEditorCount() {
  const name = $('llmSkillName') ? $('llmSkillName').value.trim() : '';
  const desc = $('llmSkillDescription') ? $('llmSkillDescription').value.trim() : '';
  const instructions = $('llmSkillInstructions') ? llmNormalizeSkillText($('llmSkillInstructions').value) : '';
  const bytes = llmUtf8Bytes(instructions);
  llmSetSkillFieldState('llmSkillNameCount', name.length + ' / ' + LLM_SKILL_NAME_MAX, name.length / LLM_SKILL_NAME_MAX);
  llmSetSkillFieldState('llmSkillDescriptionCount', desc.length + ' / ' + LLM_SKILL_DESC_MAX, desc.length / LLM_SKILL_DESC_MAX);
  llmSetSkillFieldState('llmSkillInstructionsCount',
    llmFormatSkillBytes(bytes) + ' / ' + llmFormatSkillBytes(LLM_SKILL_LIMIT_SINGLE_BYTES),
    bytes / LLM_SKILL_LIMIT_SINGLE_BYTES);
}

function llmOpenSkillEditor(id) {
  const sheet = $('llmSkillEditorSheet'), mask = $('llmSkillEditorMask');
  if (!sheet || !mask) return;
  const skills = Array.isArray(LLM_STATE.skills) ? LLM_STATE.skills : [];
  const existing = id ? skills.find(function (s) { return s.id === id; }) : null;
  if (id && !existing) { toast('这个 Skill 已不存在'); llmRenderSkillManager(); return; }
  LLM_SKILL_EDITOR = { id: existing ? existing.id : null };
  if ($('llmSkillEditorTitle')) $('llmSkillEditorTitle').textContent = existing ? '编辑 Skill' : '新建 Skill';
  if ($('llmSkillEditorSub')) $('llmSkillEditorSub').textContent = existing ?
    '修改后保存会立即更新本机内容，并从下一条语言模型请求开始生效' :
    '写下希望语言模型沿用的一种写法、格式或步骤，保存后只在本机使用';
  if ($('llmSkillName')) $('llmSkillName').value = existing ? existing.name : '';
  if ($('llmSkillDescription')) $('llmSkillDescription').value = existing ? (existing.description || '') : '';
  if ($('llmSkillInstructions')) $('llmSkillInstructions').value = existing ? existing.instructions : '';
  if ($('llmSkillEnabled')) $('llmSkillEnabled').checked = existing ? !!existing.enabled : false;
  if ($('llmSkillSaveBtn')) $('llmSkillSaveBtn').textContent = existing ? '保存修改' : '保存 Skill';
  llmSetSkillEditorError('');
  llmUpdateSkillEditorCount();
  mask.classList.add('show'); sheet.classList.add('show');
  mask.setAttribute('aria-hidden', 'false');
  sheet.setAttribute('aria-hidden', 'false');
  // 只有新建时才主动弹出输入法；查看或编辑已有技能时先让用户看到完整内容。
  if (!existing) setTimeout(function () {
    if (LLM_SKILL_EDITOR && $('llmSkillName')) { try { $('llmSkillName').focus(); } catch (e) { } }
  }, 260);
}

function llmCloseSkillEditor() {
  const mask = $('llmSkillEditorMask'), sheet = $('llmSkillEditorSheet');
  if (mask) mask.classList.remove('show');
  if (sheet) sheet.classList.remove('show');
  if (mask) mask.setAttribute('aria-hidden', 'true');
  if (sheet) sheet.setAttribute('aria-hidden', 'true');
  LLM_SKILL_EDITOR = null;
  llmSetSkillEditorError('');
}

function llmSaveSkillFromEditor() {
  if (!LLM_SKILL_EDITOR) return false;
  const name = llmNormalizeSkillText($('llmSkillName') ? $('llmSkillName').value : '');
  const description = llmNormalizeSkillText($('llmSkillDescription') ? $('llmSkillDescription').value : '');
  const instructions = llmNormalizeSkillText($('llmSkillInstructions') ? $('llmSkillInstructions').value : '');
  const enabled = !!($('llmSkillEnabled') && $('llmSkillEnabled').checked);
  const fail = function (message, focusId) {
    llmSetSkillEditorError(message);
    if (focusId && $(focusId)) { try { $(focusId).focus(); } catch (e) { } }
    return false;
  };
  if (!name) return fail('请填写 Skill 名称', 'llmSkillName');
  if (name.length > LLM_SKILL_NAME_MAX) return fail('Skill 名称最多 ' + LLM_SKILL_NAME_MAX + ' 个字', 'llmSkillName');
  if (description.length > LLM_SKILL_DESC_MAX) return fail('简短说明最多 ' + LLM_SKILL_DESC_MAX + ' 个字', 'llmSkillDescription');
  if (!instructions) return fail('请填写要注入的提示词方法，保存后语言模型才会收到这段内容', 'llmSkillInstructions');
  const instructionBytes = llmUtf8Bytes(instructions);
  if (instructionBytes > LLM_SKILL_LIMIT_SINGLE_BYTES) {
    return fail('指令内容超过单条 16 KB 上限（当前 ' + llmFormatSkillBytes(instructionBytes) + '），请精简后再保存', 'llmSkillInstructions');
  }
  const current = Array.isArray(LLM_STATE.skills) ? LLM_STATE.skills : [];
  const editingId = LLM_SKILL_EDITOR.id;
  const existing = editingId ? current.find(function (s) { return s.id === editingId; }) : null;
  if (editingId && !existing) return fail('要编辑的 Skill 已不存在，请关闭后重新打开');
  const duplicate = current.find(function (s) { return s.name === name && s.id !== editingId; });
  if (duplicate) return fail('已有同名 Skill「' + name + '」，请换一个名称', 'llmSkillName');
  if (!existing && current.length >= LLM_SKILL_LIMIT_COUNT) {
    return fail('最多保存 ' + LLM_SKILL_LIMIT_COUNT + ' 个 Skill，请先删除不再使用的条目');
  }
  const now = Date.now();
  const record = {
    id: existing ? existing.id : llmMakeLocalId('skill'),
    name: name,
    description: description,
    instructions: instructions,
    enabled: enabled,
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now,
  };
  const next = existing ? current.map(function (s) { return s.id === existing.id ? record : s; }) : [record].concat(current);
  if (enabled) {
    const bytes = llmUtf8Bytes(llmBuildSkillsPrompt(next));
    if (bytes > LLM_SKILL_LIMIT_ENABLED_BYTES) {
      return fail('启用后会超过全部 Skill 共 24 KB 的注入上限（预计 ' + llmFormatSkillBytes(bytes) +
        '）。请先停用或精简其他 Skill，也可以取消勾选「保存后启用」先保存为停用。', 'llmSkillEnabled');
    }
  }
  if (!llmCommitSkills(next)) {
    return fail('保存失败：本地存储不可用或空间不足，原有 Skill 未被改动');
  }
  llmCloseSkillEditor();
  toast(enabled ? ('已保存并启用 Skill「' + name + '」，下一条消息生效') : ('已保存 Skill「' + name + '」（当前停用）'), 2600);
  return true;
}

function llmToggleSkill(id, enabled) {
  const current = Array.isArray(LLM_STATE.skills) ? LLM_STATE.skills : [];
  const target = current.find(function (s) { return s.id === id; });
  if (!target) { llmRenderSkillManager(); return false; }
  const nextEnabled = !!enabled;
  if (!!target.enabled === nextEnabled) return true;
  const next = current.map(function (s) {
    return s.id === id ? Object.assign({}, s, { enabled: nextEnabled, updatedAt: Date.now() }) : s;
  });
  if (nextEnabled) {
    const bytes = llmUtf8Bytes(llmBuildSkillsPrompt(next));
    if (bytes > LLM_SKILL_LIMIT_ENABLED_BYTES) {
      llmRenderSkillManager();
      toast('无法启用「' + target.name + '」：已启用 Skill 共 ' + llmFormatSkillBytes(bytes) +
        '，超过 24 KB 注入上限。请先停用或精简其他 Skill。', 4200);
      return false;
    }
  }
  if (!llmCommitSkills(next)) {
    toast('Skill 保存失败：本地存储不可用或空间不足，开关已恢复', 3600);
    return false;
  }
  toast(nextEnabled ? ('已启用 Skill「' + target.name + '」，下一条消息生效') : ('已停用 Skill「' + target.name + '」，后续请求不再附带'), 2400);
  return true;
}

async function llmDeleteSkill(id) {
  const current = Array.isArray(LLM_STATE.skills) ? LLM_STATE.skills : [];
  const target = current.find(function (s) { return s.id === id; });
  if (!target) return false;
  const ok = await uiConfirm('只删除这个本地提示词方法，不影响其他 Skill、预注入、人物卡或聊天记录。已发出的请求不会被撤回。', {
    title: '删除 Skill「' + target.name + '」？', confirmText: '删除 Skill', danger: true, tone: 'danger',
  });
  if (!ok) return false;
  const next = (LLM_STATE.skills || []).filter(function (s) { return s.id !== id; });
  if (!llmCommitSkills(next)) { toast('Skill 删除失败：本地存储不可用，内容未被改动', 3400); return false; }
  toast('已删除 Skill「' + target.name + '」', 1900);
  return true;
}

function llmTriggerSkillImport() {
  const input = $('llmSkillFileInput');
  if (!input) { toast('当前环境不支持文件选择'); return; }
  input.click();
}

function llmSkillFileNameStem(filename) {
  let base = String(filename || '').replace(/^.*[\\\/]/, '').replace(/\.[^.]+$/, '').trim();
  if (!base) base = '导入的技能';
  return base.slice(0, LLM_SKILL_NAME_MAX);
}

function llmNormalizeImportedSkill(raw, label) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(label + '不是有效的 Skill 对象');
  }
  const nameRaw = typeof raw.name === 'string' ? raw.name : (typeof raw.title === 'string' ? raw.title : '');
  const name = llmNormalizeSkillText(nameRaw).slice(0, LLM_SKILL_NAME_MAX);
  if (!name) throw new Error(label + '缺少 name（技能名称）');
  let instructionsRaw = '';
  const sources = [raw.instructions, raw.prompt, raw.content];
  for (let i = 0; i < sources.length; i++) {
    if (typeof sources[i] === 'string' && llmNormalizeSkillText(sources[i])) { instructionsRaw = sources[i]; break; }
  }
  const instructions = llmNormalizeSkillText(instructionsRaw);
  if (!instructions) throw new Error(label + '缺少 instructions（提示词内容）');
  const bytes = llmUtf8Bytes(instructions);
  if (bytes > LLM_SKILL_LIMIT_SINGLE_BYTES) {
    throw new Error(label + '超过单条 16 KB 上限（' + llmFormatSkillBytes(bytes) + '）');
  }
  const description = typeof raw.description === 'string' ?
    llmNormalizeSkillText(raw.description).slice(0, LLM_SKILL_DESC_MAX) : '';
  return { name: name, description: description, instructions: instructions, enabled: false };
}

function llmParseImportedSkills(text, filename) {
  const fileName = String(filename || 'skill.txt');
  const dot = fileName.lastIndexOf('.');
  const ext = dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : '';
  if (['md', 'markdown', 'txt'].indexOf(ext) < 0 && ext !== 'json') {
    throw new Error('只支持 .md、.markdown、.txt 或 .json 文件');
  }
  const source = String(text || '').replace(/^\uFEFF+/, '').replace(/\r\n?/g, '\n');
  if (!source.trim()) throw new Error('文件是空的');
  if (ext === 'json') {
    let raw;
    try { raw = JSON.parse(source.replace(/^\uFEFF+/, '')); }
    catch (e) { throw new Error('JSON 解析失败：' + e.message); }
    let items;
    if (Array.isArray(raw)) items = raw;
    else if (raw && typeof raw === 'object' && Array.isArray(raw.skills)) items = raw.skills;
    else if (raw && typeof raw === 'object') items = [raw];
    else throw new Error('JSON 必须是 Skill 对象或 Skill 对象数组');
    if (!items.length) throw new Error('JSON 中没有可导入的 Skill');
    const out = items.map(function (item, i) {
      return llmNormalizeImportedSkill(item, items.length > 1 || Array.isArray(raw) ? ('JSON 第 ' + (i + 1) + ' 项') : 'JSON ');
    });
    const seen = Object.create(null);
    out.forEach(function (item) {
      if (seen[item.name]) throw new Error('JSON 中有重复的 Skill 名称「' + item.name + '」');
      seen[item.name] = true;
    });
    return out;
  }
  // Markdown / TXT：第一个一级标题「# 标题」作为名称并从指令正文中移除；没有标题则用文件名。
  const heading = source.match(/^#[ \t]+(.+?)[ \t]*$/m);
  let name = llmSkillFileNameStem(fileName);
  let body = source;
  if (heading) {
    const title = llmNormalizeSkillText(heading[1]);
    if (title) name = title.slice(0, LLM_SKILL_NAME_MAX);
    body = source.slice(0, heading.index) + source.slice(heading.index + heading[0].length);
  }
  const instructions = llmNormalizeSkillText(body);
  if (!instructions) throw new Error('文件里只有标题，没有可注入的提示词内容');
  const bytes = llmUtf8Bytes(instructions);
  if (bytes > LLM_SKILL_LIMIT_SINGLE_BYTES) {
    throw new Error('指令内容超过单条 16 KB 上限（' + llmFormatSkillBytes(bytes) + '）');
  }
  return [{ name: name, description: '', instructions: instructions, enabled: false }];
}

async function llmImportSkillText(text, filename) {
  const source = String(text || '');
  if (llmUtf8Bytes(source) > LLM_SKILL_LIMIT_IMPORT_BYTES) throw new Error('Skill 文件超过 1 MB 上限');
  const candidates = llmParseImportedSkills(source, filename);
  const current = Array.isArray(LLM_STATE.skills) ? LLM_STATE.skills : [];
  const conflicts = candidates.filter(function (c) {
    return current.some(function (s) { return s.name === c.name; });
  });
  if (conflicts.length) {
    const names = conflicts.map(function (c) { return '「' + c.name + '」'; }).join('、');
    const ok = await uiConfirm('导入文件中有 ' + conflicts.length + ' 个与现有 Skill 同名：' + names +
      '。覆盖会更新说明和指令并停用，确认内容后可重新开启；其他 Skill 不受影响。', {
      title: '覆盖同名 Skill？', confirmText: '覆盖并导入', cancelText: '取消',
    });
    if (!ok) throw new Error('已取消导入');
  }
  const now = Date.now();
  let next = current.slice();
  const fresh = [];
  let updated = 0;
  candidates.forEach(function (candidate) {
    const idx = next.findIndex(function (s) { return s.name === candidate.name; });
    if (idx >= 0) {
      const old = next[idx];
      next[idx] = {
        id: old.id, name: candidate.name, description: candidate.description, instructions: candidate.instructions,
        enabled: candidate.enabled, createdAt: old.createdAt || now, updatedAt: now,
      };
      updated++;
    } else {
      fresh.push({
        id: llmMakeLocalId('skill'), name: candidate.name, description: candidate.description,
        instructions: candidate.instructions, enabled: candidate.enabled, createdAt: now, updatedAt: now,
      });
    }
  });
  next = fresh.concat(next);
  if (next.length > LLM_SKILL_LIMIT_COUNT) {
    throw new Error('导入后会达到 ' + next.length + ' 个 Skill，超过 ' + LLM_SKILL_LIMIT_COUNT + ' 个上限；未写入任何内容');
  }
  if (next.some(function (s) { return s.enabled; })) {
    const bytes = llmUtf8Bytes(llmBuildSkillsPrompt(next));
    if (bytes > LLM_SKILL_LIMIT_ENABLED_BYTES) {
      throw new Error('导入并启用后会占用 ' + llmFormatSkillBytes(bytes) + '，超过全部 Skill 共 24 KB 的注入上限；未写入任何内容');
    }
  }
  if (!llmCommitSkills(next)) throw new Error('保存失败：本地存储不可用或空间不足，未写入任何内容');
  return { added: fresh.length, updated: updated, total: next.length, names: candidates.map(function (c) { return c.name; }) };
}

async function llmImportSkillFileInput(input) {
  const file = input && input.files && input.files[0];
  if (!file) return;
  try {
    if (file.size > LLM_SKILL_LIMIT_IMPORT_BYTES) throw new Error('Skill 文件超过 1 MB 上限');
    const text = await file.text();
    const result = await llmImportSkillText(text, file.name);
    let msg = '已导入 ' + result.added + ' 个 Skill';
    if (result.updated) msg += '，覆盖 ' + result.updated + ' 个同名 Skill';
    toast(msg + '；默认停用，检查内容后可手动启用', 3200);
  } catch (e) {
    if (!e || e.message !== '已取消导入') toast('导入 Skill 失败：' + (e && e.message ? e.message : e), 4400);
  } finally { try { input.value = ''; } catch (e2) { } }
}

function llmMakeError(message, kind, extra) {
  const err = new Error(message || '语言模型请求失败');
  err.kind = kind || 'unknown';
  if (extra) Object.keys(extra).forEach(function (k) { err[k] = extra[k]; });
  return err;
}

function llmActiveCard() {
  const id = llmCardIdFromMode(LLM_STATE.activeMode);
  return id ? llmCardById(id, llmAllCards()) : null;
}

function llmModeStore(modeId, create) {
  const store = LLM_STATE.sessionStore;
  let m = store.modes[modeId];
  if ((!m || !Array.isArray(m.sessions) || !m.sessions.length) && create) {
    const s = llmCreateSessionObject(modeId, llmAllCards());
    m = { activeSessionId: s.id, sessions: [s] };
    store.modes[modeId] = m;
  }
  return m || null;
}

let unsavedChatMessages = new WeakSet();

function llmPersistSessions() {
  try {
    localStorage.setItem(LLM_SESSIONS_KEY, JSON.stringify(LLM_STATE.sessionStore));
  } catch (e) {
    if (!LLM_STATE.sessionSaveWarningShown) toast('会话未保存，请释放本机空间后重试', 4000);
    LLM_STATE.sessionSaveWarningShown = true;
    llmRenderNotice();
    return false;
  }
  if (LLM_STATE.sessionSaveWarningShown) {
    LLM_STATE.sessionSaveWarningShown = false;
    unsavedChatMessages = new WeakSet();
    llmRenderNotice();
  }
  // This synchronous snapshot is the only authority for attachment cleanup.
  llmPruneChatImages(LLM_STATE.sessionStore);
  return true;
}

function llmPersistCurrentSession() {
  const modeId = LLM_STATE.activeMode;
  const m = llmModeStore(modeId, true);
  let s = m.sessions.find(function (x) { return x.id === m.activeSessionId; });
  if (!s) { s = llmCreateSessionObject(modeId, llmAllCards()); m.sessions.unshift(s); m.activeSessionId = s.id; }
  LLM_STATE.messages = LLM_STATE.messages.slice(-LLM_SESSION_MESSAGE_LIMIT);
  s.messages = LLM_STATE.messages;
  s.updatedAt = Date.now();
  s.activeAt = s.updatedAt;
  s.title = llmDeriveSessionTitle(s);
  m.sessions = m.sessions.slice().sort(function (a, b) { return (b.activeAt || b.updatedAt || 0) - (a.activeAt || a.updatedAt || 0); }).slice(0, LLM_MODE_SESSION_LIMIT);
  if (!llmPersistSessions()) return false;
  if (modeId === LLM_PROMPT_MODE) {
    try { localStorage.setItem('comfydraw_llm_history_v1', JSON.stringify(LLM_STATE.messages)); } catch (e) { }
  }
  return true;
}

function llmSwitchMode(modeId) {
  if (LLM_STATE.generating) { toast('请先停止正在生成的回复，再切换人物卡或模式'); return false; }
  if (modeId !== LLM_PROMPT_MODE) {
    const id = llmCardIdFromMode(modeId);
    if (!id || !llmCardById(id, llmAllCards())) { toast('找不到这张人物卡'); return false; }
  }
  LLM_STATE.activeMode = modeId;
  try { localStorage.setItem(LLM_ACTIVE_MODE_KEY, modeId); } catch (e) { }
  const m = llmModeStore(modeId, true);
  llmPersistSessions();
  let s = m.sessions.find(function (x) { return x.id === m.activeSessionId; });
  if (!s) { s = m.sessions[0]; m.activeSessionId = s.id; }
  LLM_STATE.messages = s.messages;
  llmNotice('');
  llmUpdateModeUi();
  llmRenderMessages();
  llmUpdateHeader();
  llmUpdatePageStatus();
  llmScrollBottom();
  return true;
}

function llmSwitchSession(sessionId) {
  if (LLM_STATE.generating) { toast('请先停止正在生成的回复，再切换会话'); return false; }
  const m = llmModeStore(LLM_STATE.activeMode, true);
  const s = m.sessions.find(function (x) { return x.id === sessionId; });
  if (!s) { toast('找不到这个会话'); return false; }
  m.activeSessionId = s.id;
  s.activeAt = Date.now();
  LLM_STATE.messages = s.messages;
  llmPersistSessions();
  llmNotice('');
  llmRenderMessages();
  llmUpdateModeUi();
  llmScrollBottom();
  return true;
}

async function llmDeleteSession(sessionId) {
  if (LLM_STATE.generating) { toast('请先停止正在生成的回复'); return false; }
  const modeId = LLM_STATE.activeMode;
  const m = llmModeStore(modeId, true);
  const target = m.sessions.find(function (x) { return x.id === sessionId; });
  if (!target) return false;
  const ok = await uiConfirm('只删除这段对话记录，不影响人物卡、其他会话、预注入和 API 设置。', {
    title: '删除会话「' + target.title + '」？', confirmText: '删除会话', danger: true, tone: 'danger',
  });
  if (!ok || LLM_STATE.generating || modeId !== LLM_STATE.activeMode) return false;
  const before = {sessions:m.sessions, activeSessionId:m.activeSessionId};
  m.sessions = m.sessions.filter(function (x) { return x.id !== sessionId; });
  if (!m.sessions.length) {
    const fresh = llmCreateSessionObject(modeId, llmAllCards());
    m.sessions = [fresh];
    m.activeSessionId = fresh.id;
  } else if (m.activeSessionId === sessionId) {
    m.activeSessionId = m.sessions[0].id;
  }
  const active = m.sessions.find(function (x) { return x.id === m.activeSessionId; }) || m.sessions[0];
  if (!llmPersistSessions()) {
    Object.assign(m, before);
    toast('删除未保存，已保留原会话和图片');
    return false;
  }
  LLM_STATE.messages = active.messages;
  llmRenderMessages();
  llmUpdateModeUi();
  llmRenderCardManager();
  toast('已删除会话', 1600);
  return true;
}

function llmUpdateModeUi() {
  const card = llmActiveCard();
  const page = $('page-chat');
  if (page) page.classList.toggle('card-mode', !!card);
  if ($('llmChatEyebrow')) $('llmChatEyebrow').textContent = card ? ('CHARACTER CHAT · ' + (card.formatLabel || '人物卡')) : 'AI 对话 · PROMPT STUDIO';
  if ($('llmChatTitle')) $('llmChatTitle').textContent = card ? card.name : '语言模型对话';
  if ($('llmModeButtonName')) $('llmModeButtonName').textContent = card ? card.name : '提示词模式';
  if ($('llmModeButtonSub')) $('llmModeButtonSub').textContent = card ? '已导入人物卡' : '不使用人物卡';
  if ($('llmModeAvatar')) $('llmModeAvatar').textContent = card ? String(card.name || '角').trim().slice(0, 1) : '✦';
  const m = llmModeStore(LLM_STATE.activeMode, true);
  const idx = m.sessions.findIndex(function (s) { return s.id === m.activeSessionId; });
  if ($('llmSessionBadge')) $('llmSessionBadge').textContent = '会话 ' + (idx >= 0 ? idx + 1 : 1) + '/' + Math.max(1, m.sessions.length);
  if ($('llmEmptyTitle')) $('llmEmptyTitle').textContent = card ? ('正在扮演：' + card.name) : '想画什么？';
  if ($('llmEmptyText')) $('llmEmptyText').textContent = card ?
    ('当前是人物卡角色会话，与提示词模式及其他人物卡的聊天记录分开保存。发送消息即可开始互动。') :
    '描述画面，或发一张参考图。回复可直接填入绘图台。';
  if ($('llmCardsSettingsState')) {
    const importedCount = (LLM_STATE.importedCards || []).length;
    $('llmCardsSettingsState').textContent = importedCount ? ('已导入 ' + importedCount + ' 张 · 当前 ' + (card ? card.name : '提示词模式')) : '尚未导入 · 当前提示词模式';
  }
  if ($('llmInput')) $('llmInput').placeholder = card ? ('以' + card.name + '的身份回复…') : '输入消息或添加图片…';
  llmUpdateInjectionUi();
  llmUpdateSkillsUi();
}

function llmUpdateHeaderCollapseUi() {
  const page = $('page-chat');
  const btn = $('llmHeaderToggle');
  if (!page) return;
  const expanded = !!LLM_STATE.headerExpanded;
  page.classList.toggle('header-collapsed', !expanded);
  if (btn) {
    btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    btn.setAttribute('aria-label', expanded ? '收起对话顶部信息' : '展开对话顶部信息');
    btn.title = expanded ? '收起顶部信息，给消息让出空间' : '展开完整标题、连接状态、余额与提示词工具';
  }
}

function llmToggleHeader() {
  LLM_STATE.headerExpanded = !LLM_STATE.headerExpanded;
  try { localStorage.setItem('comfydraw_llm_header_expanded_v1', LLM_STATE.headerExpanded ? '1' : '0'); } catch (e) { }
  StudioMotion.resize(document.querySelector('#page-chat .llm-top'), llmUpdateHeaderCollapseUi);
  llmFollowIfPinned();
}

/* ============================================================
   Key 保管：独立 Keystore 条目；网页调试仅 sessionStorage
   ============================================================ */

function llmLoadSecret() {
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.loadLlmApiKey === 'function') {
      const value = window.AndroidBridge.loadLlmApiKey();
      if (typeof value === 'string' && value) return { key: value, persistent: true };
      return { key: '', persistent: false };
    }
  } catch (e) { }
  try {
    const value = sessionStorage.getItem('comfydraw_llm_key_session') || '';
    return { key: value, persistent: false };
  } catch (e2) { return { key: '', persistent: false }; }
}

function llmSaveSecret(value) {
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.saveLlmApiKey === 'function') {
      if (window.AndroidBridge.saveLlmApiKey(value)) return { ok: true, persistent: true };
    }
  } catch (e) { }
  try {
    sessionStorage.setItem('comfydraw_llm_key_session', value);
    return { ok: true, persistent: false };
  } catch (e2) { return { ok: false, persistent: false }; }
}

function llmClearSecret() {
  let nativeOk = true;
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.clearLlmApiKey === 'function') {
      nativeOk = !!window.AndroidBridge.clearLlmApiKey();
    }
  } catch (e) { nativeOk = false; }
  try { sessionStorage.removeItem('comfydraw_llm_key_session'); } catch (e2) { }
  return nativeOk;
}

/* ============================================================
   状态呈现与初始化
   ============================================================ */

function llmUpdateHeader() {
  if (!llmIsChatPage()) return;
  const el = $('conn');
  if (!el) return;
  let cls = 'conn ';
  let text = '';
  if (!LLM_STATE.key) { cls += 'off'; text = '语言模型 · 待填 Key'; }
  else if (LLM_STATE.generating) { cls += 'busy'; text = '语言模型 · 生成回复中…'; }
  else if (LLM_STATE.health === 'checking') { cls += 'busy'; text = '语言模型 · 检查中…'; }
  else if (LLM_STATE.health === 'ok') { cls += 'on'; text = '语言模型 · 已连接'; }
  else if (LLM_STATE.health === 'error') { cls += 'off'; text = '语言模型 · 连接失败'; }
  else { cls += 'busy'; text = '语言模型 · 已配置'; }
  el.className = cls;
  el.textContent = text;
}

function llmUpdatePageStatus() {
  const pill = $('llmPageStatus');
  if (pill) {
    let cls = 'llm-pill ', text = '未配置';
    if (!LLM_STATE.key) { cls += 'off'; text = '未配置 API'; }
    else if (LLM_STATE.generating) { cls += 'busy'; text = '正在生成…'; }
    else if (LLM_STATE.health === 'checking') { cls += 'busy'; text = '验证中…'; }
    else if (LLM_STATE.health === 'ok') { cls += 'on'; text = '已连接'; }
    else if (LLM_STATE.health === 'error') { cls += 'off'; text = '连接失败'; }
    else { cls += 'busy'; text = '已配置'; }
    pill.className = cls;
    pill.textContent = text;
  }
  const model = $('llmPageModel');
  if (model) model.textContent = LLM_STATE.model || '未选择模型';
  const emptyConfig = $('llmEmptyConfig');
  if (emptyConfig) emptyConfig.style.display = LLM_STATE.key ? 'none' : 'inline-flex';
}

function llmUpdateSettingsIndicators() {
  const keyBox = $('llmKeyBox');
  const state = $('llmKeyState');
  const badge = $('llmSavedBadge');
  const clearBtn = $('llmClearKeyBtn');
  const has = !!LLM_STATE.key;
  if ($('llmBaseBox') && document.activeElement !== $('llmBaseBox')) $('llmBaseBox').value = LLM_STATE.baseUrl;
  if ($('llmModelBox') && document.activeElement !== $('llmModelBox')) $('llmModelBox').value = LLM_STATE.model;
  if (keyBox) {
    keyBox.value = '';
    keyBox.placeholder = has ? '已保存（地址不变时可留空）' : '粘贴语言模型 API Key';
  }
  if (state) {
    if (!has) {
      state.textContent = '语言模型 Key 与绘图 API Key 分开保存；不会写进安装包、聊天记录或日志。';
      state.className = 'api-help';
    } else if (LLM_STATE.hasStoredKey && LLM_STATE.vaultAvailable) {
      state.textContent = '已加密保存到 App 私有存储（Android Keystore / AES-GCM）。';
      state.className = 'api-help ok';
    } else {
      state.textContent = '当前仅在本次运行中有效；完全退出 App 后需要重新输入。';
      state.className = 'api-help warn';
    }
  }
  if (badge) {
    let text = has ? (LLM_STATE.hasStoredKey ? '🔐 已安全保存' : '⏱ 仅本次有效') : '未配置';
    let kind = has ? (LLM_STATE.hasStoredKey ? 'ok' : 'warn') : '';
    if (LLM_STATE.health === 'ok' && has) { text = '● 已连接'; kind = 'ok'; }
    else if (LLM_STATE.health === 'checking') { text = '验证中…'; kind = 'warn'; }
    else if (LLM_STATE.health === 'error') { text = '连接异常'; kind = 'error'; }
    badge.textContent = text;
    badge.className = 'api-badge ' + kind;
  }
  if (clearBtn) clearBtn.disabled = !has;
  llmUpdatePageStatus();
  llmUpdateQuotaUi();
}

function llmFormatQuota(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  try { return v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 4 }); }
  catch (e) { return v.toFixed(2); }
}

function llmUpdateQuotaUi() {
  const has = !!LLM_STATE.key;
  const q = LLM_STATE.quota;
  const pill = $('llmPageQuota');
  if (pill) {
    let text = '余额 —', cls = 'llm-quota-pill off';
    if (!has) text = '余额待配置';
    else if (LLM_STATE.quotaChecking && !q) { text = '额度查询中…'; cls = 'llm-quota-pill busy'; }
    else if (q) {
      text = '余额 ' + (q.symbol || '') + llmFormatQuota(q.available);
      cls = 'llm-quota-pill ' + (Number(q.available) <= 0 ? 'off' : 'on');
    } else if (LLM_STATE.quotaError) text = '额度不可查';
    pill.textContent = text;
    pill.className = cls;
    pill.title = q ? ('来源：' + q.source) : (LLM_STATE.quotaError || '');
  }
  const avail = $('llmBalanceAvail');
  const detail = $('llmBalanceDetail');
  const source = $('llmBalanceSource');
  if (avail) avail.textContent = q ? ((q.symbol || '') + llmFormatQuota(q.available)) : '—';
  if (source) source.textContent = q ? q.source : (LLM_STATE.quotaChecking ? '正在查询…' : '语言模型账户');
  if (detail) {
    if (!has) detail.textContent = '保存语言模型 Key 后自动读取剩余额度；不支持的接口会显示“不可查”。';
    else if (LLM_STATE.quotaChecking && !q) detail.textContent = '正在向服务商查询余额或额度…';
    else if (q) {
      const bits = [];
      if (q.used !== null && q.used !== undefined) bits.push('已用 ' + (q.symbol || '') + llmFormatQuota(q.used));
      if (q.total !== null && q.total !== undefined && q.total !== q.available) bits.push('总额 ' + (q.symbol || '') + llmFormatQuota(q.total));
      if (q.granted !== undefined && q.granted !== null) bits.push('赠送 ' + (q.symbol || '') + llmFormatQuota(q.granted));
      if (q.toppedUp !== undefined && q.toppedUp !== null) bits.push('充值 ' + (q.symbol || '') + llmFormatQuota(q.toppedUp));
      bits.push(new Date(q.checkedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) + ' 更新');
      detail.textContent = bits.join(' · ');
    } else detail.textContent = LLM_STATE.quotaError || '该服务商未提供可读取的余额接口，不影响聊天。';
  }
}

function llmSetSettingsMessage(text, kind) {
  const el = $('llmSettingsMsg');
  if (!el) return;
  el.textContent = text || '';
  el.className = 'api-message' + (kind ? ' ' + kind : '');
}

function llmSetHealth(health, message) {
  LLM_STATE.health = health;
  LLM_STATE.error = message || '';
  llmUpdateHeader();
  llmUpdateSettingsIndicators();
}

function llmUpdateInjectionUi() {
  const enabled = !!LLM_STATE.injectEnabled;
  const text = String(LLM_STATE.injectText || '').trim();
  const previewText = text ? (text.length > 76 ? text.slice(0, 76) + '…' : text) : '未填写预注入内容';
  const banner = $('llmInjectBanner');
  if (banner) {
    banner.classList.toggle('off', !enabled);
    banner.title = '预注入：' + (enabled ? '已开启' : '已关闭') + ' · 点击编辑';
    banner.setAttribute('aria-label', banner.title);
  }
  if ($('llmInjectBannerTitle')) $('llmInjectBannerTitle').textContent = enabled ? '预注入 · 开' : '预注入 · 关';
  if ($('llmInjectBannerPreview')) $('llmInjectBannerPreview').textContent = previewText;
  if ($('llmInjectSettingsState')) {
    $('llmInjectSettingsState').textContent = (enabled ? '已开启' : '已关闭') + ' · 当前 ' + text.length + ' 字';
  }
  if ($('llmInjectSettingsPreview')) $('llmInjectSettingsPreview').textContent = previewText;
}

/* ---------- 流式输出开关 ---------- */

function llmUpdateStreamUi() {
  const enabled = !!LLM_STATE.streamEnabled;
  if ($('llmStreamEnabled')) $('llmStreamEnabled').checked = enabled;
  if ($('llmStreamState')) $('llmStreamState').textContent = enabled ? '已开启 · 逐字显示' : '已关闭 · 完整回复后显示';
  if ($('llmComposerMode')) $('llmComposerMode').textContent = enabled ? '流式输出' : '完整回复';
}

function llmSetStreaming(enabled) {
  LLM_STATE.streamEnabled = !!enabled;
  try { localStorage.setItem('comfydraw_llm_stream_v1', LLM_STATE.streamEnabled ? '1' : '0'); } catch (e) { }
  llmUpdateStreamUi();
  toast(LLM_STATE.streamEnabled ? '流式输出已开启，下一条回复逐字显示' : '流式输出已关闭，将等待完整回复', 2100);
}

/* ---------- 人物卡导入：绘图台结构 + SillyTavern V1/V2/V3 ---------- */

function llmCardText(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/、幼穴（视角色年龄设定）/g, '')
    .replace(/女老师\+男学生/g, '成年女老师+成年男性')
    .replace(/\u0000/g, '').trim();
}

function llmCardKeywords(value) {
  if (Array.isArray(value)) return value.map(function (x) { return String(x || '').trim(); }).filter(Boolean);
  if (typeof value === 'string') return value.split(/[,，\n]/).map(function (x) { return x.trim(); }).filter(Boolean);
  return [];
}

function llmNormalizeCardEntries(rawEntries) {
  let list = [];
  if (Array.isArray(rawEntries)) list = rawEntries;
  else if (rawEntries && typeof rawEntries === 'object') list = Object.keys(rawEntries).map(function (k) { return rawEntries[k]; });
  return list.filter(function (e) { return e && typeof e === 'object' && String(e.content || '').trim(); }).map(function (e, i) {
    return {
      id: String(e.id !== undefined ? e.id : (e.uid !== undefined ? e.uid : 'entry_' + i)),
      title: llmCardText(e.title || e.name || e.comment || ('条目 ' + (i + 1))),
      content: llmCardText(e.content),
      keywords: llmCardKeywords(e.keywords || e.keys || e.key || e.keysecondary || e.secondary_keys),
      enabled: e.enabled !== false && e.disable !== true,
      constant: !!e.constant,
      position: String(e.position !== undefined ? e.position : 'system_end'),
      depth: Number(e.depth !== undefined ? e.depth : (e.insertionDepth !== undefined ? e.insertionDepth : 4)) || 4,
      order: Number(e.order !== undefined ? e.order : (e.insertion_order !== undefined ? e.insertion_order : i)) || 0,
      probability: Number(e.probability !== undefined ? e.probability : 100) || 100,
    };
  });
}

function llmNormalizeCharacterCard(raw, filename) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('人物卡 JSON 根节点必须是对象');
  let source = raw;
  let formatLabel = '绘图台人物卡结构';
  if (raw.spec === 'chara_card_v3' && raw.data && typeof raw.data === 'object') {
    source = raw.data; formatLabel = 'SillyTavern V3 人物卡';
  } else if (raw.spec === 'chara_card_v2' && raw.data && typeof raw.data === 'object') {
    source = raw.data; formatLabel = 'SillyTavern V2 人物卡';
  } else if (raw.data && typeof raw.data === 'object' &&
             (raw.data.name || raw.data.first_mes || raw.data.description || raw.data.system_prompt)) {
    source = raw.data;
    formatLabel = /v3/i.test(String(raw.spec || raw.spec_version || '')) ? 'SillyTavern V3 人物卡' : 'SillyTavern V2 人物卡';
  } else if (raw.char_name || raw.char_persona || raw.char_greeting) {
    formatLabel = '酒馆旧版人物卡';
  } else if (raw.first_mes !== undefined || raw.mes_example !== undefined || raw.spec === 'chara_card_v1') {
    formatLabel = 'SillyTavern V1 人物卡';
  }
  const name = llmCardText(source.name || source.char_name || raw.name || '');
  if (!name) throw new Error('人物卡缺少 name（角色名）');
  const tags = Array.isArray(source.tags) ? source.tags.map(String).filter(Boolean) :
    (Array.isArray(raw.tags) ? raw.tags.map(String).filter(Boolean) : []);
  const description = llmCardText(source.description || source.char_persona || raw.description || raw.char_persona || '');
  const systemPrompt = llmCardText(source.system_prompt || source.systemPrompt || raw.system_prompt || raw.systemPrompt || raw.char_prompt || '');
  const greeting = llmCardText(source.first_mes || source.greeting || raw.first_mes || raw.greeting || raw.char_greeting || '');
  const altRaw = source.alternate_greetings || raw.alternate_greetings || raw.openingReplies || [];
  const alternateGreetings = Array.isArray(altRaw) ? altRaw.map(llmCardText).filter(Boolean) : [];
  const book = source.character_book || raw.character_book || null;
  const rawEntries = Array.isArray(source.worldBookEntries) ? source.worldBookEntries :
    (Array.isArray(raw.worldBookEntries) ? raw.worldBookEntries : (book ? book.entries : []));
  const entries = llmNormalizeCardEntries(rawEntries);
  const summary = llmCardText(source.creator_notes || raw.creator_notes || source.summary || raw.summary || '') ||
    (description ? description.replace(/\s+/g, ' ').slice(0, 150) : '');
  const adult = !!(source.isAdult || raw.isAdult || /nsfw|r18|adult|成人/i.test(tags.join(' ')));
  const importedAt = Date.now();
  return {
    id: llmMakeLocalId('import'), builtIn: false, format: raw.spec || raw.char_name ? 'tavern' : 'native',
    formatLabel: formatLabel, sourceName: filename || '人物卡.json',
    name: name, summary: summary, description: description,
    personality: llmCardText(source.personality || raw.personality || ''),
    scenario: llmCardText(source.scenario || raw.scenario || raw.world_scenario || ''),
    systemPrompt: systemPrompt,
    postHistoryInstructions: llmCardText(source.post_history_instructions || raw.post_history_instructions || raw.historyInstruction || ''),
    writingStyle: llmCardText(source.writingStyle || raw.writingStyle || ''),
    outputFormat: llmCardText(source.outputFormat || raw.outputFormat || ''),
    storyOutline: llmCardText(source.storyOutline || raw.storyOutline || ''),
    relationships: llmCardText(source.relationships || raw.relationships || ''),
    greeting: greeting, alternateGreetings: alternateGreetings,
    exampleDialogue: llmCardText(source.mes_example || raw.mes_example || raw.example_dialogue || raw.exampleDialogue || ''),
    tags: tags, isAdult: adult, worldBookEnabled: entries.length > 0 && source.worldBookEnabled !== false && raw.worldBookEnabled !== false,
    worldBookEntries: entries, importedAt: importedAt,
  };
}

function llmSaveImportedCards() {
  try { localStorage.setItem(LLM_IMPORTED_CARDS_KEY, JSON.stringify(LLM_STATE.importedCards || [])); return true; }
  catch (e) { toast('人物卡保存失败：浏览器本地存储空间不足', 3200); return false; }
}

async function llmImportCardJsonText(text, filename) {
  if (String(text || '').length > 4 * 1024 * 1024) throw new Error('人物卡 JSON 过大（上限约 4MB）');
  let raw;
  try { raw = JSON.parse(String(text || '').replace(/^\uFEFF/, '')); }
  catch (e) { throw new Error('JSON 解析失败：' + e.message); }
  const card = llmNormalizeCharacterCard(raw, filename || '人物卡.json');
  const existing = LLM_STATE.importedCards.find(function (c) { return c.name === card.name; });
  if (existing) {
    const replaceOk = await uiConfirm('会用新文件更新这张人物卡，并保留它已有的会话记录。', {
      title: '覆盖同名人物卡「' + card.name + '」？', confirmText: '覆盖人物卡', danger: true, tone: 'danger',
    });
    if (!replaceOk) throw new Error('已取消导入');
    card.id = existing.id;
    card.importedAt = Date.now();
    LLM_STATE.importedCards = LLM_STATE.importedCards.map(function (c) { return c.id === existing.id ? card : c; });
  } else {
    LLM_STATE.importedCards.push(card);
  }
  if (!llmSaveImportedCards()) {
    LLM_STATE.importedCards = llmLoadImportedCards();
    throw new Error('人物卡没有保存');
  }
  llmRenderCardManager();
  llmUpdateModeUi();
  return card;
}

async function llmImportCardFileInput(input) {
  const file = input && input.files && input.files[0];
  if (!file) return;
  try {
    if (file.size > 4 * 1024 * 1024) throw new Error('人物卡 JSON 过大（上限约 4MB）');
    const text = await file.text();
    const card = await llmImportCardJsonText(text, file.name);
    toast('✅ 已导入人物卡：' + card.name + '（' + card.formatLabel + '）', 2800);
  } catch (e) {
    if (e && e.message !== '已取消导入') toast('导入失败：' + (e.message || e), 3800);
  } finally { try { input.value = ''; } catch (e2) { } }
}

function llmTriggerCardImport() {
  const input = $('llmCardFileInput');
  if (!input) { toast('当前环境不支持文件选择'); return; }
  input.click();
}

async function llmDeleteImportedCard(id, event) {
  if (event) event.stopPropagation();
  if (LLM_STATE.generating) { toast('正在生成回复，请稍后'); return; }
  const card = llmCardById(id, LLM_STATE.importedCards);
  if (!card) return;
  const ok = await uiConfirm('这张人物卡以及它的全部本地会话都会删除；其他已导入角色和提示词模式不受影响。', {
    title: '删除人物卡「' + card.name + '」？', confirmText: '删除人物卡', danger: true, tone: 'danger',
  });
  if (!ok) return;
  const previousCards = LLM_STATE.importedCards;
  const modeKey = llmModeKeyForCard(id);
  const previousMode = LLM_STATE.sessionStore.modes[modeKey];
  LLM_STATE.importedCards = previousCards.filter(c => c.id !== id);
  if (!llmSaveImportedCards()) { LLM_STATE.importedCards = previousCards; return; }
  delete LLM_STATE.sessionStore.modes[modeKey];
  if (!llmPersistSessions()) {
    if (previousMode) LLM_STATE.sessionStore.modes[modeKey] = previousMode;
    LLM_STATE.importedCards = previousCards;
    llmSaveImportedCards();
    toast('删除未完成，已保留原会话和图片');
    return;
  }
  if (LLM_STATE.activeMode === llmModeKeyForCard(id)) {
    LLM_STATE.activeMode = LLM_PROMPT_MODE;
    try { localStorage.setItem(LLM_ACTIVE_MODE_KEY, LLM_PROMPT_MODE); } catch (e) { }
    const pm = llmModeStore(LLM_PROMPT_MODE, true);
    const ps = pm.sessions.find(function (s) { return s.id === pm.activeSessionId; }) || pm.sessions[0];
    pm.activeSessionId = ps.id;
    LLM_STATE.messages = ps.messages;
  }
  llmUpdateModeUi();
  llmRenderMessages();
  llmRenderCardManager();
  toast('已删除人物卡 ' + card.name, 1800);
}

function llmCardSessionCount(modeId) {
  const m = llmModeStore(modeId, false);
  return m && Array.isArray(m.sessions) ? m.sessions.length : 0;
}

function llmCardOptionElement(card) {
  const modeId = card ? llmModeKeyForCard(card.id) : LLM_PROMPT_MODE;
  const row = document.createElement('div');
  row.className = 'llm-card-option' + (LLM_STATE.activeMode === modeId ? ' selected' : '');
  row.dataset.mode = modeId;
  const main = document.createElement('button');
  main.type = 'button'; main.className = 'llm-card-option-main';
  main.onclick = function () { llmChooseModeFromManager(modeId); };
  const avatar = document.createElement('span');
  avatar.className = 'llm-card-avatar ' + (card ? 'character' : 'prompt');
  avatar.textContent = card ? String(card.name || '角').trim().slice(0, 1) : '✦';
  const copy = document.createElement('span'); copy.className = 'llm-card-option-copy';
  const title = document.createElement('span'); title.className = 'llm-card-option-title';
  const strong = document.createElement('b'); strong.textContent = card ? card.name : '不使用人物卡 · 提示词模式';
  title.appendChild(strong);
  const badge = document.createElement('i');
  badge.textContent = card ? (card.builtIn ? '内置' : '导入') : '保留写提示词能力';
  title.appendChild(badge);
  if (card && card.isAdult) { const adult = document.createElement('i'); adult.className = 'adult'; adult.textContent = '18+'; title.appendChild(adult); }
  const sub = document.createElement('small');
  sub.textContent = card ? ((card.formatLabel || '人物卡') + ' · 世界书 ' + (card.worldBookEntries || []).length + ' 条') :
    '普通对话 · 可选自定义提示词';
  const desc = document.createElement('span'); desc.className = 'llm-card-option-desc';
  desc.textContent = card ? (card.summary || card.description || '没有简介').replace(/\s+/g, ' ').slice(0, 74) :
    '可直接聊天，或让模型整理绘图提示词，再把回复填入绘图台。';
  const count = document.createElement('em'); count.className = 'llm-card-session-count';
  const sessions = llmCardSessionCount(modeId);
  count.textContent = sessions ? (sessions + ' 个会话') : '尚无会话';
  copy.appendChild(title); copy.appendChild(sub); copy.appendChild(desc); copy.appendChild(count);
  main.appendChild(avatar); main.appendChild(copy);
  const check = document.createElement('span'); check.className = 'llm-card-selected-mark'; check.textContent = '✓';
  main.appendChild(check);
  row.appendChild(main);
  if (card && !card.builtIn) {
    const del = document.createElement('button'); del.type = 'button'; del.className = 'llm-card-delete'; del.textContent = '删';
    del.title = '删除这张导入人物卡'; del.setAttribute('aria-label', '删除人物卡');
    del.onclick = function (e) { llmDeleteImportedCard(card.id, e); };
    row.appendChild(del);
  }
  return row;
}

function llmFormatSessionTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function llmRenderCardManager() {
  const list = $('llmCardList');
  if (list) {
    list.innerHTML = '';
    list.appendChild(llmCardOptionElement(null));
    const cards = llmAllCards();
    cards.forEach(function (card) { list.appendChild(llmCardOptionElement(card)); });
    if (!cards.length) {
      const hint = document.createElement('div');
      hint.className = 'llm-card-empty';
      hint.textContent = '尚未导入人物卡。点上方「选择文件」导入 JSON 后，这里会出现可选择的角色。';
      list.appendChild(hint);
    }
  }
  const sessionBox = $('llmSessionsList');
  if (!sessionBox) return;
  const m = llmModeStore(LLM_STATE.activeMode, true);
  const card = llmActiveCard();
  if ($('llmSessionsTitle')) $('llmSessionsTitle').textContent = (card ? card.name : '提示词模式') + ' · 会话记录';
  if ($('llmSessionsCount')) $('llmSessionsCount').textContent = m.sessions.length + ' 个';
  sessionBox.innerHTML = '';
  m.sessions.forEach(function (s) {
    const row = document.createElement('div');
    row.className = 'llm-session-row' + (s.id === m.activeSessionId ? ' active' : '');
    const main = document.createElement('button'); main.type = 'button'; main.className = 'llm-session-main';
    main.onclick = function () { llmChooseSessionFromManager(s.id); };
    const title = document.createElement('b'); title.textContent = s.title || '新会话';
    const meta = document.createElement('span');
    const count = s.messages.filter(function (x) { return x.role === 'user' || (x.role === 'assistant' && !x.greeting); }).length;
    meta.textContent = count + ' 条对话 · ' + llmFormatSessionTime(s.activeAt || s.updatedAt || s.createdAt) + (s.id === m.activeSessionId ? ' · 当前' : '');
    main.appendChild(title); main.appendChild(meta);
    const del = document.createElement('button'); del.type = 'button'; del.className = 'llm-session-delete'; del.textContent = '×';
    del.title = '删除会话'; del.setAttribute('aria-label', '删除会话');
    del.onclick = function (e) { e.stopPropagation(); llmDeleteSession(s.id); };
    row.appendChild(main); row.appendChild(del); sessionBox.appendChild(row);
  });
}

function llmOpenCardManager() {
  if (LLM_STATE.generating) { toast('生成回复时暂时不能切换人物卡或会话'); return; }
  const mask = $('llmCardMask'), sheet = $('llmCardSheet');
  if (!mask || !sheet) return;
  llmRenderCardManager();
  mask.classList.add('show'); sheet.classList.add('show');
}

function llmCloseCardManager() {
  const mask = $('llmCardMask'), sheet = $('llmCardSheet');
  if (mask) mask.classList.remove('show');
  if (sheet) sheet.classList.remove('show');
}

function llmChooseModeFromManager(modeId) {
  if (modeId === LLM_STATE.activeMode) { llmRenderCardManager(); return; }
  if (llmSwitchMode(modeId)) {
    llmCloseCardManager();
    const card = llmActiveCard();
    toast(card ? ('已切换到 ' + card.name + '，使用独立会话记录') : '已切换到提示词模式', 2200);
  }
}

function llmChooseSessionFromManager(sessionId) {
  if (llmSwitchSession(sessionId)) { llmCloseCardManager(); toast('已切换会话', 1500); }
}

function llmManagerNewSession() {
  if (llmCreateNewSession()) llmRenderCardManager();
}

function llmBuildCharacterSystemPrompt(card) {
  if (!card) return '';
  const parts = [];
  parts.push('【人物卡角色会话】你现在进入虚构角色聊天。请始终以「' + card.name + '」的身份、语气和设定回应，保持角色一致性。');
  if (card.systemPrompt) parts.push('【角色卡系统设定】\n' + card.systemPrompt);
  if (card.description) parts.push('【人物设定】\n' + card.description);
  if (card.personality) parts.push('【性格】\n' + card.personality);
  if (card.scenario) parts.push('【场景与关系】\n' + card.scenario);
  if (card.relationships) parts.push('【关系设定】\n' + card.relationships);
  if (card.writingStyle) parts.push('【描写风格】\n' + card.writingStyle);
  if (card.outputFormat) parts.push('【输出偏好】\n' + card.outputFormat);
  if (card.storyOutline) parts.push('【剧情大纲】\n' + card.storyOutline);
  if (card.exampleDialogue) parts.push('【对话示例】\n' + card.exampleDialogue);
  if (card.worldBookEnabled && Array.isArray(card.worldBookEntries) && card.worldBookEntries.length) {
    const recentText = LLM_STATE.messages.slice(-10).map(function (m) { return String(m.content || ''); }).join('\n').toLowerCase();
    const selected = card.worldBookEntries.filter(function (e) {
      if (e.enabled === false) return false;
      if (e.constant) return true;
      return (e.keywords || []).some(function (k) { return k && recentText.includes(String(k).toLowerCase()); });
    }).sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
    if (selected.length) {
      parts.push('【角色卡世界书 · 仅用于当前角色扮演】');
      selected.forEach(function (e) { parts.push('〔' + e.title + '〕\n' + e.content); });
    }
  }
  if (card.postHistoryInstructions) parts.push('【补充指示】\n' + card.postHistoryInstructions);
  return parts.join('\n\n');
}

function llmRestoreDrawHeader() {
  if (typeof isApiMode === 'function' && isApiMode()) {
    if (typeof updateApiHeader === 'function') updateApiHeader();
  } else if (typeof S !== 'undefined' && S.host) {
    if (typeof checkConn === 'function') checkConn();
  } else if (typeof updateConn === 'function') {
    updateConn(false, '未设置地址');
  }
}

function llmHandlePageChange(name, prev) {
  if (name === 'chat') {
    llmUpdateHeader();
    llmUpdatePageStatus();
    llmUpdateModeUi();
    llmFollowIfPinned();
    if (LLM_STATE.key && LLM_STATE.health === 'missing') llmRefreshAccount({ announce: false });
  } else if (prev === 'chat') {
    llmRestoreDrawHeader();
  }
}

function llmInit() {
  const loaded = readServiceKey(savedServiceBase('comfydraw_llm_base_v1', llmNormalizeBase), llmLoadSecret);
  LLM_STATE.key = loaded.key || '';
  LLM_STATE.hasStoredKey = !!loaded.persistent;
  LLM_STATE.vaultAvailable = !!(window.AndroidBridge &&
    typeof window.AndroidBridge.saveLlmApiKey === 'function' &&
    typeof window.AndroidBridge.loadLlmApiKey === 'function');
  if ($('llmBaseBox')) $('llmBaseBox').value = LLM_STATE.baseUrl;
  if ($('llmModelBox')) $('llmModelBox').value = LLM_STATE.model;
  if ($('llmVisionModelBox')) $('llmVisionModelBox').value = LLM_STATE.visionModel || '';
  llmRenderModelSuggestions();
  llmUpdateSettingsIndicators();
  llmUpdateInjectionUi();
  llmUpdateStreamUi();
  llmUpdateSkillsUi();
  Worldbooks.init();
  llmRenderPendingImages();
  llmUpdateHeaderCollapseUi();
  llmInitMessageScroll();
  llmRenderMessages();
  llmUpdateSendButton();
  const input = $('llmInput');
  if ($('llmVisionModelBox')) $('llmVisionModelBox').addEventListener('change', function () {
    LLM_STATE.visionModel = this.value.trim(); try { localStorage.setItem(LLM_VISION_KEY, LLM_STATE.visionModel || ''); } catch (e) { }
  });
  window.addEventListener('keydown', function (e) { if (e.key === 'Escape') { llmCloseImageViewer(); llmCloseBuiltinSkill(); } });
  if (input) {
    input.addEventListener('input', llmAutoGrow);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        llmSendOrStop();
      }
    });
  }
  if (LLM_STATE.key) llmRefreshAccount({ announce: false });
  llmUpdateHeader();
}

/* ============================================================
   配置、模型列表与网络
   ============================================================ */

function llmNormalizeBase(raw) {
  let value = String(raw || '').trim();
  if (!value) throw new Error('请填写语言模型 API Base URL');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = 'https://' + value;
  let url;
  try { url = new URL(value); } catch (e) { throw new Error('语言模型 API 地址格式不正确'); }
  if (url.username || url.password) throw new Error('请不要把账号密码写进 API 地址');
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('API 地址只支持 http / https');
  const host = url.hostname.toLowerCase();
  const local = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' ||
    /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (url.protocol === 'http:' && !local) throw new Error('外部语言模型 API 必须使用 https，避免 Key 明文传输');
  url.search = ''; url.hash = '';
  let path = url.pathname.replace(/\/+$/, '');
  path = path.replace(/\/chat\/completions$/i, '');
  if (!path || path === '/') path = '/v1';
  url.pathname = path;
  return url.toString().replace(/\/+$/, '');
}

function llmRedact(text) {
  let out = String(text || '');
  if (LLM_STATE.key && LLM_STATE.key.length >= 4) out = out.split(LLM_STATE.key).join('[已隐藏]');
  return out;
}

function llmSanitizeDetail(text) {
  return llmRedact(text).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 320);
}

function llmHttpError(status, data, text) {
  const errObj = data && data.error;
  const code = String((errObj && errObj.code) || (data && data.code) || '');
  let raw = '';
  if (errObj && typeof errObj === 'object') raw = errObj.message || errObj.type || '';
  else if (typeof errObj === 'string') raw = errObj;
  if (!raw && data && typeof data.message === 'string') raw = data.message;
  if (!raw) raw = text || '';
  const detail = llmSanitizeDetail(raw);
  const low = (code + ' ' + detail).toLowerCase();
  if (status === 401 || status === 403 || /invalid.*api.?key|unauthori[sz]ed|authentication/.test(low)) {
    return llmMakeError('语言模型 API Key 无效或没有权限（HTTP ' + status + '）', 'auth', { status: status });
  }
  if (status === 402 || /insufficient.*(quota|balance)|余额不足|额度不足/.test(low)) {
    return llmMakeError('语言模型账户余额不足或额度已用尽', 'quota', { status: status });
  }
  if (status === 429 || /rate.?limit|too many requests/.test(low)) {
    return llmMakeError('语言模型请求过于频繁或已限流，请稍后重试', 'rate', { status: status });
  }
  if (status >= 500) return llmMakeError('语言模型服务暂时不可用（HTTP ' + status + '）', 'server', { status: status });
  return llmMakeError(detail ? ('请求失败（HTTP ' + status + '）：' + detail) : ('请求失败（HTTP ' + status + '）'), 'http', { status: status, code: code });
}

async function llmHttp(url, options) {
  options = options || {};
  const timeoutMs = options.timeoutMs || 30000;
  const ctl = new AbortController();
  const external = options.signal || null;
  let timedOut = false;
  const relay = function () { try { ctl.abort(); } catch (e) { } };
  if (external) {
    if (external.aborted) relay();
    else external.addEventListener('abort', relay, { once: true });
  }
  const timer = setTimeout(function () { timedOut = true; relay(); }, timeoutMs);
  const cleanup = function () {
    clearTimeout(timer);
    if (external) external.removeEventListener('abort', relay);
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
    if (external && external.aborted) throw llmMakeError('已取消本次语言模型请求', 'cancelled');
    if (timedOut) throw llmMakeError('语言模型响应超时，请稍后重试', 'timeout');
    throw llmMakeError('网络请求失败：请检查手机网络和语言模型 API 地址', 'network');
  }
  let text = '';
  try { text = await response.text(); }
  catch (e) { cleanup(); throw llmMakeError('读取语言模型响应失败', 'network'); }
  cleanup();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch (e2) { data = null; } }
  if (!response.ok) throw llmHttpError(response.status, data, text);
  return { status: response.status, data: data, text: text };
}

// SSE may stop at a clean transport EOF without the model having finished.
function llmFinishState(reason, done) {
  const value = String(reason || '').toLowerCase();
  if (['stop','end_turn','completed','complete','eos','stop_sequence'].includes(value) || (!value && done)) {
    return {partial:false, finishReason:value || 'done'};
  }
  const status = ['length','max_tokens','max_output_tokens'].includes(value) ? 'length'
    : value === 'content_filter' ? 'content_filter' : 'unconfirmed';
  return {partial:true, finishReason:status};
}

function llmPartialLabel(reason) {
  switch (reason) {
    case 'length': return '已达回复长度上限';
    case 'content_filter': return '服务已提前结束回复';
    case 'network': return '连接中断，部分回复';
    case 'timeout': return '等待超时，部分回复';
    case 'cancelled': return '已停止接收（部分）';
    case 'interrupted': return '接收中断，部分回复';
    default: return '结束状态未确认';
  }
}

// OpenAI 兼容 SSE 流式读取。onDelta(fullText, newPiece) 会在每个文本增量到达时触发。
async function llmStreamChat(url, options, onDelta) {
  options = options || {};
  const timeoutMs = options.timeoutMs || 180000;
  const suppliedCtl = options.controller || null;
  const ctl = suppliedCtl || new AbortController();
  const external = options.signal || null;
  let timedOut = false;
  const relay = function () { try { ctl.abort(); } catch (e) { } };
  if (!suppliedCtl && external) {
    if (external.aborted) relay();
    else external.addEventListener('abort', relay, { once: true });
  }
  const timer = setTimeout(function () { timedOut = true; relay(); }, timeoutMs);
  const cleanup = function () {
    clearTimeout(timer);
    if (!suppliedCtl && external) external.removeEventListener('abort', relay);
  };
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: options.headers || {},
      body: options.body,
      cache: 'no-store',
      credentials: 'omit',
      signal: ctl.signal,
    });
  } catch (e) {
    cleanup();
    if ((suppliedCtl && ctl.signal.aborted && !timedOut) || (!suppliedCtl && external && external.aborted)) {
      throw llmMakeError('已取消本次语言模型请求', 'cancelled');
    }
    if (timedOut) throw llmMakeError('语言模型响应超时，请稍后重试', 'timeout');
    throw llmMakeError('网络请求失败：请检查手机网络和语言模型 API 地址', 'network');
  }

  if (!response.ok) {
    let text = '';
    try { text = await response.text(); } catch (e2) { }
    cleanup();
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch (e3) { } }
    throw llmHttpError(response.status, data, text);
  }

  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  // 个别兼容服务忽略 stream:true 直接回 JSON，这里也兼容。
  if (contentType.includes('application/json')) {
    let text = '';
    try { text = await response.text(); }
    catch (e) { cleanup(); throw llmMakeError('读取语言模型响应失败', 'network'); }
    cleanup();
    let data = null;
    try { data = JSON.parse(text); } catch (e2) { throw llmMakeError('语言模型返回格式不正确', 'protocol'); }
    const content = llmExtractContent(data);
    if (onDelta) onDelta(content, content);
    return {content, model:data.model || '', usage:data.usage || null, ...llmFinishState(data.choices?.[0]?.finish_reason, true)};
  }

  const reader = response.body?.getReader?.();
  let buffer = '', full = '', model = '', usage = null;
  let done = false, finishReason = '';
  function handleData(raw) {
    raw = raw.trim();
    if (!raw || done) return;
    if (raw === '[DONE]') { done = true; return; }
    let j;
    try { j = JSON.parse(raw); }
    catch (_) { throw llmMakeError('流式响应分块不是有效 JSON', 'protocol'); }
    if (j?.error) throw llmMakeError('流式响应错误：' + sanitizeLlmError(j.error), 'server');
    if (j?.model) model = j.model;
    if (j?.usage && typeof j.usage === 'object') usage = j.usage;
    const choice = j?.choices?.[0];
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    let piece = choice?.delta?.content;
    if (Array.isArray(piece)) {
      piece = piece.map(p => typeof p === 'string' ? p : (p?.text || p?.content || '')).join('');
    }
    if (typeof piece !== 'string') piece = choice?.message?.content;
    if (typeof piece === 'string' && piece) {
      full += piece;
      if (onDelta) onDelta(full, piece);
    }
  }
  function processBlocks(flush) {
    const blocks = buffer.replace(/\r\n/g, '\n').split('\n\n');
    buffer = flush ? '' : blocks.pop();
    for (const block of blocks) {
      if (done) break;
      const lines = block.split('\n').filter(line => line.startsWith('data:'));
      if (lines.length) handleData(lines.map(line => line.slice(5).replace(/^ /, '')).join('\n'));
    }
  }
  try {
    if (reader) {
      const decoder = new TextDecoder('utf-8');
      while (!done) {
        const read = await reader.read();
        if (read.done) {
          buffer += decoder.decode();
          processBlocks(true);
          break;
        }
        buffer += decoder.decode(read.value, {stream:true});
        processBlocks(false);
      }
    } else {
      // Old WebView without ReadableStream: use the very same completion checks.
      buffer = await response.text();
      processBlocks(true);
    }
  } catch (e) {
    if (e?.kind) throw e;
    if (timedOut) throw llmMakeError('语言模型响应超时，请稍后重试', 'timeout');
    if (ctl.signal.aborted) throw llmMakeError('已取消本次语言模型请求', 'cancelled');
    throw llmMakeError('流式连接中断，请重试', 'network');
  } finally {
    cleanup();
    if (reader) try { reader.cancel().catch(() => {}); } catch (_) {}
  }
  if (!full) throw llmMakeError('语言模型没有返回流式文本', 'protocol');
  return {content:full, model, usage, ...llmFinishState(finishReason, done)};
}

function sanitizeLlmError(error) {
  if (!error) return '未知错误';
  const msg = typeof error === 'string' ? error : (error.message || error.type || JSON.stringify(error));
  return llmSanitizeDetail(msg);
}

/* ---------- 语言模型剩余额度：多服务商只读探测 ---------- */

function llmQuotaRoot(baseUrl) {
  try {
    const u = new URL(baseUrl);
    let path = u.pathname.replace(/\/+$/, '');
    path = path.replace(/\/v1$/i, '');
    return u.origin + (path || '');
  } catch (e) { return String(baseUrl || '').replace(/\/v1\/?$/i, '').replace(/\/+$/, ''); }
}

function llmNumberOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

async function llmRefreshQuota(options) {
  options = options || {};
  if (!LLM_STATE.key) {
    LLM_STATE.quota = null;
    LLM_STATE.quotaError = '';
    LLM_STATE.quotaChecking = false;
    llmUpdateQuotaUi();
    return null;
  }
  const seq = ++LLM_STATE.quotaSeq;
  LLM_STATE.quotaChecking = true;
  LLM_STATE.quotaError = '';
  llmUpdateQuotaUi();
  const root = llmQuotaRoot(LLM_STATE.baseUrl);
  const auth = llmAuthHeaders();
  let authError = null, networkError = null, unsupported = 0;
  const rememberError = function (e) {
    if (!e) return;
    if (e.kind === 'auth') authError = e;
    else if (e.kind === 'network' || e.kind === 'timeout' || e.kind === 'server') networkError = e;
    else if (e.kind === 'http' && (e.status === 404 || e.status === 405 || e.status === 501)) unsupported++;
  };
  let quota = null;

  // 1) DeepSeek 官方：GET {root}/user/balance
  try {
    const result = await llmHttp(root + '/user/balance', { headers: auth, timeoutMs: 12000 });
    const infos = result.data && Array.isArray(result.data.balance_infos) ? result.data.balance_infos : [];
    if (infos.length) {
      const info = infos.find(function (x) { return String(x.currency || '').toUpperCase() === 'CNY'; }) || infos[0];
      const available = llmNumberOrNull(info.total_balance);
      if (available !== null) {
        const currency = String(info.currency || 'CNY').toUpperCase();
        quota = {
          available: available,
          used: null,
          total: null,
          granted: llmNumberOrNull(info.granted_balance),
          toppedUp: llmNumberOrNull(info.topped_up_balance),
          currency: currency,
          symbol: currency === 'USD' ? '$' : currency === 'CNY' ? '¥' : currency + ' ',
          source: 'DeepSeek 官方账户余额',
          checkedAt: Date.now(),
        };
      }
    }
  } catch (e) { rememberError(e); }

  // 2) OpenRouter 风格：GET {base}/credits
  if (!quota) {
    try {
      const result = await llmHttp(LLM_STATE.baseUrl + '/credits', { headers: auth, timeoutMs: 12000 });
      const d = result.data && (result.data.data || result.data);
      const total = llmNumberOrNull(d && d.total_credits);
      const used = llmNumberOrNull(d && d.total_usage);
      if (total !== null && used !== null) {
        quota = {
          available: Math.max(0, total - used), used: Math.max(0, used), total: total,
          currency: 'USD', symbol: '$', source: 'OpenRouter Credits', checkedAt: Date.now(),
        };
      }
    } catch (e) { rememberError(e); }
  }

  // 3) New API 兼容接口：GET {root}/api/usage/token
  if (!quota) {
    try {
      const result = await llmHttp(root + '/api/usage/token', { headers: auth, timeoutMs: 12000 });
      const uq = result.data && result.data.data && result.data.data.user_quota;
      if (uq && llmNumberOrNull(uq.total_available) !== null && llmNumberOrNull(uq.total_used) !== null) {
        // New API 默认 500000 quota = 1 单位；显示币种按其 quota_display_type，默认人民币。
        let perUnit = 500000, currency = 'CNY';
        try {
          const st = await llmHttp(root + '/api/status', { headers: { 'Accept': 'application/json' }, timeoutMs: 5000 });
          const sd = st.data && (st.data.data || st.data);
          const q = llmNumberOrNull(sd && sd.quota_per_unit);
          if (q && q > 0) perUnit = q;
          if (sd && typeof sd.quota_display_type === 'string' && sd.quota_display_type) currency = sd.quota_display_type.toUpperCase();
        } catch (ignored) { }
        const available = Math.max(0, Number(uq.total_available) / perUnit);
        const used = Math.max(0, Number(uq.total_used) / perUnit);
        quota = {
          available: available, used: used, total: available + used,
          currency: currency, symbol: currency === 'USD' ? '$' : currency === 'CNY' ? '¥' : currency + ' ',
          source: 'New API 令牌额度', checkedAt: Date.now(),
        };
      }
    } catch (e) { rememberError(e); }
  }

  if (seq !== LLM_STATE.quotaSeq) return quota;
  LLM_STATE.quotaChecking = false;
  if (quota) {
    LLM_STATE.quota = quota;
    LLM_STATE.quotaError = '';
    llmUpdateQuotaUi();
    if (!options.silent) toast('✅ 语言模型余额已刷新', 1800);
    return quota;
  }
  LLM_STATE.quota = null;
  if (authError) LLM_STATE.quotaError = 'API Key 无效，无法查询额度';
  else if (networkError) LLM_STATE.quotaError = '额度接口连接失败，可能不影响聊天';
  else LLM_STATE.quotaError = '该服务商未提供可读取的余额接口';
  llmUpdateQuotaUi();
  if (!options.silent) toast(LLM_STATE.quotaError, 2600);
  return null;
}

async function llmRefreshQuotaManual() {
  if (!LLM_STATE.key) { toast('请先保存语言模型 API Key'); return; }
  if (LLM_STATE.generating) { toast('正在生成回复，完成后再刷新额度'); return; }
  await llmRefreshQuota({ silent: false });
}

function llmAuthHeaders(extra) {
  return Object.assign({
    'Authorization': 'Bearer ' + LLM_STATE.key,
    'Accept': 'application/json',
  }, extra || {});
}

function llmSetBusyButton(busy) {
  const btn = $('llmRefreshBtn');
  if (!btn) return;
  btn.disabled = !!busy;
  btn.textContent = busy ? '正在验证…' : '刷新模型列表';
}

async function llmRefreshAccount(options) {
  options = options || {};
  if (!LLM_STATE.key) {
    llmSetHealth('missing', '请填写语言模型 API Key');
    llmSetSettingsMessage('尚未填写语言模型 API Key。', '');
    return false;
  }
  const seq = ++LLM_STATE.refreshSeq;
  llmSetHealth('checking', '');
  llmSetBusyButton(true);
  llmSetSettingsMessage('正在验证 Key 并读取模型列表…', '');
  try {
    const result = await llmHttp(LLM_STATE.baseUrl + '/models', { headers: llmAuthHeaders(), timeoutMs: 25000 });
    if (seq !== LLM_STATE.refreshSeq) return false;
    const data = result.data;
    const rawList = data && Array.isArray(data.data) ? data.data : (data && Array.isArray(data.models) ? data.models : []);
    const ids = [];
    rawList.forEach(function (item) {
      const id = typeof item === 'string' ? item : (item && (item.id || item.name));
      if (id && !ids.includes(String(id))) ids.push(String(id));
    });
    LLM_STATE.models = ids;
    llmRenderModelSuggestions();
    if (!LLM_STATE.model && ids.length) LLM_STATE.model = ids[0];
    llmSetHealth('ok', '');
    llmRefreshQuota({ silent: true });
    llmSetBusyButton(false);
    llmSetSettingsMessage('✅ 已连接语言模型 · 读取到 ' + ids.length + ' 个模型' +
      (ids.length ? '；点下方模型名可快速选择' : ''), ids.length ? 'success' : 'warn');
    if (options.announce) toast(ids.length ? '✅ 语言模型连接成功' : '已连接，但模型列表为空', 2400);
    return true;
  } catch (e) {
    if (seq !== LLM_STATE.refreshSeq) return false;
    llmSetBusyButton(false);
    // 有些兼容服务只实现 /chat/completions，不提供 /models；Key 未被拒绝时允许手填模型继续。
    if (e && e.kind === 'http' && (e.status === 404 || e.status === 405)) {
      llmSetHealth('idle', '');
      llmRefreshQuota({ silent: true });
      llmSetSettingsMessage('服务未提供 /models，已保留手动模型名；可以直接在对话页尝试聊天。', 'warn');
      if (options.announce) toast('已保存，模型列表接口不可用', 2800);
      return true;
    }
    const msg = e && e.message ? e.message : '语言模型连接失败';
    llmSetHealth('error', msg);
    llmSetSettingsMessage('❌ ' + msg, 'error');
    if (options.announce) toast('语言模型连接失败：' + msg, 3800);
    return false;
  }
}

async function llmRefreshModels() {
  if (LLM_STATE.generating) { toast('正在生成回复，请稍候'); return; }
  await llmRefreshAccount({ announce: true });
}

async function llmSaveSettings() {
  if (LLM_STATE.generating) { toast('正在生成回复，请稍候'); return; }
  let base;
  try { base = llmNormalizeBase($('llmBaseBox') ? $('llmBaseBox').value : LLM_STATE.baseUrl); }
  catch (e) {
    toast(e.message, 3000);
    llmSetSettingsMessage('❌ ' + e.message, 'error');
    return;
  }
  const typedKey = $('llmKeyBox') ? $('llmKeyBox').value.replace(/\s+/g, '') : '';
  if (!typedKey && LLM_STATE.key && base !== LLM_STATE.baseUrl) {
    llmSetSettingsMessage('接口地址已变更，请重新输入对应的语言模型 API Key。', 'warn');
    $('llmKeyBox')?.focus();
    return;
  }
  if (!typedKey && !LLM_STATE.key) {
    toast('请粘贴语言模型 API Key');
    if ($('llmKeyBox')) $('llmKeyBox').focus();
    return;
  }
  const model = $('llmModelBox') ? $('llmModelBox').value.trim() : LLM_STATE.model;
  if (!model) {
    toast('请填写模型 ID，例如 deepseek-chat');
    if ($('llmModelBox')) $('llmModelBox').focus();
    return;
  }
  if (typedKey) {
    const saved = llmSaveSecret(JSON.stringify({ base, key: typedKey }));
    if (!saved.ok) {
      toast('语言模型 Key 保存失败，请重试');
      llmSetSettingsMessage('❌ 系统安全存储暂时不可用，Key 没有保存', 'error');
      return;
    }
    LLM_STATE.key = typedKey;
    LLM_STATE.hasStoredKey = !!saved.persistent;
  }
  LLM_STATE.baseUrl = base;
  LLM_STATE.model = model;
  LLM_STATE.visionModel = $('llmVisionModelBox') ? $('llmVisionModelBox').value.trim() : LLM_STATE.visionModel;
  try { localStorage.setItem(LLM_VISION_KEY, LLM_STATE.visionModel || ''); } catch (e) { }
  try {
    localStorage.setItem('comfydraw_llm_base_v1', base);
    localStorage.setItem('comfydraw_llm_model_v1', model);
  } catch (e) { }
  if ($('llmBaseBox')) $('llmBaseBox').value = base;
  if ($('llmKeyBox')) $('llmKeyBox').value = '';
  llmUpdateSettingsIndicators();
  await llmRefreshAccount({ announce: true });
}

async function llmClearKey() {
  if (LLM_STATE.generating) { toast('正在生成回复，请稍候'); return; }
  if (!LLM_STATE.key) return;
  const ok = await uiConfirm('聊天记录、预注入、人物卡和绘图 API Key 都会保留，只是下次聊天需要重新输入语言模型 Key。', {
    title: '移除语言模型 API Key？', confirmText: '移除 Key', danger: true, tone: 'danger',
  });
  if (!ok) return;
  llmClearSecret();
  LLM_STATE.key = '';
  LLM_STATE.hasStoredKey = false;
  LLM_STATE.models = [];
  LLM_STATE.refreshSeq++;
  LLM_STATE.quota = null;
  LLM_STATE.quotaError = '';
  LLM_STATE.quotaChecking = false;
  LLM_STATE.quotaSeq++;
  llmSetBusyButton(false);
  llmRenderModelSuggestions();
  LLM_STATE.health = 'missing';
  LLM_STATE.error = '';
  llmSetSettingsMessage('已移除语言模型 API Key。', '');
  llmUpdateSettingsIndicators();
  llmUpdateHeader();
  toast('已移除语言模型 Key');
}

function llmRenderModelSuggestions() {
  const box = $('llmModelSuggestions');
  if (!box) return;
  box.innerHTML = '';
  if (!LLM_STATE.models.length) {
    const hint = document.createElement('span');
    hint.className = 'llm-model-hint';
    hint.textContent = '保存 Key 后读取可用模型，也可直接手填模型 ID';
    box.appendChild(hint);
    return;
  }
  LLM_STATE.models.forEach(function (id) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip small' + (id === LLM_STATE.model ? ' on' : '');
    b.textContent = id;
    b.onclick = function () { llmUseModel(id); };
    box.appendChild(b);
  });
}

function llmUseModel(id) {
  LLM_STATE.model = id;
  if ($('llmModelBox')) $('llmModelBox').value = id;
  try { localStorage.setItem('comfydraw_llm_model_v1', id); } catch (e) { }
  llmRenderModelSuggestions();
  llmUpdatePageStatus();
  toast('已选择模型 ' + id, 1600);
}

function llmGoSettings() {
  showPage('settings');
  jumpSettings('llmSettingsCard');
}

/* ============================================================
   可编辑的预注入提示词
   ============================================================ */

function llmOpenInjectEditor() {
  const sheet = $('llmInjectSheet'), mask = $('llmInjectMask');
  if (!sheet || !mask) return;
  if ($('llmInjectTextarea')) $('llmInjectTextarea').value = LLM_STATE.injectText;
  if ($('llmInjectEnabled')) $('llmInjectEnabled').checked = !!LLM_STATE.injectEnabled;
  llmUpdateInjectCount();
  mask.classList.add('show');
  sheet.classList.add('show');
  setTimeout(function () {
    const ta = $('llmInjectTextarea');
    if (ta) { try { ta.focus(); } catch (e) { } }
  }, 260);
}

function llmCloseInjectEditor() {
  const sheet = $('llmInjectSheet'), mask = $('llmInjectMask');
  if (mask) mask.classList.remove('show');
  if (sheet) sheet.classList.remove('show');
}

function llmUpdateInjectCount() {
  const text = $('llmInjectTextarea') ? $('llmInjectTextarea').value : '';
  if ($('llmInjectCount')) $('llmInjectCount').textContent = text.length + ' 字';
}

function llmClearInjectDraft() {
  if ($('llmInjectTextarea')) $('llmInjectTextarea').value = '';
  if ($('llmInjectEnabled')) $('llmInjectEnabled').checked = false;
  llmUpdateInjectCount();
  toast('已清空草稿，点「保存预注入」后生效', 2400);
}

function llmSaveInject() {
  LLM_STATE.injectText = $('llmInjectTextarea') ? $('llmInjectTextarea').value.trim() : '';
  LLM_STATE.injectEnabled = !!(LLM_STATE.injectText && $('llmInjectEnabled') && $('llmInjectEnabled').checked);
  try {
    localStorage.setItem('comfydraw_llm_inject_enabled_v1', LLM_STATE.injectEnabled ? '1' : '0');
    localStorage.setItem('comfydraw_llm_inject_text_v1', LLM_STATE.injectText);
  } catch (e) { }
  llmUpdateInjectionUi();
  llmCloseInjectEditor();
  toast(LLM_STATE.injectEnabled ? ('预注入已保存，下一条消息生效（' + LLM_STATE.injectText.length + ' 字）') :
    '预注入已关闭', 2400);
}

/* ============================================================
   聊天界面渲染
   ============================================================ */

function llmEscapeHtml(text) {
  return String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function llmAppendFormattedText(parent, text) {
  if (!text) return;
  const div = document.createElement('div');
  div.className = 'llm-plain';
  let html = llmEscapeHtml(text);
  html = html.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\x60([^\x60\n]+)\x60/g, '<code>$1</code>');
  html = html.replace(/^###\s+(.+)$/gm, '<span class="llm-h3">$1</span>');
  html = html.replace(/^##\s+(.+)$/gm, '<span class="llm-h2">$1</span>');
  div.innerHTML = html;
  parent.appendChild(div);
}

function llmRenderMarkdown(container, text) {
  const value = String(text || '');
  const re = /\x60{3}([^\n\x60]*)\n?([\s\S]*?)\x60{3}/g;
  let last = 0, match;
  let hasCode = false;
  while ((match = re.exec(value))) {
    hasCode = true;
    llmAppendFormattedText(container, value.slice(last, match.index));
    const wrap = document.createElement('div');
    wrap.className = 'llm-code-wrap';
    if (match[1] && match[1].trim()) {
      const lang = document.createElement('span');
      lang.className = 'llm-code-lang';
      lang.textContent = match[1].trim();
      wrap.appendChild(lang);
    }
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = match[2].replace(/\s+$/, '');
    pre.appendChild(code);
    wrap.appendChild(pre);
    container.appendChild(wrap);
    last = re.lastIndex;
  }
  if (!hasCode) { llmAppendFormattedText(container, value); return; }
  llmAppendFormattedText(container, value.slice(last));
}

function llmFormatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function llmSaveMessages() {
  const saved = llmPersistCurrentSession();
  const latest = LLM_STATE.messages[LLM_STATE.messages.length - 1];
  if (!saved && latest) unsavedChatMessages.add(latest);
  return saved;
}

// Only sending a new message, changing conversations or tapping ↓ forces a jump.
// Incoming chunks, keyboard resizing and returning to this page respect the reader.
let llmPinned = true;
let llmStreamFrame = 0;

function llmSetPinned(pinned) {
  llmPinned = pinned;
  const jump = $('llmBackToBottom');
  if (jump) jump.style.display = pinned ? 'none' : '';
}

function llmFollowIfPinned() {
  if (!llmPinned) return;
  const box = $('llmMessages');
  if (box && box.clientHeight) box.scrollTop = box.scrollHeight;
}

function llmScrollBottom() {
  llmSetPinned(true);
  llmFollowIfPinned();
}

function llmInitMessageScroll() {
  const box = $('llmMessages');
  const composer = document.querySelector('#page-chat .llm-composer');
  if (!box || !composer || $('llmBackToBottom')) return;
  // A smooth scroll restarted for every token never catches up.
  box.style.scrollBehavior = 'auto';
  const jump = document.createElement('button');
  jump.id = 'llmBackToBottom';
  jump.className = 'llm-icon-btn llm-back-to-bottom';
  jump.type = 'button';
  jump.setAttribute('aria-label', '回到底部');
  jump.setAttribute('aria-controls', 'llmMessages');
  jump.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v15m-7-7 7 7 7-7"/></svg>';
  jump.style.cssText = 'display:none;position:absolute;right:4px;bottom:calc(100% + 8px);z-index:2;width:42px;height:42px;border-radius:50%';
  jump.onclick = llmScrollBottom;
  composer.style.position = 'relative';
  composer.prepend(jump);
  box.addEventListener('scroll', function () {
    if (!box.clientHeight) return;
    const nearBottom = box.scrollHeight - box.clientHeight - box.scrollTop <= 20;
    if (nearBottom !== llmPinned) llmSetPinned(nearBottom);
  }, { passive: true });
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(llmFollowIfPinned).observe(box);
  }
}

function llmCreateMessageEl(msg) {
  const article = document.createElement('article');
  // The session limit can evict older messages. Resolve actions against the
  // current array, rather than leaving reused buttons bound to a stale index.
  article.llmMessage = msg;
  const index = () => LLM_STATE.messages.indexOf(msg);
  article.className = 'llm-msg ' + msg.role;
  const avatar = document.createElement('div');
  avatar.className = 'llm-avatar';
  const card = llmActiveCard();
  if (msg.role === 'assistant' && card) {
    avatar.classList.add('character-avatar');
    avatar.textContent = String(card.name || '角').trim().slice(0, 1);
  } else {
    avatar.innerHTML = msg.role === 'assistant' ?
      '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.8l1.9 5.3 5.3 1.9-5.3 1.9L12 17.2l-1.9-5.3L4.8 10l5.3-1.9L12 2.8z"/></svg>' :
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="8" r="3.4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>';
  }
  const body = document.createElement('div');
  body.className = 'llm-bubble';
  const content = document.createElement('div');
  content.className = 'llm-content';
  if (msg.role === 'assistant') llmRenderMarkdown(content, msg.content);
  else { content.textContent = msg.content; content.style.whiteSpace = 'pre-wrap'; }
  body.appendChild(content);
  if (msg.role === 'user' && Array.isArray(msg.images) && msg.images.length) {
    const grid = document.createElement('div'); grid.className = 'llm-msg-images';
    msg.images.forEach(function (im) {
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'llm-msg-image';
      btn.setAttribute('aria-label', '查看图片 ' + (im.name || ''));
      const img = document.createElement('img'); img.alt = im.name || '聊天图片'; img.decoding = 'async';
      img.onerror = function () { btn.textContent = '图片缓存已失效'; btn.disabled = true; };
      btn.appendChild(img); btn.onclick = function () { llmOpenImageViewer(msg, im); };
      llmChatImageUrl(im.id).then(function (url) {
        if (url) img.src = url;
        else img.onerror();
      });
      grid.appendChild(btn);
    });
    body.appendChild(grid);
  }
  const meta = document.createElement('div');
  meta.className = 'llm-msg-meta';
  const info = document.createElement('span');
  let infoText = msg.greeting ? ('角色开场白 · ' + llmFormatTime(msg.ts)) : llmFormatTime(msg.ts);
  if (msg.role === 'assistant' && msg.model) infoText += (infoText ? ' · ' : '') + msg.model;
  if (msg.usage && msg.usage.total_tokens) infoText += ' · ' + msg.usage.total_tokens + ' tokens';
  if (msg.partial) infoText += (infoText ? ' · ' : '') + llmPartialLabel(msg.finishReason || 'cancelled');
  info.textContent = infoText;
  meta.appendChild(info);
  const actions = document.createElement('div');
  actions.className = 'llm-msg-actions';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = '复制';
  copy.onclick = function () { llmCopyMessage(index()); };
  actions.appendChild(copy);
  if (msg.role === 'assistant' && msg.partial) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'accent';
    more.textContent = '续写';
    more.title = '把续写请求放入输入框，确认后再发送';
    more.onclick = () => {
      if (LLM_STATE.generating) return toast('请先等待当前回复完成');
      const input = $('llmInput');
      if (input.value.trim() || LLM_STATE.pendingImages.length) return toast('请先处理输入框中的草稿或图片');
      const suffix = index() === LLM_STATE.messages.length - 1
        ? '' : '，原文末尾是「' + msg.content.slice(-160) + '」';
      input.value = '请接着刚才未完成的回复继续写，不要重复已有内容' + suffix + '。';
      input.dispatchEvent(new Event('input', {bubbles:true}));
      llmAutoGrow();
    };
    actions.appendChild(more);
  }
  if (msg.role === 'user' && Array.isArray(msg.images) && msg.images.length) {
    const reverse = document.createElement('button'); reverse.type = 'button'; reverse.className = 'accent'; reverse.textContent = '反推提示词';
    reverse.onclick = function () { llmReverseImageFromMessage(index()); };
    article.llmReverseButton = reverse;
    actions.appendChild(reverse);
  }
  if (msg.role === 'assistant' && (!card || msg.reverseResult)) {
    const use = document.createElement('button');
    use.type = 'button';
    use.className = 'accent';
    use.textContent = '填入绘图提示词';
    use.onclick = function () { llmUseAsPrompt(index()); };
    actions.appendChild(use);
    if (msg.reverseResult) {
      const artist = document.createElement('button');
      artist.type = 'button';
      artist.textContent = '复制画师串';
      artist.onclick = function () { llmCopyArtistString(index()); };
      if (!llmExtractArtistString(msg.content)) artist.title = '回复未提供可直接复制的画师串';
      actions.appendChild(artist);
    }
  }
  meta.appendChild(actions);
  body.appendChild(meta);
  article.appendChild(avatar);
  article.appendChild(body);
  return article;
}

function llmRenderMessages() {
  const thread = $('llmThread'), empty = $('llmEmpty');
  if (!thread) return;
  if (llmStreamFrame) {
    cancelAnimationFrame(llmStreamFrame);
    llmStreamFrame = 0;
  }
  // Existing turns are immutable. Keep their DOM (including decoded images and
  // the browser's scroll anchor) when appending a turn or trimming the oldest.
  const messages = LLM_STATE.messages;
  const typing = $('llmTyping');
  if (typing) typing.remove();
  while (thread.firstElementChild && thread.firstElementChild.llmMessage !== messages[0]) {
    thread.firstElementChild.remove();
  }
  messages.forEach(function (msg, idx) {
    let article = thread.children[idx];
    if (!article || article.llmMessage !== msg) {
      article = llmCreateMessageEl(msg);
      if (thread.children[idx]) thread.children[idx].replaceWith(article);
      else thread.appendChild(article);
    }
    if (article.llmReverseButton) article.llmReverseButton.disabled = LLM_STATE.generating;
    const pending = unsavedChatMessages.has(msg);
    if (pending && !article.llmPending) {
      article.llmPending = document.createElement('span');
      article.llmPending.textContent = '待保存';
      article.querySelector('.llm-msg-meta').prepend(article.llmPending);
    } else if (!pending && article.llmPending) {
      article.llmPending.remove();
      article.llmPending = null;
    }
  });
  while (thread.childElementCount > messages.length) thread.lastElementChild.remove();
  if (empty) empty.style.display = LLM_STATE.messages.length ? 'none' : 'flex';
  thread.style.display = LLM_STATE.messages.length ? 'flex' : 'none';
  if (LLM_STATE.generating) llmShowTyping();
  llmUpdateModeUi();
}

function llmShowTyping() {
  const thread = $('llmThread');
  if (!thread) return;
  const article = document.createElement('article');
  article.id = 'llmTyping';
  article.className = 'llm-msg assistant typing';
  article.innerHTML = '<div class="llm-avatar"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.8l1.9 5.3 5.3 1.9-5.3 1.9L12 17.2l-1.9-5.3L4.8 10l5.3-1.9L12 2.8z"/></svg></div>' +
    '<div class="llm-bubble"><div class="llm-typing-dots"><span></span><span></span><span></span></div><div class="llm-typing-label">' +
    llmEscapeHtml(LLM_STATE.model) + ' 正在整理回复…</div></div>';
  if (!LLM_STATE.messages.length) {
    thread.style.display = 'flex';
    const empty = $('llmEmpty');
    if (empty) empty.style.display = 'none';
  }
  thread.appendChild(article);
  if (LLM_STATE.streamingText) llmUpdateStreamingBubble(LLM_STATE.streamingText);
}

function llmUpdateStreamingBubble(text) {
  // Keep the latest text even if the user stops before the next paint.
  LLM_STATE.streamingText = text;
  if (llmStreamFrame) return;
  llmStreamFrame = requestAnimationFrame(function () {
    llmStreamFrame = 0;
    const article = $('llmTyping');
    if (!article) return;
    let content = article.querySelector('.llm-stream-content');
    const label = article.querySelector('.llm-typing-label');
    if (!content) {
      content = document.createElement('div');
      content.className = 'llm-content llm-stream-content';
      content.appendChild(document.createTextNode(''));
      article.querySelector('.llm-typing-dots').replaceWith(content);
      label.classList.add('llm-stream-label');
    }
    const latest = LLM_STATE.streamingText;
    const node = content.firstChild;
    if (latest.startsWith(node.data)) node.appendData(latest.slice(node.length));
    else node.data = latest;
    label.textContent = LLM_STATE.model + ' · 正在流式接收 ' + latest.length + ' 字…';
    llmFollowIfPinned();
  });
}

let llmCurrentNotice = {text:'', kind:''};
function llmNotice(text, kind) {
  llmCurrentNotice = {text:text || '', kind:kind || ''};
  llmRenderNotice();
}

function llmRenderNotice() {
  const el = $('llmNotice');
  if (!el) return;
  const {text, kind} = llmCurrentNotice;
  const pending = LLM_STATE.sessionSaveWarningShown;
  el.style.display = text || pending ? 'block' : 'none';
  el.className = 'llm-notice ' + (kind || (pending ? 'warn' : ''));
  el.textContent = text;
  if (!pending) return;
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap';
  row.textContent = '会话待保存，关闭后可能丢失';
  const retry = document.createElement('button');
  retry.id = 'llmRetrySave';
  retry.className = 'btn';
  retry.type = 'button';
  retry.textContent = '重试保存';
  retry.onclick = () => {
    if (!llmPersistCurrentSession()) return toast('保存仍失败，请先复制重要内容');
    llmRenderMessages();
    toast('会话已保存到本机');
  };
  row.appendChild(retry);
  el.appendChild(row);
}

function llmUpdateSendButton() {
  const btn = $('llmSendBtn');
  const input = $('llmInput');
  if (!btn) return;
  const generating = LLM_STATE.generating;
  btn.classList.toggle('stop', generating);
  btn.setAttribute('aria-label', generating ? '停止生成' : '发送消息');
  if (generating) {
    btn.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6.5" y="6.5" width="11" height="11" rx="2"/></svg>';
  } else {
    btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M6 11l6-6 6 6"/></svg>';
  }
  btn.disabled = !generating && (LLM_STATE.preparingImages || !((input && input.value.trim()) || LLM_STATE.pendingImages.length));
  if ($('llmPickImageBtn')) $('llmPickImageBtn').disabled = generating || LLM_STATE.preparingImages;
}

function llmAutoGrow() {
  const input = $('llmInput');
  if (!input) return;
  input.style.height = 'auto';
  input.style.height = Math.min(112, Math.max(34, input.scrollHeight)) + 'px';
  llmUpdateSendButton();
}

function llmUseExample(btn) {
  const input = $('llmInput');
  if (!input) return;
  input.value = btn && btn.dataset ? (btn.dataset.llmExample || '') : '';
  llmAutoGrow();
  input.focus();
}

function llmCreateNewSession() {
  if (LLM_STATE.generating) { toast('请先停止正在生成的回复'); return false; }
  const modeId = LLM_STATE.activeMode;
  const m = llmModeStore(modeId, true);
  const current = m.sessions.find(function (s) { return s.id === m.activeSessionId; });
  if (current && !LLM_STATE.messages.length) {
    toast('当前已经是新会话');
    return false;
  }
  const fresh = llmCreateSessionObject(modeId, llmAllCards());
  // 每个模式最多保留 30 个本地会话；优先移除最久未使用的非当前会话。
  const previousSessions = m.sessions.filter(function (s) { return s.id !== fresh.id; })
    .sort(function (a, b) { return (b.activeAt || b.updatedAt || 0) - (a.activeAt || a.updatedAt || 0); });
  const before = {sessions:m.sessions, activeSessionId:m.activeSessionId};
  m.sessions = [fresh].concat(previousSessions).slice(0, LLM_MODE_SESSION_LIMIT);
  m.activeSessionId = fresh.id;
  LLM_STATE.messages = fresh.messages;
  LLM_STATE.streamingText = '';
  if (!llmPersistCurrentSession()) {
    Object.assign(m, before);
    LLM_STATE.messages = current?.messages || [];
    return false;
  }
  llmNotice('');
  llmUpdateModeUi();
  llmRenderMessages();
  llmUpdateSendButton();
  llmScrollBottom();
  toast('已新建会话；原会话保留在会话记录中', 2200);
  return true;
}

function llmNewChat() {
  llmCreateNewSession();
}

function llmExtractContent(data) {
  if (!data || typeof data !== 'object') throw llmMakeError('语言模型返回格式不正确', 'protocol');
  const choice = Array.isArray(data.choices) && data.choices.length ? data.choices[0] : null;
  if (choice && choice.message) {
    const content = choice.message.content;
    if (typeof content === 'string' && content.trim()) return content.trim();
    if (Array.isArray(content)) {
      const text = content.map(function (part) {
        if (typeof part === 'string') return part;
        return part && (part.text || part.content) || '';
      }).join('').trim();
      if (text) return text;
    }
  }
  if (choice && typeof choice.text === 'string' && choice.text.trim()) return choice.text.trim();
  if (typeof data.output_text === 'string' && data.output_text.trim()) return data.output_text.trim();
  const msg = data.error && (data.error.message || data.error) || data.message || '';
  throw llmMakeError('语言模型没有返回可用文本' + (msg ? '：' + llmSanitizeDetail(msg) : ''), 'protocol');
}

async function llmSendOrStop() {
  if (LLM_STATE.generating) { llmStopGeneration(); return; }
  await llmSend();
}

function llmStopGeneration() {
  if (!LLM_STATE.generating) return;
  try { if (LLM_STATE.abortCtrl) LLM_STATE.abortCtrl.abort(); } catch (e) { }
  toast('正在停止语言模型回复…', 1600);
}

async function llmSend() {
  if (LLM_STATE.generating) return;
  if (LLM_STATE.preparingImages) { toast('正在处理图片，请稍候'); return; }
  const input = $('llmInput');
  const text = input ? input.value.trim() : '';
  const pending = (LLM_STATE.pendingImages || []).slice();
  if (!text && !pending.length) { toast('先输入需求，或添加一张参考图片'); if (input) input.focus(); return; }
  if (!LLM_STATE.key) {
    toast('请先在设置里填写语言模型 API Key', 2800);
    llmGoSettings();
    return;
  }
  // A text follow-up still needs the vision model while readable image messages
  // remain in the recent context; only checking the newly queued attachments
  // silently routed those follow-ups to a text-only model.
  const recentImages = LLM_STATE.messages.slice(-24).some(function (m) {
    return m && m.role === 'user' && Array.isArray(m.images) && m.images.length > 0;
  });
  const modelForRequest = (pending.length || recentImages) ? (LLM_STATE.visionModel || LLM_STATE.model) : LLM_STATE.model;
  if (!modelForRequest) { toast('请先填写语言模型 ID'); llmGoSettings(); return; }

  llmNotice('');
  const userMsg = { role: 'user', content: text, ts: Date.now() };
  if (pending.length) userMsg.images = pending.map(function (im) { return { id: im.id, name: im.name, width: im.width, height: im.height, mime: im.mime }; });
  LLM_STATE.messages.push(userMsg);
  LLM_STATE.pendingImages = []; llmRenderPendingImages();
  LLM_STATE.messages = LLM_STATE.messages.slice(-LLM_SESSION_MESSAGE_LIMIT);
  llmSaveMessages();
  if (input) { input.value = ''; llmAutoGrow(); }
  LLM_STATE.generating = true;
  LLM_STATE.reverseRunning = false;
  LLM_STATE.streamingText = '';
  LLM_STATE.abortCtrl = new AbortController();
  llmUpdateSendButton();
  llmUpdateHeader();
  llmUpdatePageStatus();
  llmRenderMessages();
  llmScrollBottom();

  // 人物卡与自定义预注入互斥；普通聊天不附加默认指令。
  const outbound = [];
  const systemParts = [];
  const activeCard = llmActiveCard();
  if (activeCard) {
    systemParts.push(llmBuildCharacterSystemPrompt(activeCard));
  } else if (LLM_STATE.injectEnabled && LLM_STATE.injectText.trim()) {
    systemParts.push(LLM_STATE.injectText.trim());
  }
  // 本地 Skill 是用户自行创建或导入的提示词方法，在提示词模式与人物卡模式均生效。
  const skillsPrompt = llmBuildSkillsPrompt();
  if (skillsPrompt) systemParts.push(skillsPrompt);
  const builtinPrompt = llmBuildBuiltinSkillsPrompt(false);
  if (builtinPrompt) systemParts.push(builtinPrompt);
  if (!activeCard && LLM_STATE.activeMode === LLM_PROMPT_MODE) {
    const visualReference = Worldbooks.reference(text);
    if (visualReference) systemParts.push(visualReference);
  }
  if (systemParts.length) {
    outbound.push({ role: 'system', content: systemParts.join('\n\n———\n\n') });
  }
  const payload = { model: modelForRequest, messages: outbound, stream: !!LLM_STATE.streamEnabled };
  let visionRequest = false;
  try {
    for (const m of LLM_STATE.messages.slice(-25)) {
      if (m.role === 'user' && Array.isArray(m.images) && m.images.length) {
        const parts = [];
        if (String(m.content || '').trim()) parts.push({ type: 'text', text: m.content });
        let attachedImages = 0;
        for (const im of m.images) {
          const dataUrl = await llmLoadChatImageData(im.id);
          if (dataUrl) {
            parts.push({ type: 'image_url', image_url: { url: dataUrl } });
            attachedImages++;
          }
        }
        if (attachedImages) {
          visionRequest = true;
          outbound.push({ role: m.role, content: parts });
        } else if (m === userMsg) {
          throw llmMakeError('刚添加的图片暂时无法读取，请重新选择后再发送', 'local');
        } else {
          // An expired attachment from an older turn must not poison every
          // future request. Retain any text and leave a clear context marker
          // when the old turn consisted only of an image.
          outbound.push({
            role: m.role,
            content: String(m.content || '').trim() || '【此前消息的图片附件已不可读取】',
          });
        }
      } else {
        outbound.push({ role: m.role, content: m.content });
      }
    }
    if (!visionRequest && LLM_STATE.model) payload.model = LLM_STATE.model;
    payload.messages = outbound;
    const normalizeUsage = function (raw) {
      return raw && typeof raw === 'object' ? {
        prompt_tokens: Number(raw.prompt_tokens) || 0,
        completion_tokens: Number(raw.completion_tokens) || 0,
        total_tokens: Number(raw.total_tokens) || 0,
      } : null;
    };
    let content = '';
    let usage = null;
    let responseModel = payload.model;
    let completion;
    const requestOptions = {
      method: 'POST',
      headers: llmAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
      timeoutMs: 180000,
      signal: LLM_STATE.abortCtrl.signal,
      controller: LLM_STATE.abortCtrl,
    };
    if (payload.stream) {
      const streamed = await llmStreamChat(LLM_STATE.baseUrl + '/chat/completions', requestOptions, llmUpdateStreamingBubble);
      content = String(streamed.content || '').trim();
      if (!content) throw llmMakeError('语言模型流式响应结束，但没有返回可用文本', 'protocol');
      usage = normalizeUsage(streamed.usage);
      responseModel = streamed.model || payload.model;
      completion = {partial:streamed.partial, finishReason:streamed.finishReason};
    } else {
      const result = await llmHttp(LLM_STATE.baseUrl + '/chat/completions', requestOptions);
      content = llmExtractContent(result.data);
      usage = normalizeUsage(result.data && result.data.usage);
      responseModel = result.data && result.data.model || payload.model;
      completion = llmFinishState(result.data?.choices?.[0]?.finish_reason, true);
    }
    LLM_STATE.messages.push({
      role: 'assistant',
      content: content,
      ts: Date.now(),
      model: responseModel,
      usage: usage,
      ...completion,
    });
    llmSaveMessages();
    if (completion.partial) llmNotice(llmPartialLabel(completion.finishReason) + ' · 已保留当前文字，可复制或续写。', 'warn');
    LLM_STATE.health = 'ok';
    LLM_STATE.error = '';
    setTimeout(function () { llmRefreshQuota({ silent: true }); }, 250);
  } catch (e) {
    const partial = payload.stream && LLM_STATE.streamingText.trim();
    if (partial) {
      const reason = ['cancelled','timeout','network'].includes(e?.kind) ? e.kind : 'interrupted';
      LLM_STATE.messages.push({
        role:'assistant', content:partial, ts:Date.now(), model:payload.model, usage:null,
        partial:true, finishReason:reason,
      });
      llmSaveMessages();
      LLM_STATE.error = reason === 'cancelled' ? '' : (e?.message || '流式接收中断');
      llmNotice(llmPartialLabel(reason) + ' · 已保留 ' + partial.length + ' 字，可复制或续写。', 'warn');
    } else if (e?.kind === 'cancelled') {
      llmNotice('已取消等待。服务端可能仍在处理该请求；用户消息已保留。', 'warn');
    } else {
      let msg = e && e.message ? e.message : '语言模型请求失败';
      if (visionRequest && e && e.kind === 'http' && /image_url|multimodal|vision|图片|多模态|image/i.test(msg)) msg += '；当前模型可能不支持图片输入，请在设置里指定支持视觉的模型 ID';
      llmNotice('上一条请求失败：' + msg, 'error');
      if (e && e.kind === 'auth') LLM_STATE.health = 'error';
      LLM_STATE.error = msg;
      toast('语言模型：' + msg, 4500);
    }
  } finally {
    LLM_STATE.generating = false;
    LLM_STATE.reverseRunning = false;
    LLM_STATE.abortCtrl = null;
    LLM_STATE.streamingText = '';
    llmUpdateSendButton();
    llmUpdateHeader();
    llmUpdateSettingsIndicators();
    llmRenderMessages();
    llmFollowIfPinned();
  }
}

/* ============================================================
   聊天图片、内置 Skill 图片工作台与看图反推
   ============================================================ */
function llmReadFileAsDataUrl(file) {
  return new Promise(function (resolve, reject) { const r = new FileReader(); r.onload = function () { resolve(String(r.result || '')); }; r.onerror = function () { reject(new Error('读取图片失败')); }; r.readAsDataURL(file); });
}
function llmImageFileType(file) {
  const declared = String(file && file.type || '').toLowerCase().trim();
  if (/^image\//.test(declared)) return declared;
  // Android 的系统图库在部分 WebView 版本会返回空 MIME 或
  // application/octet-stream；此时用文件名补足类型，后面仍会实际解码。
  const name = String(file && file.name || '').toLowerCase();
  const match = name.match(/\.([a-z0-9]+)$/);
  const ext = match ? match[1] : '';
  const map = { jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', webp:'image/webp',
    gif:'image/gif', bmp:'image/bmp', avif:'image/avif', heic:'image/heic', heif:'image/heif' };
  if (map[ext]) return map[ext];
  // MIME 明确是其它类型时直接拒绝；空值和通用二进制类型交给图片解码流程判断。
  if (declared && declared !== 'application/octet-stream' && declared !== 'binary/octet-stream') return null;
  return '';
}
function llmPrepareImageDataUrl(dataUrl, maxSide, quality) {
  return new Promise(function (resolve, reject) {
    const img = new Image();
    img.onload = function () {
      let w = img.naturalWidth, h = img.naturalHeight;
      const scale = Math.min(1, maxSide / Math.max(w, h)); const cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
      const canvas = document.createElement('canvas'); canvas.width = cw; canvas.height = ch; const ctx = canvas.getContext('2d');
      if (!ctx) { reject(new Error('当前设备无法处理这张图片')); return; }
      ctx.drawImage(img, 0, 0, cw, ch);
      try { resolve({ dataUrl: canvas.toDataURL('image/jpeg', quality || 0.88), width: cw, height: ch, mime: 'image/jpeg' }); } catch (e) { reject(new Error('图片压缩失败')); }
    };
    img.onerror = function () { reject(new Error('无法解码这张图片，请换成 JPG / PNG / WebP')); }; img.src = dataUrl;
  });
}
async function llmCacheChatImage(id, dataUrl) {
  if (window.DeskMedia && !window.AndroidBridge) {
    try {
      await window.DeskMedia.put('chat', id, dataUrl);
      return await window.DeskMedia.getUrl('chat', id);
    } catch (e) {
      console.warn('未能写入聊天图片', e);
      toast('图片仅在本次运行中可用，请检查本机存储空间', 4000);
    }
  }
  LLM_EPHEMERAL_IMAGES[id] = dataUrl;
  try { if (window.AndroidBridge && typeof window.AndroidBridge.cacheChatImage === 'function') { window.AndroidBridge.cacheChatImage(dataUrl, String(id)); return window.AndroidBridge.getCachedChatImageUrl(id) || ''; } } catch (e) { console.warn('聊天图片缓存不可用', e); }
  return '';
}
async function llmLoadChatImageData(id) {
  if (LLM_EPHEMERAL_IMAGES[id]) return LLM_EPHEMERAL_IMAGES[id];
  if (window.DeskMedia && !window.AndroidBridge) {
    try { return await window.DeskMedia.getDataUrl('chat', id); } catch (e) { return ''; }
  }
  try { if (window.AndroidBridge && typeof window.AndroidBridge.loadChatImageData === 'function') { const stored = window.AndroidBridge.loadChatImageData(String(id)); if (stored) { LLM_EPHEMERAL_IMAGES[id] = stored; return stored; } } } catch (e) { }
  return '';
}
function llmChatImageShowUrl(id) {
  if (LLM_EPHEMERAL_IMAGES[id]) return LLM_EPHEMERAL_IMAGES[id];
  if (window.DeskMedia && !window.AndroidBridge) return window.DeskMedia.peekUrl('chat', id);
  try { if (window.AndroidBridge && typeof window.AndroidBridge.getCachedChatImageUrl === 'function') return window.AndroidBridge.getCachedChatImageUrl(String(id)) || ''; } catch (e) { }
  return '';
}
async function llmChatImageUrl(id) {
  const cached = llmChatImageShowUrl(id);
  if (cached || !window.DeskMedia) return cached;
  try { return await window.DeskMedia.getUrl('chat', id); } catch (e) { return ''; }
}
function llmPruneChatImages(committed) {
  if (!committed || LLM_STATE.preparingImages || LLM_STATE.sessionSaveWarningShown) return;
  try {
    const active = new Set();
    function add(images) {
      for (const image of images || []) if (image?.id) active.add(image.id);
    }
    for (const mode of Object.values(committed.modes)) {
      for (const session of mode.sessions) {
        for (const message of session.messages) add(message.images);
      }
    }
    add(LLM_STATE.pendingImages);
    for (const id of Object.keys(LLM_EPHEMERAL_IMAGES)) if (!active.has(id)) delete LLM_EPHEMERAL_IMAGES[id];
    if (typeof window.AndroidBridge?.pruneChatImages === 'function') {
      window.AndroidBridge.pruneChatImages(JSON.stringify([...active]));
    } else if (window.DeskMedia) {
      window.DeskMedia.prune('chat', [...active]).catch(e => console.warn('清理聊天图片失败', e));
    }
  } catch (e) { console.warn('清理聊天图片失败', e); }
}
function llmPickChatImage() {
  if (LLM_STATE.generating) { toast('等当前回复完成后再添加图片'); return; }
  if ((LLM_STATE.pendingImages || []).length >= LLM_ATTACHMENT_LIMIT) { toast('每条消息最多添加 ' + LLM_ATTACHMENT_LIMIT + ' 张图片', 2200); return; }
  const input = $('llmChatImageInput'); if (input) { input.value = ''; input.click(); }
}
async function llmPickChatImageChange(input) {
  if (!input || !input.files || !input.files.length || LLM_STATE.preparingImages) return;
  const files = Array.from(input.files).slice(0, Math.max(0, LLM_ATTACHMENT_LIMIT - (LLM_STATE.pendingImages || []).length));
  if (files.length < input.files.length) toast('每条消息最多添加 ' + LLM_ATTACHMENT_LIMIT + ' 张图片');
  LLM_STATE.preparingImages = true;
  llmUpdateSendButton();
  try {
    for (const file of files) {
      const type = llmImageFileType(file);
      if (type === null) { toast('请选择图片文件'); continue; }
      if (file.size > LLM_ATTACHMENT_MAX_BYTES) { toast('单张图片不能超过 12 MB，请先裁剪或压缩', 2600); continue; }
      try {
        const raw = await llmReadFileAsDataUrl(file);
        const source = type ? raw.replace(/^data:[^;,]*/, 'data:' + type) : raw;
        const prepared = await llmPrepareImageDataUrl(source, 1600, 0.88);
        const id = llmMakeLocalId('im');
        await llmCacheChatImage(id, prepared.dataUrl);
        LLM_STATE.pendingImages.push({ id: id, name: String(file.name || '参考图').slice(0, 80), width: prepared.width, height: prepared.height, mime: prepared.mime });
        llmRenderPendingImages();
      } catch (e) { toast(e.message || '这张图片处理失败', 2800); }
    }
  } finally {
    LLM_STATE.preparingImages = false;
    llmUpdateSendButton();
  }
}
function llmRemovePendingImage(id) {
  LLM_STATE.pendingImages = (LLM_STATE.pendingImages || []).filter(function (im) { return im.id !== id; });
  delete LLM_EPHEMERAL_IMAGES[id];
  if (window.DeskMedia) window.DeskMedia.remove('chat', id).catch(function (e) { console.warn('移除附件失败', e); });
  llmRenderPendingImages(); llmUpdateSendButton();
}
function llmRenderPendingImages() {
  const box = $('llmPendingImages'); if (!box) return; box.innerHTML = ''; const items = LLM_STATE.pendingImages || []; box.style.display = items.length ? 'flex' : 'none';
  items.forEach(function (im) { const chip = document.createElement('div'); chip.className = 'llm-pending-item'; const img = document.createElement('img'); img.src = llmChatImageShowUrl(im.id) || ''; img.alt = im.name || '待发送图片'; const rm = document.createElement('button'); rm.type = 'button'; rm.textContent = '×'; rm.setAttribute('aria-label', '移除 ' + im.name); rm.onclick = function () { llmRemovePendingImage(im.id); }; chip.appendChild(img); chip.appendChild(rm); box.appendChild(chip); });
}
async function llmDeleteChatImage(msg, im) {
  if (LLM_STATE.generating) { toast('等当前回复完成后再删除图片'); return; }
  const ok = await uiConfirm('只删除这张聊天图片，保留对话文字和原文件。', {
    title:'删除这张图片？', confirmText:'删除图片', cancelText:'保留', danger:true,
  });
  const index = LLM_STATE.messages.indexOf(msg);
  if (!ok || index < 0 || LLM_STATE.generating || !msg.images.includes(im)) return;
  const remaining = msg.images.filter(item => item !== im);
  // Replace the message object so the renderer refreshes this one row only.
  LLM_STATE.messages[index] = Object.assign({}, msg, {
    images:remaining, content:msg.content || (remaining.length ? '' : '（图片已删除）')
  });
  if (!llmPersistCurrentSession()) { LLM_STATE.messages[index] = msg; return; }
  llmCloseImageViewer();
  llmRenderMessages();
  toast('已删除聊天图片');
}
async function llmOpenImageViewer(msg, im) {
  const layer = $('llmImageViewer');
  const url = await llmChatImageUrl(im.id);
  if (!layer || !url || !LLM_STATE.messages.includes(msg)) return;
  const name = im.name || '聊天图片';
  const img = $('llmImageViewerImg');
  img.src = url; img.alt = name;
  const title = $('llmImageViewerName');
  title.textContent = name;
  if (window.DeskMedia) {
    let save = $('llmImageDownload'), remove = $('llmImageDelete');
    if (!save) {
      title.style.cssText = 'margin-right:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
      save = document.createElement('button'); save.id = 'llmImageDownload'; save.textContent = '下载';
      remove = document.createElement('button'); remove.id = 'llmImageDelete'; remove.textContent = '删除';
      for (const button of [save, remove]) {
        button.type = 'button';
        button.style.cssText = 'width:auto;flex:none;padding:0 14px;font-size:13px;cursor:pointer';
      }
      title.after(save, remove);
    }
    save.onclick = function () {
      const a = document.createElement('a');
      a.href = url;
      a.download = name.replace(/\.[^.]+$/, '') + apiFileExtension(im.mime);
      document.body.appendChild(a); a.click(); a.remove();
    };
    remove.onclick = function () { llmDeleteChatImage(msg, im); };
  }
  layer.classList.add('show'); layer.setAttribute('aria-hidden', 'false');
}
function llmCloseImageViewer() { const layer = $('llmImageViewer'); if (!layer) return; layer.classList.remove('show'); layer.setAttribute('aria-hidden', 'true'); const img = $('llmImageViewerImg'); if (img) img.removeAttribute('src'); }

async function llmReverseImageFromMessage(idx) {
  if (LLM_STATE.generating) { toast('等当前回复完成后再反推', 1900); return; }
  const msg = LLM_STATE.messages[idx]; if (!msg || msg.role !== 'user' || !Array.isArray(msg.images) || !msg.images.length) { toast('这条消息没有可反推的图片'); return; }
  if (!LLM_STATE.key) { toast('请先在设置里填写支持视觉的语言模型 API Key', 3000); llmGoSettings(); return; }
  const model = LLM_STATE.visionModel || LLM_STATE.model; if (!model) { toast('请先填写支持图片输入的语言模型 ID'); llmGoSettings(); return; }
  llmNotice(''); LLM_STATE.generating = true; LLM_STATE.reverseRunning = false; LLM_STATE.streamingText = ''; LLM_STATE.abortCtrl = new AbortController();
  llmUpdateSendButton(); llmUpdateHeader(); llmUpdatePageStatus(); llmRenderMessages(); llmScrollBottom();
  try {
    const parts = [{ type: 'text', text: '请按本次已附的内置反推方法和画风串方法，分析我主动提供的参考图：给出 NovelAI V5 正向提示词、有把握度与可见依据的画师串候选，以及独立的可复制画师串。只分析当前图，不自动试绘、不调用绘图接口、不声称查过名册或知道原作者。按 system 中的 Markdown 标题与边界输出。' }]; let appended = 0;
    for (const im of msg.images) { const dataUrl = await llmLoadChatImageData(im.id); if (dataUrl) { parts.push({ type: 'image_url', image_url: { url: dataUrl } }); appended++; } }
    if (!appended) throw llmMakeError('图片缓存已失效，无法反推；请重新发送图片', 'local');
    const payload = { model: model, messages: [ { role: 'system', content: llmBuildBuiltinSkillsPrompt(true) }, { role: 'user', content: parts } ], stream: false };
    const result = await llmHttp(LLM_STATE.baseUrl + '/chat/completions', { method: 'POST', headers: llmAuthHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(payload), timeoutMs: 240000, signal: LLM_STATE.abortCtrl.signal });
    const content = llmExtractContent(result.data); if (!content) throw llmMakeError('反推没有返回可用文本', 'protocol');
    LLM_STATE.messages.push({ role: 'assistant', content: content, ts: Date.now(), model: (result.data && result.data.model) || model, usage: result.data && result.data.usage, reverseResult: true });
    LLM_STATE.messages = LLM_STATE.messages.slice(-LLM_SESSION_MESSAGE_LIMIT); llmSaveMessages(); LLM_STATE.health = 'ok'; LLM_STATE.error = ''; toast('反推完成：可填入正向提示词，也可查看画师串候选', 2800); setTimeout(function () { llmRefreshQuota({ silent: true }); }, 250);
  } catch (e) {
    if (e && e.kind === 'cancelled') llmNotice('已取消反推。', 'warn');
    else { const m = e && e.message ? e.message : '反推失败'; llmNotice('反推失败：' + m + '。需要支持 image_url 的视觉 / 多模态模型。', 'error'); toast('反推：' + m, 5000); }
  } finally { LLM_STATE.generating = false; LLM_STATE.abortCtrl = null; llmUpdateSendButton(); llmUpdateHeader(); llmUpdateSettingsIndicators(); llmRenderMessages(); llmFollowIfPinned(); }
}

/* ============================================================
   复制与发送到绘图
   ============================================================ */

async function llmCopyText(text) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) { }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return !!ok;
  } catch (e2) { return false; }
}

async function llmCopyMessage(idx) {
  const msg = LLM_STATE.messages[idx];
  if (!msg) { toast('找不到这条消息'); return; }
  const ok = await llmCopyText(msg.content);
  toast(ok ? '已复制到剪贴板' : '复制失败，请长按文本手动复制', 2000);
}

function llmExtractPrompt(content) {
  const text = String(content || '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';
  // 优先找代码块，并优先选择前面出现「英文 / English」的代码块。
  const blocks = [];
  const re = /\x60{3}([^\n\x60]*)\n?([\s\S]*?)\x60{3}/g;
  let m;
  while ((m = re.exec(text))) {
    const before = text.slice(Math.max(0, m.index - 140), m.index);
    const body = (m[2] || '').trim();
    if (body) blocks.push({ body: body, positive: /(?:^|\n)\s*(?:#{1,6}\s*)?正向提示词\s*(?:\n|$)/.test(before), english: /英文|english/i.test(before + ' ' + (m[1] || '')) });
  }
  const positiveBlock = blocks.find(function (b) { return b.positive; });
  if (positiveBlock) return positiveBlock.body;
  const enBlock = blocks.find(function (b) { return b.english; });
  if (enBlock) return enBlock.body;
  if (blocks.length) return blocks[blocks.length - 1].body;

  // 没有代码块时，尝试截取「英文提示词」标题下的正文。
  const lines = text.split('\n');
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(?:#{1,6}\s*)?(?:\*\*)?\s*(?:英文(?:版|提示词)?|english(?:\s+prompt)?)/i.test(lines[i])) {
      start = i + 1;
    }
  }
  if (start >= 0 && start < lines.length) {
    const picked = [];
    for (let i = start; i < lines.length; i++) {
      if (/^\s*(?:#{1,6}\s*)?(?:\*\*)?\s*(?:避坑|注意|建议|tips?|notes?|negative|中文)/i.test(lines[i])) break;
      picked.push(lines[i]);
    }
    const body = picked.join('\n').replace(/^[\s:：*-]+/, '').trim();
    if (body.length >= 8) return body;
  }
  return text.slice(0, 8000);
}

function llmExtractArtistString(content) {
  const text = String(content || '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';
  const lines = text.split('\n');
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^[ \t]{0,3}#{1,6}[ \t]*可直接复制的画师串(?:[ \t].*|[ \t]*[:：][^\n]*|[ \t]*)$/.test(lines[i])) { start = i + 1; break; }
  }
  if (start < 0) return '';
  let end = lines.length;
  for (let i = start; i < lines.length; i++) {
    if (/^[ \t]{0,3}#{1,6}[ \t]+\S/.test(lines[i])) { end = i; break; }
  }
  const section = lines.slice(start, end).join('\n').trim();
  const blocks = [];
  const re = /`{3}([^\n`]*)\n?([\s\S]*?)`{3}/g;
  let m;
  while ((m = re.exec(section))) { const body = (m[2] || '').trim(); if (body) blocks.push(body); }
  if (blocks.length) return blocks[0];
  // An explanation without a named string is not copyable artist syntax.
  if (!/artist:|\b(?:flat color|soft shading|cel shading|thin lineart|thick lineart|painterly|watercolor|brushstrokes?|ink lines?)\b/i.test(section)) return '';
  return section.replace(/^\s*(?:[-*]|\d+[.、)])\s+/, '').split(/\n\s*\n/)[0].trim();
}

async function llmCopyArtistString(idx) {
  const msg = LLM_STATE.messages[idx];
  if (!msg || msg.role !== 'assistant') return;
  const artist = llmExtractArtistString(msg.content);
  if (!artist) { toast('这条回复没有可直接复制的画师串，请查看候选和不确定项'); return; }
  const ok = await llmCopyText(artist);
  toast(ok ? '已复制画师串，可在生成区单独使用或按需附到正向提示词末尾' : '复制失败，请长按文本手动复制', 2800);
}

function llmUseAsPrompt(idx) {
  const msg = LLM_STATE.messages[idx];
  if (!msg || msg.role !== 'assistant') return;
  const prompt = llmExtractPrompt(msg.content);
  if (!prompt) { toast('这条回复没有可填入的文本'); return; }
  const box = getActiveTextBox(false);
  if (!box) return;
  box.value = prompt;
  if (typeof updateCounts === 'function') updateCounts();
  if (typeof clearActiveTags === 'function') clearActiveTags(box.id);
  if (typeof refreshTagHighlight === 'function') refreshTagHighlight();
  showPage('draw');
  revealDrawEditor();
  toast(S.isDual ? '已填入当前编辑区域' : '已填入正向提示词', 1800);
}
