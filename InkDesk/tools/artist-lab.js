/* ============================================================
   ComfyDraw · 画师试验台（离线目录 + 独立出图）
   - Own selection, body, model, request, preview and abort controller.
   - Only an explicit import changes the main drawing prompt. History is independent.
   ============================================================ */
(function () {
  'use strict';
  var KEY = 'comfydraw_artist_lab_v1';
  var DEFAULT_BODY = '1girl, solo, looking at viewer, upper body, detailed background';
  var PAGE_SIZE = 72;
  var E = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]; }); };
  var A = { ready:false, records:[], total:0, filter:'all', nsfwFilter:'all', nsfwReady:false, nsfwSummary:null, minCount:0, maxCount:0, pixivSummary:null, favorites:[], favoriteLookup:Object.create(null), query:'', limit:PAGE_SIZE, ctxOpen:true, weightsExpanded:false, optionSig:'', model:'', w:1216, h:832, body:DEFAULT_BODY, neg:'', weights:[], presets:[], presetCategoryFilter:'', history:[], generating:false, abort:null, saveSeq:0, cancelReason:'', result:null, runSeq:0, saveBlobUrl:'', renderedBody:null };

  function readState() {
    var saved = {};
    try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { saved = {}; }
    A.ctxOpen = saved.ctxOpen !== false;
    A.weightsExpanded = saved.weightsExpanded === true;
    var minCount = Number(saved.minCount);
    var maxCount = Number(saved.maxCount);
    A.minCount = Number.isFinite(minCount) && minCount >= 0 ? Math.floor(minCount) : 0;
    A.maxCount = Number.isFinite(maxCount) && maxCount > 0 ? Math.floor(maxCount) : 0;
    if (A.maxCount && A.maxCount < A.minCount) A.maxCount = 0;
    A.nsfwFilter = ['all', 'main', 'has', 'none', 'sensitive', 'unknown'].indexOf(saved.nsfwFilter) >= 0 ? saved.nsfwFilter : 'all';
    A.notes = Object.create(null);
    for (var [name, note] of Object.entries(saved.notes || {})) {
      if (typeof note === 'string' && note.trim()) A.notes[name] = note.slice(0, 64);
    }
    var seenFavorites = Object.create(null);
    (Array.isArray(saved.favorites) ? saved.favorites : []).forEach(function (name) {
      if (typeof name !== 'string' || !name || seenFavorites[name]) return;
      seenFavorites[name] = true;
      A.favorites.push(name);
      A.favoriteLookup[name] = true;
    });
    A.model = typeof saved.model === 'string' ? saved.model : '';
    A.w = [832, 1024, 1216, 1472].indexOf(Number(saved.w)) >= 0 ? Number(saved.w) : 1216;
    A.h = [832, 1024, 1216, 1472].indexOf(Number(saved.h)) >= 0 ? Number(saved.h) : 832;
    A.body = typeof saved.body === 'string' ? saved.body : DEFAULT_BODY;
    A.neg = typeof saved.neg === 'string' ? saved.neg : '';
    A.presets = Array.isArray(saved.presets) ? saved.presets.filter(function (it) {
      return it && typeof it.name === 'string' && it.name.trim() && Array.isArray(it.weights);
    }).map(function (it) {
      return { id:typeof it.id === 'string' ? it.id : newKey(), name:it.name.trim().slice(0, 32), category:typeof it.category === 'string' ? it.category.trim().slice(0, 24) : '', weights:it.weights.filter(function (w) { return w && typeof w.name === 'string' && w.name; }).map(function (w) { return {name:w.name, weight:Math.round(Math.max(.1, Math.min(2, Number(w.weight) || 1)) * 20) / 20}; }) };
    }) : [];
    A.presetCategoryFilter = typeof saved.presetCategoryFilter === 'string' ? saved.presetCategoryFilter : '';
    A.history = readLabHistory();
    var seen = Object.create(null);
    (Array.isArray(saved.weights) ? saved.weights : []).forEach(function (it) {
      if (!it || typeof it.name !== 'string' || !it.name || seen[it.name]) return;
      seen[it.name] = true;
      var w = Number(it.weight);
      A.weights.push({ name:it.name, weight:Number.isFinite(w) ? Math.round(Math.max(0.1, Math.min(2, w)) * 20) / 20 : 1 });
    });
    if (A.weights.length <= 3) A.weightsExpanded = false;
  }
  function persist() {
    try {
      localStorage.setItem(KEY, JSON.stringify({v:4, ctxOpen:A.ctxOpen, weightsExpanded:A.weightsExpanded, minCount:A.minCount, maxCount:A.maxCount, nsfwFilter:A.nsfwFilter, favorites:A.favorites, notes:A.notes, model:A.model, w:A.w, h:A.h, body:A.body, neg:A.neg, weights:A.weights, presets:A.presets, presetCategoryFilter:A.presetCategoryFilter}));
      return true;
    } catch (e) { toast('本机存储空间不足，试验台设置未能保存'); return false; }
  }
  var historyVisible = 3, renderedHistory = null;
  function artistHistoryBridge() {
    var b = window.AndroidBridge;
    return b && typeof b.cacheArtistLabImage === 'function' && typeof b.getArtistLabImageUrl === 'function' &&
      typeof b.removeArtistLabImage === 'function' ? b : null;
  }
  function readLabHistory() {
    var bridge = artistHistoryBridge();
    try {
      var json = bridge && typeof bridge.loadArtistLabHistory === 'function' ? bridge.loadArtistLabHistory() : '';
      var items = JSON.parse(json || localStorage.getItem(KEY + '_history') || '[]');
      if (!Array.isArray(items)) return [];
      return items.filter(function (it) {
        return it && (typeof it.filename === 'string' && it.filename || /^data:image\//i.test(it.dataUrl || ''));
      });
    } catch (e) { console.warn('读取试画历史失败', e); return []; }
  }
  // Write the new index before discarding any image. A storage error must not evict other trials.
  function persistLabHistory(items) {
    var bridge = artistHistoryBridge();
    try {
      var json = JSON.stringify(items);
      if (bridge && typeof bridge.saveArtistLabHistory === 'function') {
        if (!bridge.saveArtistLabHistory(json)) return false;
      } else {
        localStorage.setItem(KEY + '_history', json);
      }
      A.history = items;
      return true;
    } catch (e) { console.warn('保存试画历史失败', e); return false; }
  }
  async function removeNativeArtistHistory(item) {
    var bridge = artistHistoryBridge();
    if (!item.filename) return true;
    try {
      if (bridge) return !!bridge.removeArtistLabImage(item.filename);
      if (window.DeskMedia) return await window.DeskMedia.remove('artist', item.filename);
      return true;
    } catch (e) { return false; }
  }
  function artistHistoryImage(item) {
    if (item.dataUrl) return item.dataUrl;
    var bridge = artistHistoryBridge();
    try {
      if (bridge && item.filename) return String(bridge.getArtistLabImageUrl(item.filename) || '');
      if (window.DeskMedia && item.filename) return window.DeskMedia.peekUrl('artist', item.filename) || '';
    } catch (e) { return ''; }
    return '';
  }
  async function migrateArtistHistory() {
    if (!window.DeskMedia || artistHistoryBridge()) return;
    var changed = false;
    for (var item of A.history) {
      try {
        if (item.dataUrl && /^data:image\//i.test(item.dataUrl)) {
          if (!A.history.includes(item)) break;
          if (!item.filename) item.filename = 'artist_' + String(item.id || newKey()) + apiFileExtension(item.mime || 'image/png');
          await window.DeskMedia.put('artist', item.filename, item.dataUrl);
          if (!A.history.includes(item)) { await removeNativeArtistHistory(item); break; }
          delete item.dataUrl;
          changed = true;
        }
      } catch (e) { console.warn('恢复试画历史图片失败', item.filename, e); }
    }
    if (changed) persistLabHistory(A.history);
  }
  async function artistHistoryUrl(item) {
    var url = artistHistoryImage(item);
    if (url || !window.DeskMedia || !item.filename) return url;
    try { return await window.DeskMedia.getUrl('artist', item.filename); }
    catch (e) { return ''; }
  }
  async function loadArtistThumbnail(img, item) {
    var url = await artistHistoryUrl(item);
    if (url && img.isConnected) img.src = url;
  }
  function copyWeights(weights) {
    return weights.map(function (w) { return { name:w.name, weight:w.weight }; });
  }
  function labDialog(title, content) {
    var panel = document.createElement('dialog');
    panel.className = 'al-dialog';
    panel.setAttribute('aria-label', title);
    panel.innerHTML = '<header><strong></strong><button type="button" class="al-close">关闭</button></header>' + content;
    panel.querySelector('strong').textContent = title;
    panel.querySelector('.al-close').onclick = function () { panel.close(); };
    panel.addEventListener('close', function () { panel.remove(); });
    panel.addEventListener('click', function (e) {
      if (e.target !== panel) return;
      var rect = panel.getBoundingClientRect();
      if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) panel.close();
    });
    document.body.appendChild(panel);
    panel.showModal();
    return panel;
  }
  function editWeights() {
    var panel = labDialog('调整权重', '<div class="al-weight-panel"></div>');
    var nodes = [E('alWeightsEmpty'), E('alWeights'), E('alWeightsMore')];
    var parent = nodes[0].parentElement, after = nodes[2].nextSibling;
    var page = E('page-artists'), anchor = E('alBrowser');
    var before = anchor.getBoundingClientRect().top;
    // Reuse the actual controls, so touch scrolling keeps the same drag guard.
    panel.querySelector('.al-weight-panel').append(...nodes);
    panel.addEventListener('close', function () {
      for (var node of nodes) parent.insertBefore(node, after);
      page.scrollTop += anchor.getBoundingClientRect().top - before;
    });
  }
  function revealLabSection(id) {
    if (window.deskTools) {
      E(id).scrollIntoView({block:'nearest'});
      return;
    }
    // The pinned trial controls wrap on narrow screens. Leave room for their actual height.
    var bar = document.querySelector('#page-artists .al-runbar');
    var section = E(id);
    var page = E('page-artists');
    var target = page.scrollTop + section.getBoundingClientRect().top - bar.getBoundingClientRect().bottom - 10;
    if (Math.abs(target - page.scrollTop) < 2) return;
    var reduced = !StudioMotion.enabled();
    page.scrollTo({top:target, behavior:reduced || Math.abs(target - page.scrollTop) > page.clientHeight ? 'auto' : 'smooth'});
  }
  window.jumpLab = function (id) {
    if (id === 'alArtistHistoryCard') E(id).open = true;
    if (id === 'alBrowser' && !window.deskTools) E('alSearch').focus({preventScroll:true});
    revealLabSection(id);
  };
  async function previewHistory(item) {
    if (A.generating) { toast('试画完成后可切换历史图'); return; }
    var url = await artistHistoryUrl(item);
    if (A.generating || !A.history.includes(item)) return;
    var trial = Object.assign({}, item, {dataUrl:url});
    A.result = trial;
    function unavailable() {
      if (A.result !== trial) return;
      E('alPreviewImg').style.display = 'none';
      E('alSave').hidden = true;
      E('alOutputBadge').textContent = '图片不可用';
      setOutputStatus('未能读取历史图片，仍可恢复或导入提示词。', 'error');
    }
    showPreview(url, true);
    E('alOutputBadge').textContent = '历史图';
    E('alOutputMeta').textContent = item.model + ' · ' + item.w + ' × ' + item.h;
    if (url) {
      E('alPreviewImg').onerror = unavailable;
      setOutputStatus(item.negativeOmitted ? '未使用负向词 · 原输入：' + item.originalNeg : '正在查看历史图，当前编辑内容已保留。', 'ok');
    } else unavailable();
    revealLabSection('alOutput');
  }
  function renderLabHistory(retryFailed) {
    var box = E('alArtistHistory');
    var count = A.history.length;
    E('alHistoryCount').textContent = count + ' 张';
    refreshComparison();
    E('alClearHistory').hidden = !count;
    E('alHistoryMore').hidden = historyVisible >= count;
    E('alHistoryLess').hidden = historyVisible <= 3 || count <= 3;
    // The history index is replaced on write. On pagination retain decoded
    // thumbnails and avoid calling the Android file bridge for every old row.
    if (renderedHistory !== A.history) {
      box.textContent = '';
      renderedHistory = A.history;
    }
    if (!E('alArtistHistoryCard').open || !E('page-artists').classList.contains('active')) return;
    if (!count) { box.innerHTML = '<div class="al-history-empty">试画完成后自动保存在这里</div>'; return; }
    while (box.childElementCount > historyVisible) box.lastElementChild.remove();
    if (retryFailed) {
      box.querySelectorAll('img').forEach(function (img, index) {
        if (img.complete && !img.naturalWidth) {
          loadArtistThumbnail(img, A.history[index]);
        }
      });
    }
    var start = box.childElementCount;
    A.history.slice(start, historyVisible).forEach(function (item, i) {
      var card = document.createElement('button');
      card.type = 'button'; card.className = 'al-history-item';
      var date = new Date(item.at);
      function two(n) { return String(n).padStart(2, '0'); }
      var stamp = two(date.getMonth()+1) + '/' + two(date.getDate()) + ' ' + two(date.getHours()) + ':' + two(date.getMinutes());
      card.setAttribute('aria-label', '查看第 ' + (start+i+1) + ' 张试画 · ' + stamp);
      var img = document.createElement('img');
      img.loading = 'lazy'; img.decoding = 'async'; img.alt = '图片已失效';
      loadArtistThumbnail(img, item);
      var small = document.createElement('small'); small.textContent = stamp;
      card.appendChild(img); card.appendChild(small);
      card._trial = item;
      card.classList.toggle('is-a', compareA === item);
      card.addEventListener('click', function () { compareTrial(item); });
      box.appendChild(card);
    });
  }
  async function addLabHistory(result) {
    var item = Object.assign({}, result);
    var bridge = artistHistoryBridge();
    // Some providers return an expiring URL even when b64_json was requested.
    // Download it once without API credentials; never save a temporary URL as the history.
    if (/^https?:/i.test(item.dataUrl)) {
      var abort = new AbortController();
      var timer = setTimeout(function () { abort.abort(); }, 20000);
      try {
        var r = await fetch(item.dataUrl, {credentials:'omit', signal:abort.signal});
        if (!r.ok) return false;
        var blob = await r.blob();
        if (!blob.size || blob.size > 36000000) return false;
        var raw = await apiReadFileAsDataUrl(blob);
        var encoded = raw.slice(raw.indexOf(',') + 1);
        item.mime = detectApiImageMime(encoded);
        item.dataUrl = 'data:' + item.mime + ';base64,' + encoded;
      } catch (e) { return false; }
      finally { clearTimeout(timer); }
    }
    if (bridge) {
      item.filename = 'artist_' + newKey() + apiFileExtension(item.mime);
      try {
        if (!bridge.cacheArtistLabImage(item.dataUrl, item.filename)) return false;
      } catch (e) { return false; }
      delete item.dataUrl;
    } else if (window.DeskMedia) {
      item.filename = 'artist_' + newKey() + apiFileExtension(item.mime);
      try {
        if (!await window.DeskMedia.put('artist', item.filename, item.dataUrl)) return false;
      } catch (e) { console.warn('试画图片写入本机图片库失败', e); return false; }
      delete item.dataUrl;
    }
    if (!persistLabHistory([item].concat(A.history))) {
      await removeNativeArtistHistory(item);
      return false;
    }
    // Reuse the cached original when saving an expiring URL to the album later.
    if (item.filename) result.filename = item.filename;
    result.dataUrl = await artistHistoryUrl(item) || result.dataUrl;
    result.mime = item.mime;
    historyVisible = 3;
    renderLabHistory();
    return true;
  }
  async function clearLabHistory() {
    var previous = A.history;
    if (!persistLabHistory([])) { toast('无法更新历史记录，请检查本机存储'); return; }
    var failed = [];
    for (var i = 0; i < previous.length; i++) {
      if (!await removeNativeArtistHistory(previous[i])) failed.push(previous[i]);
    }
    if (failed.length) persistLabHistory(failed);
    if (A.result && previous.some(function (it) { return it.id === A.result.id; })) {
      A.result = null;
      E('alPreviewImg').removeAttribute('src');
      setOutputIdle(true);
    }
    historyVisible = 3;
    renderLabHistory();
    toast(failed.length ? '有 ' + failed.length + ' 张历史图未能删除' : '已清空试验台历史，相册图片保留');
  }
  function parsePayload() {
    if (A.ready) return true;
    var src = window.AL_DATA;
    if (!src || !src.meta || typeof src.payload !== 'string') return false;
    var data = src.meta, rows = src.payload.split('\n');
    if (!Array.isArray(data.groups) || !rows.length) return false;
    var nsfwMap = Object.create(null);
    var nsfwSrc = window.AL_NSFW_DATA;
    if (nsfwSrc && nsfwSrc.meta && typeof nsfwSrc.payload === 'string') {
      nsfwSrc.payload.split('\n').forEach(function (row) {
        var c = row.split('|');
        if (c.length < 4 || !c[0]) return;
        nsfwMap[c[0]] = { ratedCount:Number(c[1]) || 0, nsfwCount:Number(c[2]) || 0, sensitiveCount:Number(c[3]) || 0 };
      });
      A.nsfwReady = true;
      A.nsfwSummary = nsfwSrc.meta;
    }
    var pixivMap = Object.create(null);
    var pixivSrc = window.AL_PIXIV_UID_DATA;
    if (pixivSrc && pixivSrc.meta && typeof pixivSrc.payload === 'string') {
      pixivSrc.payload.split('\n').forEach(function (row) {
        var c = row.split('|');
        if (c.length === 2 && c[0] && /^\d{1,16}$/.test(c[1])) pixivMap[c[0]] = c[1];
      });
      A.pixivSummary = pixivSrc.meta;
    }
    A.records = rows.map(function (row, i) {
      var c = row.split('|');
      var rating = nsfwMap[c[0]] || { ratedCount:0, nsfwCount:0, sensitiveCount:0 };
      return { name:c[0], count:Number(c[1]) || 0, mask:Number(c[2]) || 0, pixivUid:pixivMap[c[0]] || '', ratedCount:rating.ratedCount, nsfwCount:rating.nsfwCount, sensitiveCount:rating.sensitiveCount, order:i };
    });
    // Rank once at load instead of copying and sorting up to 50k entries on every keystroke.
    A.records.sort(function (a, b) { return (b.count || 0) - (a.count || 0) || a.order - b.order; });
    A.total = A.records.length;
    A.ready = true;
    return true;
  }
  function weightValue(w) { return String(Math.round(w * 100) / 100); }
  function formatCount(n) {
    if (!n) return '';
    return n >= 10000 ? (n / 10000).toFixed(n >= 100000 ? 0 : 1).replace(/\.0$/, '') + '万' : String(n);
  }
  function countRangeText() {
    if (!A.minCount && !A.maxCount) return '不限作品数';
    if (!A.minCount) return '最多 ' + A.maxCount.toLocaleString('en-US') + ' 件';
    if (!A.maxCount) return A.minCount.toLocaleString('en-US') + '+ 件';
    return A.minCount.toLocaleString('en-US') + '–' + A.maxCount.toLocaleString('en-US') + ' 件';
  }
  function renderPostRange() {
    E('alMinCount').value = String(A.minCount);
    E('alMaxCount').value = A.maxCount ? String(A.maxCount) : '';
    E('alRangeValue').textContent = countRangeText();
    var presets = E('alRangePresets').querySelectorAll('[data-min-count]');
    for (var i = 0; i < presets.length; i++) {
      var button = presets[i];
      var active = Number(button.dataset.minCount) === A.minCount && Number(button.dataset.maxCount) === A.maxCount;
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }
  function setPostRange(min, max, edited) {
    min = Number.isFinite(Number(min)) ? Math.max(0, Math.floor(Number(min))) : 0;
    max = Number.isFinite(Number(max)) ? Math.max(0, Math.floor(Number(max))) : 0;
    if (max && max < min) { if (edited === 'max') min = max; else max = min; }
    A.minCount = min; A.maxCount = max;
    A.limit = PAGE_SIZE;
    persist(); renderPostRange(); renderArtists();
  }
  function prefixText(weights) {
    return (weights || A.weights).map(function (it) { return it.weight === 1 ? it.name : weightValue(it.weight) + '::' + it.name + '::'; }).join(', ');
  }
  function fullPrompt() { var p = prefixText(); return p ? (A.body.trim() ? p + ', ' + A.body.trim() : p) : A.body.trim(); }
  function renderPresets() {
    var select = E('alPresetSelect'); if (!select) return;
    E('alPresetCount').textContent = A.presets.length + ' 组';
    E('alPresetLibrary').hidden = !A.presets.length;
    var current = select.value;
    var categories = [];
    A.presets.forEach(function (item) { if (item.category && categories.indexOf(item.category) < 0) categories.push(item.category); });
    categories.sort(function (a, b) { return a.localeCompare(b, 'zh-CN'); });
    var filter = E('alPresetCategoryFilter');
    filter.innerHTML = '<option value="">全部分类</option>';
    categories.forEach(function (category) { var option = document.createElement('option'); option.value = category; option.textContent = category; filter.appendChild(option); });
    if (categories.indexOf(A.presetCategoryFilter) < 0) A.presetCategoryFilter = '';
    filter.value = A.presetCategoryFilter;
    var list = E('alPresetCategoryOptions'); list.innerHTML = '';
    categories.forEach(function (category) { var option = document.createElement('option'); option.value = category; list.appendChild(option); });
    select.innerHTML = '<option value="">选择组合预设</option>';
    A.presets.filter(function (item) { return !A.presetCategoryFilter || item.category === A.presetCategoryFilter; }).forEach(function (item) {
      var option = document.createElement('option'); option.value = item.id; option.textContent = (item.category ? '[' + item.category + '] ' : '') + item.name; select.appendChild(option);
    });
    if (A.presets.some(function (item) { return item.id === current && (!A.presetCategoryFilter || item.category === A.presetCategoryFilter); })) select.value = current;
    E('alDeletePreset').disabled = !select.value;
    E('alApplyPreset').disabled = !select.value;
  }
  function applyPreset(item) {
    if (!item) return;
    A.weights = copyWeights(item.weights);
    E('alPresetCategory').value = item.category;
    persist();
    renderWeights(); renderPrefix(); renderContext(); updateArtistRows();
    toast('已载入「' + item.name + '」画师串；当前主体提示词等设置已保留', 2000);
  }
  async function savePreset() {
    if (!A.weights.length) { toast('请先选择至少一位画师'); return; }
    var name = await uiPrompt('保存当前 ' + A.weights.length + ' 位画师的顺序和权重，不包含主体提示词。', '', {title:'保存画师串组合', confirmText:'保存', placeholder:'例如：柔和厚涂', maxLength:32});
    if (name == null) return;
    name = String(name).trim(); if (!name) { toast('名称不能为空'); return; }
    var category = String(E('alPresetCategory').value || '').trim().slice(0,24);
    var existing = A.presets.find(function (p) { return p.name.toLowerCase() === name.toLowerCase() && p.category.toLowerCase() === category.toLowerCase(); });
    if (existing) {
      var overwrite = await uiConfirm('将用当前画师串替换「' + (category ? category + ' · ' : '') + name + '」。', {title:'覆盖已有组合？', confirmText:'覆盖', cancelText:'返回', danger:true});
      if (!overwrite) return;
    }
    var item = {id:existing ? existing.id : newKey(), name:name.slice(0,32), category:category, weights:copyWeights(A.weights), at:Date.now()};
    var before = A.presets, previousFilter = A.presetCategoryFilter;
    A.presets = A.presets.filter(function (p) { return p.id !== item.id; });
    A.presets.unshift(item);
    A.presetCategoryFilter = category;
    if (!persist()) { A.presets = before; A.presetCategoryFilter = previousFilter; return; }
    renderPresets();
    E('alPresetCategory').value = category;
    E('alPresetSelect').value = item.id;
    E('alApplyPreset').disabled = false;
    E('alDeletePreset').disabled = false;
    toast((existing ? '已覆盖组合「' : '已保存组合「') + item.name + '」', 1800);
  }
  function deletePreset() {
    var select = E('alPresetSelect'); if (!select || !select.value) return;
    var item = A.presets.find(function (p) { return p.id === select.value; }); if (!item) return;
    uiConfirm('将删除「' + item.name + '」，当前画师串保留。', {title:'删除组合预设？', confirmText:'删除', cancelText:'保留', danger:true}).then(function (ok) {
      if (!ok) return;
      var before = A.presets;
      A.presets = before.filter(function (p) { return p.id !== item.id; });
      if (!persist()) { A.presets = before; return; }
      renderPresets();
      E('alPresetCategory').value = A.presetCategoryFilter;
      toast('已删除组合');
    });
  }
  function importTarget() {
    if (S.backend === 'studio') {
      return { label:'电脑工作流', pos:window.StudioLink?.promptBox(false), neg:window.StudioLink?.promptBox(true) };
    }
    if (window.NaiStudio?.isActive()) {
      return { label:'NAI Base', pos:E('naiBase'), neg:E('naiNegative'), nai:window.NaiStudio.snapshot() };
    }
    return S.isDual
      ? { label:'双人基础', pos:E('baseBox'), neg:E('dualNegBox'), dual:S.activeBoxId }
      : { label:'正向提示词', pos:E('posBox'), neg:E('negBox') };
  }
  function importToDraw(snapshot, localWorkflow) {
    var src = snapshot || A;
    var artists = prefixText(src.weights || []), prompt = snapshot ? snapshot.prompt : fullPrompt();
    var negative = (src.neg || '').trim();
    if (!prompt) { toast('请先选择画师或填写主体提示词'); return; }
    var target = localWorkflow ? window.deskTools.artistTarget : importTarget;
    var dst = target();
    if (!dst?.pos) { toast('请先选择带正向提示词的本机工作流'); return; }
    var old = { pos:dst.pos.value, neg:dst.neg?.value || '' };
    function read() { return { pos:dst.pos.value, neg:dst.neg?.value || '' }; }
    var panel = labDialog('导入 · ' + dst.label,
      '<div id="alImportMode" class="al-segments"><button data-mode="add">只加画师串</button><button data-mode="merge">合并主体</button><button data-mode="replace">替换主体</button></div>' +
      '<p class="al-import-note"></p><div class="al-paper" id="alImportPreview"></div>' +
      '<button type="button" class="al-primary" id="alApplyImport">确认导入</button>');
    var selected, next;
    function join(a,b) { return a && b.trim() ? a + ', ' + b : a || b; }
    function preview(mode) {
      selected = mode;
      var added = artists && (old.pos === artists || old.pos.startsWith(artists + ', ')) ? '' : artists;
      var positive = mode === 'replace' ? prompt : join(added, old.pos);
      if (mode === 'merge') positive = join(positive, (src.body || '').trim());
      var neg = mode === 'add' || !dst.neg || !negative ? old.neg :
        mode === 'replace' ? negative : join(old.neg, negative);
      next = {pos:positive, neg:neg};
      panel.querySelectorAll('[data-mode]').forEach(function (button) {
        button.setAttribute('aria-pressed', String(button.dataset.mode === selected));
      });
      panel.querySelector('.al-import-note').textContent = (!dst.neg && negative && selected !== 'add'
        ? '此工作流没有负向输入，试画负向词不会导入。'
        : neg === old.neg ? '保留原负向词。' : mode === 'merge' ? '同时合并负向词。' : '将替换原负向词。') +
        (dst.nai || dst.dual ? '保留角色提示词。' : '');
      E('alImportPreview').textContent = '原文\n' + (old.pos || '（空）') + '\n\n导入后\n' + positive +
        (dst.neg ? '\n\n负向词' + (neg === old.neg ? ' · 不变' : '\n' + (old.neg || '（空）') + '\n→') + '\n' + (neg || '（空）') : '');
      var same = positive === old.pos && neg === old.neg;
      E('alApplyImport').disabled = same;
      E('alApplyImport').textContent = same ? '内容已相同' : '确认导入';
    }
    panel.querySelectorAll('[data-mode]').forEach(function (button) {
      button.disabled = !artists && button.dataset.mode === 'add';
      button.onclick = function () { preview(button.dataset.mode); };
    });
    preview(!old.pos.trim() && !old.neg.trim() ? 'replace' : artists ? 'add' : 'merge');
    function write(field, value) {
      if (!field || field.value === value) return;
      if (field.id && !localWorkflow) clearActiveTags(field.id);
      field.value = value;
      field.dispatchEvent(new Event('input', {bubbles:true}));
      field.dispatchEvent(new Event('change', {bubbles:true}));
    }
    E('alApplyImport').onclick = function () {
      var current = target();
      if (current?.pos !== dst.pos || current.neg !== dst.neg || read().pos !== old.pos || read().neg !== old.neg) {
        panel.close(); toast('绘图内容已变动，请重新导入'); return;
      }
      panel.close();
      var owner = dst.pos.ownerDocument;
      owner.getElementById('alUndoImport')?.remove();
      var oldTags = [dst.pos, dst.neg].map(function (f) { return f && S.activeTags[f.id]; });
      write(dst.pos, next.pos); write(dst.neg, next.neg);
      if (dst.dual) setActiveDualBox('baseBox','基础');
      if (!localWorkflow) updateCounts();
      var afterNai = dst.nai && window.NaiStudio.snapshot();
      var undo = owner.createElement('button');
      if (localWorkflow) undo.className = 'soft accent';
      undo.type = 'button'; undo.id = 'alUndoImport'; undo.textContent = '已导入画师串 · 撤销';
      (dst.pos.closest('label') || dst.pos).before(undo);
      undo.onclick = function () {
        var now = target();
        if (now?.pos !== dst.pos || now.neg !== dst.neg || read().pos !== next.pos || read().neg !== next.neg ||
            (afterNai && (now.nai.model !== afterNai.model || JSON.stringify(now.nai.characters) !== JSON.stringify(afterNai.characters)))) {
          if (!localWorkflow) toast('导入后已编辑，已保留当前内容');
          undo.remove(); return;
        }
        undo.remove();
        if (dst.nai) window.NaiStudio.applySnapshot(dst.nai);
        else {
          write(dst.pos, old.pos); write(dst.neg, old.neg);
          if (dst.dual) setActiveDualBox(dst.dual);
        }
        [dst.pos, dst.neg].forEach(function (field,i) { if (field && oldTags[i]) S.activeTags[field.id] = oldTags[i]; });
        if (!localWorkflow) { updateCounts(); revealDrawEditor(); }
        var focus = dst.nai ? window.NaiStudio.targetBox(false) : dst.dual ? E(dst.dual) : dst.pos;
        if (window.deskTools) focus.focus({preventScroll:true});
        if (!localWorkflow) toast('已撤销导入');
      };
      if (localWorkflow) dst.reveal(); else showPage('draw');
      if (dst.pos.closest('details')) dst.pos.closest('details').open = true;
      undo.scrollIntoView({block:'center'});
    };
  }
  var compareA = null, compareMode = false;
  function selectPair() {
    compareA = null;
    compareMode = !compareMode;
    refreshComparison();
  }
  function refreshComparison() {
    var button = E('alCompare');
    if (A.history.length < 2 || compareA && !A.history.includes(compareA)) { compareMode = false; compareA = null; }
    button.hidden = A.history.length < 2;
    button.setAttribute('aria-pressed', String(compareMode));
    button.textContent = !compareMode ? 'A/B 对比' : compareA ? '再选一张 B · 取消' : '请先选择 A · 取消';
    for (var card of E('alArtistHistory').children)
      card.classList.toggle('is-a', !!compareA && card._trial === compareA);
  }
  function compareTrial(item) {
    if (!compareMode) return previewHistory(item);
    if (!compareA || compareA === item) {
      compareA = compareA === item ? null : item;
      refreshComparison(); return;
    }
    var pair = [compareA, item];
    selectPair();
    var panel = labDialog('试画对比 · A / B', '<div class="al-pair"></div><div class="al-differences"></div>');
    panel.classList.add('al-comparison');
    pair.forEach(async function (trial, i) {
      var tile = document.createElement('div');
      tile.innerHTML = '<b>' + (i ? 'B' : 'A') + '</b><img alt="图片不可用"><button type="button">只恢复提示词</button><button type="button">恢复可用参数</button>';
      var buttons = tile.querySelectorAll('button');
      buttons.forEach(function (button, index) {
        button.disabled = !Array.isArray(trial.weights);
        button.onclick = function () { panel.close(); restoreTrial(trial, index === 1); };
      });
      panel.querySelector('.al-pair').appendChild(tile);
      var url = typeof artistHistoryUrl === 'function' ? await artistHistoryUrl(trial) : artistHistoryImage(trial);
      if (url && tile.isConnected) tile.querySelector('img').src = url;
    });
    var grid = panel.querySelector('.al-differences');
    function row(key, values) {
      var line = document.createElement('div');
      line.className = 'al-diff-line' + (values[0] !== values[1] ? ' changed' : '');
      var title = document.createElement('b');
      title.textContent = key + (values[0] !== values[1] ? ' · 不同' : '');
      line.append(title);
      values.forEach(function (v) {
        var cell = document.createElement('span');
        cell.textContent = v || '—';
        line.append(cell);
      });
      grid.append(line);
    }
    var weights = pair.map(function (t) {
      return new Map((t.weights || []).map(function (w,i) { return [w.name, '#' + (i+1) + '  × ' + weightValue(w.weight)]; }));
    });
    var names = new Set([...weights[0].keys(), ...weights[1].keys()]);
    for (var name of names) row(name, weights.map(function (m) { return m.get(name); }));
    row('主体', pair.map(function (t) { return t.body ?? t.prompt; }));
    row('负向', pair.map(function (t) { return t.negativeOmitted ? '未使用' : t.neg; }));
    row('模型', pair.map(function (t) { return t.model + (modelAvailable(t.model) ? '' : '（当前列表未提供）'); }));
    row('尺寸', pair.map(function (t) { return t.w + ' × ' + t.h; }));
    row('种子', pair.map(function (t) { return t.seed == null ? '未提供' : String(t.seed); }));
  }
  function modelAvailable(id) {
    var list = apiState()?.models || [];
    return list.some(function (m) { return m.id === id; });
  }
  function restoreTrial(item, withParams) {
    if (!item || !Array.isArray(item.weights)) return;
    var skipped = [];
    if (withParams) {
      if (modelAvailable(item.model)) {
        A.model = item.model;
        A.optionSig = ''; syncOptions();
      } else skipped.push('模型未列出');
      var w = item.requestW || item.w, h = item.requestH || item.h;
      function supported(id, value) { return [...E(id).options].some(function (o) { return o.value === String(value); }); }
      if (supported('alWidth', w) && supported('alHeight', h)) {
        A.w = Number(w); A.h = Number(h);
        E('alWidth').value = String(A.w); E('alHeight').value = String(A.h);
        E('alWidth')._syncLabel?.(); E('alHeight')._syncLabel?.(); updateLabSpec();
      } else skipped.push('尺寸不可用');
    }
    A.weights = copyWeights(item.weights);
    A.body = item.body || ''; A.neg = item.neg || '';
    E('alBody').value = A.body;
    E('alNeg').value = A.neg;
    A.ctxOpen = true;
    persist(); renderWeights(); renderPrefix(); renderContext(); updateArtistRows();
    revealLabSection('alPromptBuilder');
    toast(skipped.length ? '已恢复提示词和可用参数，已跳过：' + skipped.join('、') :
      withParams ? '已恢复提示词、模型和尺寸' : '已恢复画师串和提示词');
  }

  function afterGenerateUi() { if (typeof updateDockSummary === 'function') updateDockSummary(); }

  function renderSummary() {
    var m = window.AL_DATA.meta;
    E('alTotal').textContent = String(A.total);
    E('alSummaryTotal').textContent = Number(m.total).toLocaleString('en-US');
    E('alSummaryTests').textContent = m.groups.reduce(function (sum, g) { return sum + g.count; }, 0).toLocaleString('en-US');
    E('alSummarySnapshot').textContent = Number(m.snapshotCount).toLocaleString('en-US');
  }
  function renderContext() {
    var btn = E('alCtxToggle');
    btn.setAttribute('aria-expanded', A.ctxOpen ? 'true' : 'false');
    btn.setAttribute('aria-label', A.ctxOpen ? '收起画师串和权重列表' : '展开画师串和权重列表');
    E('alCtxOpen').hidden = !A.ctxOpen;
    E('alCtxClosed').hidden = A.ctxOpen;
    E('alCtxHint').textContent = A.ctxOpen ? '收起' : (A.weights.length ? A.weights.length + ' 个 · 点此展开' : '点此展开');
    E('alCtxPanel').hidden = !A.ctxOpen;
    E('alCtxSummary').hidden = A.ctxOpen;
    E('alCtxSummary').textContent = prefixText() || '尚未选择画师';
  }
  function renderPrefix(readOnly) {
    var text = prefixText();
    var write = E('alPrefixWrite');
    if (readOnly === true || !write) E('alPrefix').textContent = text || '尚未选择画师。从下方目录点选，画师串会固定拼在主体提示词最前面。';
    else write.value = text;
    E('alPrefix').classList.toggle('empty', !text);
    E('alPrefixCount').textContent = A.weights.length;
    E('alBodyCount').textContent = A.body.length;
    var preview = E('alPreviewText');
    preview.textContent = '';
    var pfx = document.createElement('strong');
    pfx.textContent = text ? text + (A.body.trim() ? ', ' : '') : '';
    preview.appendChild(pfx);
    var body = document.createElement('span');
    body.textContent = A.body.trim() || (text ? '' : '（暂无提示词）');
    preview.appendChild(body);
    E('alFullMeta').textContent = fullPrompt().length + ' 字符 · 仅发送一次测试请求';
    if (!A.ctxOpen) E('alCtxSummary').textContent = text || '尚未选择画师';
    var quick = E('alQuickWeights');
    if (quick) {
      quick.disabled = !A.weights.length;
      quick.textContent = A.weights.length ? '已选 ' + A.weights.length + ' 位 · 调权重' : '未选择画师';
    }
    var clear = E('alClear');
    clear.disabled = !A.weights.length;
    clear.textContent = A.weights.length ? '清空 ' + A.weights.length : '清空';
  }
  function bindWeightSlider(slider, preview, commit) {
    // Android can fire input on touch-down, then change even after pointercancel.
    // Keep that native range value separate from the saved weight until release.
    var touch = null;
    function cancelDrag() {
      if (!touch) return;
      touch.cancelled = true;
      preview(touch.start);
    }
    slider.addEventListener('touchstart', function (ev) {
      if (touch) { cancelDrag(); return; }
      var p = ev.touches[0];
      touch = { x:p.clientX, y:p.clientY, start:Number(slider.value), dragging:false, cancelled:ev.touches.length !== 1 };
    }, { passive:true });
    slider.addEventListener('touchmove', function (ev) {
      if (!touch || touch.cancelled) return;
      if (ev.touches.length !== 1) { cancelDrag(); return; }
      var p = ev.touches[0];
      var dx = Math.abs(p.clientX - touch.x), dy = Math.abs(p.clientY - touch.y);
      if (dy >= 8 && dy >= dx) { cancelDrag(); return; }
      if (dx >= 10 && dx > 1.5 * dy) touch.dragging = true;
    }, { passive:true });
    slider.addEventListener('pointercancel', cancelDrag);
    slider.addEventListener('touchcancel', function () { cancelDrag(); touch = null; }, { passive:true });
    slider.addEventListener('touchend', function (ev) {
      if (!touch) return;
      if (ev.targetTouches.length) { cancelDrag(); return; }
      var ticks = touch.dragging && !touch.cancelled ? Number(slider.value) : touch.start;
      touch = null;
      commit(ticks);
    }, { passive:true });
    slider.addEventListener('input', function () {
      if (!touch) commit(Number(slider.value));
      else preview(touch.dragging && !touch.cancelled ? Number(slider.value) : touch.start);
    });
  }
  function renderWeights() {
    var box = E('alWeights');
    E('alWeightsEmpty').hidden = A.weights.length > 0;
    var more = E('alWeightsMore');
    if (A.weights.length <= 3) A.weightsExpanded = false;
    more.hidden = A.weights.length <= 3;
    more.setAttribute('aria-expanded', A.weightsExpanded ? 'true' : 'false');
    var extraCount = Math.max(0, A.weights.length - 3);
    more.textContent = A.weightsExpanded ? '收起额外 ' + extraCount + ' 位画师' : '展开其余 ' + extraCount + ' 位画师';
    var visibleCount = A.weightsExpanded ? A.weights.length : Math.min(3, A.weights.length);
    // Each slider closes over a weight object. Retain the common prefix only if
    // those objects are unchanged (a preset may reuse names with new weights).
    var start = 0;
    while (start < visibleCount && box.children[start] && box.children[start]._weight === A.weights[start]) start++;
    while (box.childElementCount > start) box.lastElementChild.remove();
    A.weights.slice(start, visibleCount).forEach(function (it, i) {
      var row = document.createElement('div');
      row._weight = it;
      row.className = 'al-weight';
      row.setAttribute('data-artist', it.name);
      var title = document.createElement('div');
      title.className = 'al-weight-name';
      title.title = it.name;
      var num = document.createElement('i'); num.textContent = start + i + 1;
      var name = document.createElement('span'); name.textContent = it.name;
      title.appendChild(num); title.appendChild(name);
      var value = document.createElement('output');
      value.setAttribute('aria-label', it.name + ' 权重');
      var rangeRow = document.createElement('div'); rangeRow.className = 'al-range-row';
      var down = document.createElement('button'); down.type = 'button'; down.className = 'al-mini'; down.textContent = '−'; down.setAttribute('aria-label', '降低 ' + it.name + ' 权重');
      // Store slider ticks as integers so every 0.05 step is exactly reachable in mobile WebViews.
      var slider = document.createElement('input'); slider.type = 'range'; slider.min = '2'; slider.max = '40'; slider.step = '1'; slider.setAttribute('aria-label', it.name + ' 权重滑块（0.10 到 2.00）');
      var up = document.createElement('button'); up.type = 'button'; up.className = 'al-mini'; up.textContent = '+'; up.setAttribute('aria-label', '提高 ' + it.name + ' 权重');
      function preview(ticks) {
        slider.value = String(ticks);
        var label = weightValue(ticks / 20);
        slider.setAttribute('aria-valuetext', label);
        value.textContent = label;
        value.className = 'al-weight-val' + (ticks > 20 ? ' boost' : (ticks < 20 ? ' low' : ''));
        down.disabled = ticks <= 2; up.disabled = ticks >= 40;
      }
      function commit(ticks) {
        ticks = Math.max(2, Math.min(40, ticks));
        preview(ticks);
        if (ticks === Math.round(it.weight * 20)) return;
        it.weight = ticks / 20;
        persist(); renderPrefix();
      }
      preview(Math.round(it.weight * 20));
      bindWeightSlider(slider, preview, commit);
      down.addEventListener('click', function () { commit(Math.round(it.weight * 20) - 1); });
      up.addEventListener('click', function () { commit(Math.round(it.weight * 20) + 1); });
      rangeRow.appendChild(down); rangeRow.appendChild(slider); rangeRow.appendChild(up);
      var remove = document.createElement('button'); remove.type = 'button'; remove.className = 'al-mini remove'; remove.textContent = '×'; remove.setAttribute('aria-label', '移除 ' + it.name); remove.title = '移除这个画师';
      remove.addEventListener('click', function () { toggleArtist(it.name); });
      row.appendChild(title); row.appendChild(value); row.appendChild(remove); row.appendChild(rangeRow);
      box.appendChild(row);
    });
  }
  function toggleWeightsExpanded() {
    if (A.weights.length <= 3) return;
    A.weightsExpanded = !A.weightsExpanded;
    persist();
    StudioMotion.resize(E('alWeights'), renderWeights);
  }
  function isChosen(name) { return typeof name === 'string' && name.length > 0 && A.weights.some(function (it) { return it.name === name; }); }
  function isFavorite(name) { return typeof name === 'string' && A.favoriteLookup[name] === true; }
  function apiState() { return typeof API_STATE !== 'undefined' ? API_STATE : null; }
  function nsfwStatus(r) {
    if (!A.nsfwReady || !r || !(r.ratedCount > 0)) return 'unknown';
    if (r.nsfwCount >= 10 && r.nsfwCount / r.ratedCount >= 0.5) return 'main';
    if (r.nsfwCount > 0) return 'has';
    if (r.sensitiveCount > 0) return 'sensitive';
    return 'none';
  }
  function nsfwStatusLabel(r) {
    return ({main:'NSFW为主', has:'有NSFW', none:'未见NSFW', sensitive:'仅敏感', unknown:'未知'})[nsfwStatus(r)];
  }
  function nsfwStatusTitle(r) {
    var status = nsfwStatus(r);
    var snap = A.nsfwSummary && A.nsfwSummary.snapshot ? A.nsfwSummary.snapshot : '未知日期';
    if (status === 'unknown') return 'NSFW 数据未覆盖（Danbooru 评级快照 ' + snap + '）；未知不代表没有 NSFW 作品。';
    var pct = r.ratedCount ? (r.nsfwCount * 100 / r.ratedCount).toFixed(1) : '0.0';
    var detail = 'Danbooru 评级快照 ' + snap + ' · q/e NSFW 作品 ' + r.nsfwCount.toLocaleString('en-US') + ' / 有评级作品 ' + r.ratedCount.toLocaleString('en-US') + '（' + pct + '%）';
    if (status === 'main') return 'NSFW 为主：q/e 至少 10 件且占比不低于 50%。' + detail;
    if (status === 'has') return '发现过 q/e NSFW 作品，但未达到“NSFW 为主”门槛。' + detail;
    if (status === 'sensitive') return '未发现 q/e NSFW；发现 Danbooru s（敏感）评级作品 ' + r.sensitiveCount.toLocaleString('en-US') + ' 件。' + detail;
    return '快照中未发现 q/e NSFW 或 s（敏感）评级作品。' + detail;
  }
  var aliasStatus = 'idle', activeQuery = null, aliasSnapshot = '';
  var bypassFilters = '', hiddenMatches = 0;
  function loadAliases() {
    if (aliasStatus !== 'idle') return;
    aliasStatus = 'loading';
    E('alResultCount').textContent = '正在加载离线别名…';
    ArtistSearch.load(A.records, function (meta) {
      aliasStatus = meta ? 'ready' : 'missing';
      aliasSnapshot = meta && meta.snapshot || '';
      if (aliasSnapshot) E('alSourceLine').append(' · 历史别名 ' + aliasSnapshot);
      if (meta && meta.withUID && !A.pixivSummary) A.pixivSummary = meta;
      if (!meta) {
        E('alSearch').placeholder = A.pixivSummary ? '画师名或 Pixiv UID' : '搜索画师名';
        E('alSearch').setAttribute('aria-label', E('alSearch').placeholder);
      }
      renderArtists();
    });
  }
  function filterPredicate() {
    var m = A.filter;
    var filtered = m !== 'all' || A.nsfwFilter !== 'all' || A.minCount || A.maxCount;
    function accept(r) {
      if ((A.minCount || A.maxCount) && !(r.count > 0)) return false;
      if (A.minCount && r.count < A.minCount) return false;
      if (A.maxCount && r.count > A.maxCount) return false;
      var adultStatus = nsfwStatus(r);
      if (A.nsfwFilter === 'main' && adultStatus !== 'main') return false;
      if (A.nsfwFilter === 'has' && r.nsfwCount <= 0) return false;
      if (A.nsfwFilter === 'none' && (!(r.ratedCount > 0) || r.nsfwCount > 0)) return false;
      if (A.nsfwFilter === 'sensitive' && adultStatus !== 'sensitive') return false;
      if (A.nsfwFilter === 'unknown' && adultStatus !== 'unknown') return false;
      if (m === 'constrained' && !(r.mask & 1)) return false;
      if (m === 'loose' && !(r.mask & 2)) return false;
      if (m === 'maleLoose' && !(r.mask & 4)) return false;
      if (m === 'snapshotOnly' && r.mask !== 8) return false;
      if (m === 'favorites' && !isFavorite(r.name)) return false;
      return true;
    }
    // Temporary results belong only to this query and filter combination.
    var state = JSON.stringify([A.query, A.filter, A.nsfwFilter, A.minCount, A.maxCount]);
    if (bypassFilters !== state) bypassFilters = '';
    var found = ArtistSearch.search(A.records, A.query, filtered && !bypassFilters ? accept : null);
    hiddenMatches = 0;
    if (found.query && filtered && !found.query.hint && !found.results.length && aliasStatus !== 'loading' && !bypassFilters) {
      hiddenMatches = ArtistSearch.search(A.records, A.query).results.length;
    }
    activeQuery = found.query;
    return found.results;
  }
  function artistInfo(r) {
    var panel = labDialog('画师资料', '<div class="al-paper"></div><label>我的备注<input type="text" id="alNote" maxlength="64" autocomplete="off" placeholder="仅在本机显示，不会写入提示词"></label><button type="button" class="al-primary">保存备注</button>');
    var lines = [r.name, '作品快照 ' + (window.AL_DATA.meta.snapshot || '日期未知') + ' · ' + (r.count ? formatCount(r.count) + ' 作品' : '无作品数'),
      'V5 试验 · ' + (badges(r, true) || '未收录')];
    if (r.pixivUid) lines.push('Pixiv UID ' + r.pixivUid);
    var ids = ArtistSearch.identities(r);
    if (ids.length) lines.push('', '历史别名和账号 · ' + aliasSnapshot, ...ids);
    else lines.push(aliasStatus === 'loading' ? '离线别名加载中，请稍后重新查看' : '暂无其他别名');
    panel.querySelector('.al-paper').textContent = lines.join('\n');
    var note = E('alNote');
    note.value = A.notes[r.name] || '';
    panel.querySelector('.al-primary').onclick = function () {
      var before = A.notes[r.name];
      if (note.value.trim()) A.notes[r.name] = note.value.trim(); else delete A.notes[r.name];
      if (!persist()) { A.notes[r.name] = before; return; }
      panel.close();
      renderArtists();
    };
  }
  function renderCategories() {
    var m = window.AL_DATA.meta;
    var defs = [
      { key:'all', name:'全部画师', count:A.total },
      { key:'constrained', name:'V5 约束', count:m.groups[0].count },
      { key:'loose', name:'V5 宽松', count:m.groups[1].count },
      { key:'maleLoose', name:'V5 男性向宽松', count:m.groups[2].count },
      { key:'snapshotOnly', name:'未收录于 V5 试验', count:Number(m.snapshotOnly) },
      { key:'favorites', name:'我的收藏', count:A.favorites.length }
    ];
    var box = E('alCats'); box.innerHTML = '';
    defs.forEach(function (d) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'al-cat'; b.dataset.filter = d.key; b.setAttribute('aria-pressed', A.filter === d.key ? 'true' : 'false');
      var label = document.createElement('span'); label.textContent = d.name;
      var count = document.createElement('b'); count.textContent = Number(d.count).toLocaleString('en-US');
      b.appendChild(label); b.appendChild(count);
      b.addEventListener('click', function () {
        A.filter = d.key; A.limit = PAGE_SIZE;
        box.querySelectorAll('.al-cat').forEach(function (button) { button.setAttribute('aria-pressed', String(A.filter === button.dataset.filter)); });
        renderArtists();
      });
      box.appendChild(b);
    });
    E('alSourceLine').textContent = (m.snapshot ? 'Danbooru 快照 ' + m.snapshot : '快照') + (A.nsfwSummary && A.nsfwSummary.snapshot ? ' · NSFW 评级 ' + A.nsfwSummary.snapshot : '') + ' · 点选画师加入或移出画师串';
  }
  function renderNsfwFilterOptions() {
    var select = E('alNsfwFilter');
    if (!select) return;
    var counts = A.nsfwSummary && A.nsfwSummary.statusCounts ? A.nsfwSummary.statusCounts : {};
    var defs = [
      { key:'all', label:'全部 NSFW 状态', count:A.total },
      { key:'main', label:'NSFW 为主（≥50%）', count:counts.main },
      { key:'has', label:'画过 NSFW 作品', count:counts.hasAny },
      { key:'none', label:'未发现 NSFW（q/e=0）', count:counts.noQuestionableOrExplicit },
      { key:'sensitive', label:'仅有敏感作品（s）', count:counts.sensitiveOnly },
      { key:'unknown', label:'数据未覆盖', count:counts.unknown }
    ];
    select.innerHTML = '';
    defs.forEach(function (d) {
      var option = document.createElement('option');
      option.value = d.key;
      option.textContent = d.count === undefined ? d.label : d.label + ' · ' + Number(d.count).toLocaleString('en-US');
      select.appendChild(option);
    });
    select.value = A.nsfwFilter;
  }
  function badges(r, omitSnapshot) {
    if (!r.mask) return '';
    var names = ['约束', '宽松', '男性向'];
    var test = names.filter(function (_, i) { return r.mask & (1 << i); });
    if (omitSnapshot) return test.join(' / ');
    if (r.mask & 7) test.push('快照');
    return test.join(' · ');
  }
  function markArtist(b) {
    var name = b.dataset.artist, chosen = isChosen(name);
    if (b.getAttribute('aria-pressed') === String(chosen)) return;
    b.setAttribute('aria-pressed', String(chosen));
    b.setAttribute('aria-label', name + (b.dataset.match ? '，' + b.dataset.match : '') + (b.dataset.uid ? '，Pixiv UID ' + b.dataset.uid : '') + (chosen ? '，已选，再次点击取消' : '，加入画师串'));
  }
  function markFavorite(b) {
    var name = b.dataset.artist, on = isFavorite(name);
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', on ? '取消收藏 ' + name : '收藏画师 ' + name);
    b.title = on ? '已收藏，点击取消' : '收藏这个画师';
  }
  var artistResults = null;
  function renderArtists(paging) {
    if (!A.ready) return;
    var list = E('alArtists');
    var search = E('alSearch');
    // A pending search invalidates pagination even before the debounce expires.
    if (!paging || !artistResults || search._alTimer) {
      clearTimeout(search._alTimer); search._alTimer = null;
      artistResults = filterPredicate();
      list.innerHTML = '';
    }
    var all = artistResults;
    var n = Math.min(all.length, A.limit);
    while (list.childElementCount > n) list.lastElementChild.remove();
    var frag = document.createDocumentFragment();
    for (var i = list.childElementCount; i < n; i++) {
      var r = all[i]; var li = document.createElement('li'); li.className = 'al-artist-item';
      var b = document.createElement('button'); b.type = 'button'; b.className = 'al-artist'; b.dataset.artist = r.name;
      var matched = ArtistSearch.explain(r, activeQuery);
      if (matched) b.dataset.match = matched;
      if (r.pixivUid) b.dataset.uid = r.pixivUid;
      markArtist(b);
      var check = document.createElement('span'); check.className = 'al-check'; check.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8l3.3 3.4L13 4.6"/></svg>';
      var name = document.createElement('span'); name.className = 'al-name'; name.appendChild(document.createTextNode(r.name));
      if (matched) {
        var hint = document.createElement('span'); hint.className = 'al-match';
        hint.textContent = matched; name.appendChild(hint);
      }
      var clues = [A.notes[r.name]];
      if (activeQuery && r.aliases) {
        var account = ArtistSearch.identities(r).find(function (v) { return v.includes(' · @') && v !== matched; });
        if (account) clues.push(account);
      }
      if (clues.some(Boolean)) {
        var clue = document.createElement('span'); clue.className = 'al-clue';
        clue.textContent = clues.filter(Boolean).join(' · '); name.appendChild(clue);
      }
      var meta = document.createElement('span'); meta.className = 'al-meta';
      if (r.pixivUid) {
        var uid = document.createElement('span'); uid.className = 'al-pixiv-id';
        uid.textContent = 'UID ' + r.pixivUid; uid.title = 'Pixiv UID ' + r.pixivUid;
        meta.appendChild(uid);
      }
      var adultTitle = nsfwStatusTitle(r);
      var title = (r.mask & 8 ? 'Danbooru 快照作品数 ' + r.count + ' · V5 试验收录：' + (badges(r, true) || '未收录于内置试验') : 'Danbooru 快照未收录 · V5 试验收录：' + badges(r, true)) + (r.pixivUid ? ' · Pixiv UID ' + r.pixivUid : '') + (A.nsfwReady ? ' · ' + adultTitle : '');
      b.title = title;
      if (r.count) { var c = document.createElement('span'); c.className = 'al-count'; c.textContent = formatCount(r.count) + '作品'; c.title = title; meta.appendChild(c); }
      if (r.mask & 7) { var t = document.createElement('span'); t.className = 'al-test-count'; t.textContent = String((r.mask & 1 ? 1 : 0) + (r.mask & 2 ? 1 : 0) + (r.mask & 4 ? 1 : 0)) + ' 项试验'; t.title = '收录于 V5 试验：' + badges(r, true) + '（数字为收录的试验数，不是投票）'; meta.appendChild(t); }
      var adult = document.createElement('span'); adult.className = 'al-nsfw-badge ' + nsfwStatus(r); adult.textContent = nsfwStatusLabel(r); adult.title = adultTitle; if (A.nsfwReady) meta.appendChild(adult);
      b.appendChild(check); b.appendChild(name); b.appendChild(meta);
      var favorite = document.createElement('button'); favorite.type = 'button'; favorite.className = 'al-favorite'; favorite.dataset.artist = r.name;
      markFavorite(favorite);
      favorite.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.75 5.57 6.15.9-4.45 4.33 1.05 6.12L12 17.03l-5.5 2.89 1.05-6.12L3.1 9.47l6.15-.9L12 3z"/></svg>';
      var info = document.createElement('button');
      info.type = 'button'; info.className = 'al-identity'; info.textContent = '资料';
      info.setAttribute('aria-label', '别名与备注 · ' + r.name);
      info.onclick = artistInfo.bind(null, r);
      li.append(b, favorite, info); frag.appendChild(li);
    }
    if (n) list.appendChild(frag);
    var empty = E('alNoResult'); empty.hidden = n > 0;
    var peek = E('alFilterBypass');
    peek.hidden = !hiddenMatches && !bypassFilters;
    peek.textContent = bypassFilters ? '临时显示全部匹配 · 恢复筛选' : '当前筛选隐藏了 ' + hiddenMatches + ' 位 · 临时显示';
    if (!n) {
      if (activeQuery && activeQuery.hint) empty.textContent = activeQuery.hint;
      else if (aliasStatus === 'loading' && activeQuery) empty.textContent = '正在加载离线别名…';
      else if (A.filter === 'favorites' && !A.favorites.length) empty.innerHTML = '<b>收藏夹还是空的</b>点画师右侧的星标添加收藏。';
      else if (hiddenMatches) empty.textContent = '临时显示不会更改你的分类、作品数或评级筛选。';
      else if (activeQuery) empty.innerHTML = '<b>离线目录未找到匹配的画师</b>可换用标准标签、别名、@账号或作者主页。';
      else empty.innerHTML = '<b>当前筛选没有结果</b>请调整作品数、评级或分类。';
    }
    var nsfwLabel = ({all:'全部 NSFW 状态',main:'NSFW 为主',has:'画过 NSFW',none:'未发现 NSFW',sensitive:'仅敏感',unknown:'数据未覆盖'})[A.nsfwFilter] || '全部 NSFW 状态';
    var filters = [];
    if (A.minCount || A.maxCount) filters.push(countRangeText());
    if (A.nsfwFilter !== 'all') filters.push(nsfwLabel);
    E('alFilterSummary').textContent = filters.join(' · ') || (A.nsfwReady ? '作品数 · NSFW 状态' : '作品数');
    E('alSortMode').textContent = activeQuery ? '匹配度优先' : '作品数从高到低';
    var status = aliasStatus === 'loading' ? ' · 别名加载中' : aliasStatus === 'missing' ? ' · 别名未载入' : '';
    E('alResultCount').textContent = '找到 ' + all.length.toLocaleString('en-US') + ' 位' + status +
      (bypassFilters ? ' · 已暂停筛选' : filters.length ? ' · ' + filters.join(' · ') : '');
    var more = E('alMore');
    more.hidden = all.length <= n;
    more.setAttribute('aria-expanded', A.limit > PAGE_SIZE ? 'true' : 'false');
    more.textContent = '再显示 ' + Math.min(PAGE_SIZE, all.length - n) + ' 位 · 还剩 ' + (all.length - n).toLocaleString('en-US') + ' 位';
    E('alCollapse').hidden = n <= PAGE_SIZE;
  }
  function showMoreArtists() { A.limit += PAGE_SIZE; renderArtists(true); }
  function collapseArtistList() {
    A.limit = PAGE_SIZE;
    renderArtists(true);
    revealLabSection('alArtists');
  }
  // Toggle existing buttons in place. Rebuilding the list for every pick makes mobile browsers wait for tap confirmation on the new node.
  function updateArtistRows() {
    E('alArtists').querySelectorAll('.al-artist').forEach(markArtist);
  }
  function toggleArtist(name, button) {
    var i = -1;
    for (var j = 0; j < A.weights.length; j++) if (A.weights[j].name === name) { i = j; break; }
    if (i >= 0) A.weights.splice(i, 1); else A.weights.push({name:name, weight:1});
    if (A.weights.length <= 3) A.weightsExpanded = false;
    var top = button && button.getBoundingClientRect().top;
    persist(); renderWeights(); renderPrefix(); renderContext();
    if (button && !window.deskTools) E('page-artists').scrollTop += button.getBoundingClientRect().top - top;
    if (button && button.nodeType === 1) markArtist(button);
    else updateArtistRows();
  }
  function toggleFavorite(name, button) {
    var i = A.favorites.indexOf(name);
    if (i >= 0) { A.favorites.splice(i, 1); delete A.favoriteLookup[name]; }
    else { A.favorites.push(name); A.favoriteLookup[name] = true; }
    persist();
    E('alCats').querySelector('[data-filter="favorites"] b').textContent = A.favorites.length.toLocaleString('en-US');
    if (A.filter === 'favorites') renderArtists();
    else markFavorite(button);
  }
  function syncOptions() {
    if (!A.ready) return;
    var sel = E('alModel'); if (!sel) return;
    var state = apiState();
    var models = (state && Array.isArray(state.models) && state.models.length) ? state.models.slice() : (typeof API_FALLBACK_MODELS !== 'undefined' ? API_FALLBACK_MODELS.slice() : []);
    if (!models.length) models = [{ id:A.model || 'nai-diffusion-5-full', label:A.model || 'NovelAI V5 Full' }];
    var sig = models.map(function (m) { return m.id; }).join('\n') + '|' + A.model;
    if (sig === A.optionSig) return;
    var current = A.model || (state && state.model) || models[0].id;
    if (!models.some(function (m) { return m.id === current; })) { if (A.model) models = models.concat([{ id:A.model, label:apiModelLabel(A.model) }]); else current = models[0].id; }
    sel.innerHTML = '';
    models.forEach(function (m) { var o = document.createElement('option'); o.value = m.id; o.textContent = m.label || (typeof apiModelLabel === 'function' ? apiModelLabel(m.id) : m.id); sel.appendChild(o); });
    sel.value = current; A.optionSig = sig; A.model = current;
    if (sel._syncLabel) sel._syncLabel();
    renderModelHint();
  }
  function renderModelHint() {
    var el = E('alModelHint'); if (!el) return;
    var m = A.model || '';
    if (/^nai-diffusion-5/i.test(m)) el.textContent = 'NovelAI V5 · 支持画师串权重 · 单次仅生成 1 张';
    else if (/^nai-/i.test(m)) el.textContent = '旧版 NovelAI 模型，权重语法可能不同；画师目录与权重仍可复制使用。';
    else if (m) el.textContent = '当前选择的渠道模型 · 画师串语法是否生效取决于模型和渠道';
    else el.textContent = '正在读取在线模型…';
  }
  window.syncArtistLabAccount = function () { if (!A.ready) return; syncOptions(); updateBalance(false); };
  window.syncArtistLabOptions = function () { if (!A.ready) return; syncOptions(); updateBalance(false); };
  function setOutputStatus(text, kind) { var el = E('alOutputStatus'); el.textContent = text || ''; el.className = 'al-output-status' + (kind ? ' ' + kind : ''); }
  function setBusy(busy) {
    A.generating = busy;
    E('alLoadingArt').hidden = !busy;
    syncBusyUi();
  }
  function newKey() { try { if (window.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID(); } catch (e) { } return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10); }
  function setOutputIdle(idle) {
    E('alOutputIdle').hidden = !idle;
    E('alOutputResult').hidden = idle;
    E('alOutput').classList.toggle('is-empty', idle);
  }
  function showPreview(url, ok) {
    setOutputIdle(false);
    var image = E('alPreviewImg');
    image.onerror = null;
    if (url) image.src = url;
    else image.removeAttribute('src');
    image.style.display = ok && url ? 'block' : 'none';
    E('alLoadingArt').hidden = ok;
    E('alSave').hidden = !ok;
    E('alImportResult').hidden = !ok || !A.result || !A.result.prompt;
    E('alRestoreTrial').hidden = !ok || !A.result || !Array.isArray(A.result.weights);
    E('alRestoreParams').hidden = E('alRestoreTrial').hidden;
    E('alRetry').hidden = !!ok || A.generating;
    if (ok) failedImage = null;
    E('alOutputBadge').textContent = ok ? '新图已返回' : (A.generating ? '请求中' : '请求未完成');
    E('alLoadingText').textContent = '正在生成，请稍候…';
    if (A.generating) E('alLoadingArt').hidden = false;
    E('alStop').disabled = A.cancelReason === 'cancel';
  }
  function updateBalance(showErrors) {
    var el = E('alBalance'); if (!el) return;
    var state = apiState(); if (!state) return;
    var b = state.balance;
    if (!state.key) { el.textContent = '尚未配置 Key'; return; }
    if (b) { el.textContent = '余额 ' + formatApiMoney(b.available, b.symbol || '¥'); el.title = '可用 ' + formatApiMoney(b.available, b.symbol || '¥'); return; }
    if (state.health === 'checking') { el.textContent = '余额读取中…'; return; }
    el.textContent = state.lastBalanceError ? '余额暂不可用' : '余额待刷新';
    if (showErrors && state.lastBalanceError) setOutputStatus('读取账户信息失败：' + state.lastBalanceError, 'error');
  }
  function generationOwner() { return window.COMFY_GENERATION_LOCK || (A.generating ? 'artists' : (S.generating ? 'draw' : '')); }
  window.syncArtistLabBusy = function () { if (A.ready) syncBusyUi(); };
  function syncBusyUi() {
    var owner = generationOwner();
    var btn = E('alGenerate'); if (!btn) return;
    btn.disabled = !!owner;
    var mainBtnNow = E('genBtn');
    if (mainBtnNow) mainBtnNow.disabled = !!owner;
    if (owner === 'artists') {
      var artistMeta = E('genMeta');
      if (artistMeta) artistMeta.textContent = '画师试验台正在试画…';
    }
    btn.setAttribute('aria-busy', A.generating ? 'true' : 'false');
    btn.innerHTML = A.generating ? '<span class="al-spin" aria-hidden="true" style="width:16px;height:16px;border-width:2px"></span><span>试画中</span>' : '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.3v13.4a1.15 1.15 0 0 0 1.76.97l10.3-6.7a1.15 1.15 0 0 0 0-1.94L9.76 4.33A1.15 1.15 0 0 0 8 5.3z"/></svg><span>试画 1 张</span>';
    if (!A.generating && (!apiState()?.key || !apiState()?.baseUrl)) btn.textContent = '配置在线绘图';
    E('alStop').hidden = !A.generating;
    E('alStop').disabled = !A.generating || A.cancelReason === 'cancel';
    if (owner === 'draw' && !A.generating) { btn.title = '主绘图台正在生成，完成或中止后可试画'; }
    else if (owner === 'artists') btn.title = A.generating ? '画师试验台正在试画' : '画师试验台仍在完成上一次试画';
    else btn.title = '';
    if (!owner && typeof updateDockSummary === 'function') {
      var meta = E('genMeta'), mainBtn = E('genBtn');
      if (A.generating) { if (meta) meta.textContent = '画师试验台正在试画…'; if (mainBtn) mainBtn.disabled = true; }
      else if (S.generating) { updateDockSummary(); }
      else if (meta && E('page-artists') && E('page-artists').classList.contains('active')) { updateDockSummary(); if (mainBtn) mainBtn.disabled = false; }
    }
  }
  function refreshLabAccount(manual) {
    if (manual !== false && generationOwner()) { toast('正在生成，请稍候'); return; }
    var state = apiState(); if (!state || !state.key) { if (manual !== false) toast('请先在设置里保存绘图 API Key'); updateBalance(false); return; }
    updateBalance(false);
    if (typeof refreshApiBalance === 'function') Promise.resolve(refreshApiBalance()).then(function () { updateBalance(false); }).catch(function (e) { updateBalance(true); });
    if (manual !== false && typeof fetchApiModels === 'function') Promise.resolve(fetchApiModels()).then(syncOptions).catch(function () {});
  }
  var failedImage = null;
  async function generate(retry) {
    var owner = generationOwner();
    if (owner) { toast(owner === 'artists' ? '这张画还在生成中' : '主绘图台正在生成，请稍候'); return; }
    var state = apiState(), pending = retry === true && failedImage;
    if (!pending && (!state?.key || !state.baseUrl)) return openDrawingSetup('artists');
    var prompt = pending ? pending.trial.prompt : fullPrompt();
    if (!prompt) { toast('请先选择画师或填写主体提示词'); E('alBody').focus(); return; }
    if (!A.model) syncOptions();
    var model = pending ? pending.trial.model : A.model || state.model;
    if (!model) { E('alParams').open = true; revealLabSection('alParams'); toast('请选择绘图模型'); return; }
    var trial = pending ? pending.trial : {id:newKey(), model:model, prompt:prompt, body:A.body, neg:A.neg.trim(),
      weights:copyWeights(A.weights), requestW:A.w, requestH:A.h, w:A.w, h:A.h};
    failedImage = null;
    persist();
    window.COMFY_GENERATION_LOCK = 'artists';
    syncBusyUi();
    var seq = ++A.runSeq; var controller = new AbortController(); A.abort = controller; A.cancelReason = ''; A.result = null; A.saveBlobUrl = '';
    setBusy(true); showPreview('', false);
    setOutputStatus(pending ? '正在重新获取图片，不会提交生成请求。' : '正在向 ' + apiProviderLabel() + ' 提交请求…', '');
    E('alOutputMeta').textContent = model + ' · ' + trial.w + ' × ' + trial.h;
    revealLabSection('alOutput');
    var result;
    try {
      result = pending
        ? await decodeApiResult(pending.extracted, controller.signal, pending.negativeOmitted)
        : await requestOneApiImage({ model:model, prompt:prompt, neg:trial.neg, w:trial.w, h:trial.h, signal:controller.signal,
            onStage:function (text) { if (seq === A.runSeq) setOutputStatus(text, ''); } });
      if (result.negativeOmitted) {
        trial.originalNeg = trial.neg; trial.neg = ''; trial.negativeOmitted = true;
      }
    } catch (e) {
      if (seq !== A.runSeq) return;
      A.abort = null; setBusy(false);
      try { if (window.COMFY_GENERATION_LOCK === 'artists') window.COMFY_GENERATION_LOCK = null; } finally { syncBusyUi(); }
      var cancelled = e && e.kind === 'cancelled';
      setOutputStatus(cancelled ? '已中止等待。服务端可能已受理或计费；这张图没有应用到主绘图台。' : '试画失败：' + ((e && e.message) || '网络错误'), cancelled ? '' : 'error');
      if (e?.kind === 'image_decode' && e.extracted) failedImage = {trial:trial, extracted:e.extracted, negativeOmitted:e.negativeOmitted};
      else if (pending && cancelled) failedImage = pending;
      E('alRetry').hidden = false;
      E('alRetry').textContent = failedImage ? '重新取图（不重新生成）' : '重新试画';
      E('alOutputBadge').textContent = failedImage ? '取图失败' : cancelled ? '已中止' : '失败';
      setBusy(false);
      try { if (typeof registerApiGenerationError === 'function' && !cancelled) registerApiGenerationError(e); } finally { if (window.COMFY_GENERATION_LOCK === 'artists') window.COMFY_GENERATION_LOCK = null; syncBusyUi(); afterGenerateUi(); }
      return;
    }
    if (seq !== A.runSeq) return;
    A.abort = null; setBusy(false);
    if (window.COMFY_GENERATION_LOCK === 'artists') window.COMFY_GENERATION_LOCK = null;
    afterGenerateUi(); syncBusyUi();
    var dispW = result.width || trial.w, dispH = result.height || trial.h;
    A.result = Object.assign(trial, {dataUrl:result.dataUrl, mime:result.mime || 'image/png', w:dispW, h:dispH, at:Date.now()});
    showPreview(result.dataUrl, true);
    E('alOutputMeta').textContent = model + ' · ' + dispW + ' × ' + dispH;
    setOutputStatus('试画完成，正在保存到试验台历史…', '');
    var recorded = false;
    try { recorded = await addLabHistory(trial); }
    catch (e) { console.warn('保存试画历史失败', e); }
    if (A.result === trial) {
      setOutputStatus((trial.negativeOmitted ? '本次未使用负向词。' : '') +
        (recorded ? '已保存到试验台历史。' : '未能写入试验台历史，请先保存到相册。'), recorded ? 'ok' : 'error');
    }
    if (typeof setApiHealth === 'function') setApiHealth('ok', '');
    if (typeof refreshApiBalance === 'function') Promise.resolve(refreshApiBalance()).then(function () { updateBalance(false); }).catch(function () { updateBalance(true); });
  }
  function stopGenerate() {
    if (!A.generating || A.cancelReason === 'cancel') return;
    A.cancelReason = 'cancel';
    E('alStop').disabled = true;
    setOutputStatus('正在中止等待…', '');
    try { if (A.abort) A.abort.abort(); } catch (e) { }
  }
  async function saveResult() {
    if (!A.result) return;
    var suffix = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 13);
    var filename = 'ComfyDraw_artist_' + suffix + '_' + (++A.saveSeq) + apiFileExtension(A.result.mime);
    var bridge = window.AndroidBridge;
    if (bridge && typeof bridge.saveImage === 'function') {
      try { toast('正在保存…'); bridge.saveImage(A.result.dataUrl, filename, 0, A.result.w, A.result.h); return; }
      catch (e) { console.warn('画师试验台：原生保存失败，尝试下载', e); }
    }
    try {
      var r = await fetch(A.result.dataUrl); if (!r.ok) throw new Error('HTTP ' + r.status);
      var blob = await r.blob(); var url = URL.createObjectURL(blob); var a = document.createElement('a');
      a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500); toast('已下载到「下载」文件夹');
    } catch (e) { toast('保存失败：' + e.message, 3500); }
  }
  function fillNotes() {
    var m = window.AL_DATA.meta;
    var groups = E('alGroupNotes'); groups.innerHTML = '';
    m.groups.forEach(function (g) {
      var p = document.createElement('p'); p.style.marginBottom = '6px';
      var b = document.createElement('b'); b.textContent = g.name + '：' + g.count.toLocaleString('en-US') + ' 位'; p.appendChild(b);
      var span = document.createElement('span'); span.textContent = ' · 列表更新 ' + String(g.updated || '').replace('T', ' ').replace('Z', ' UTC') + ' · '; p.appendChild(span);
      var a = document.createElement('a'); a.href = g.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = '来源画廊'; p.appendChild(a); groups.appendChild(p);
    });
    E('alGroupNotes').appendChild(document.createTextNode('以上为三项独立实测的收录数。单个画师可能出现在多项试验里；这些数字是画廊的收录标签数，不是投票或效果排名。'));
  }
  function syncBackToTop() {
    var button = E('alToTop');
    var hidden = E('page-artists').scrollTop < 80;
    if (button.hidden !== hidden) button.hidden = hidden;
  }
  function init() {
    if (A.ready || !E('page-artists') || !parsePayload()) return;
    var page = E('page-artists');
    page.addEventListener('scroll', syncBackToTop, { passive:true });
    E('alToTop').addEventListener('click', function () {
      page.scrollTop = 0;
    });
    readState();
    E('alArtistHistory').insertAdjacentHTML('beforebegin','<button type="button" id="alCompare" class="al-show" hidden>A/B 对比</button>');
    E('alCompare').onclick = selectPair;
    E('alArtists').insertAdjacentHTML('beforebegin', '<button id="alFilterBypass" class="al-show" type="button" hidden></button>');
    E('alRestoreTrial').textContent = '只恢复提示词';
    E('alRestoreTrial').insertAdjacentHTML('afterend','<button type="button" class="al-retry" id="alRestoreParams" hidden>恢复可用参数</button>');
    if (!window.deskTools) {
      var quick = document.createElement('button');
      quick.type = 'button'; quick.id = 'alQuickWeights'; quick.onclick = editWeights;
      E('alBrowser').querySelector('.al-card-head .al-pill').after(quick);
    }
    // Optional data packs may be unavailable in source builds. Do not leave an
    // invisible saved filter active or advertise a search index that isn't loaded.
    if (!A.nsfwReady) {
      A.nsfwFilter = 'all';
      E('alNsfwFilter').closest('.al-nsfw-filter').style.display = 'none';
    }
    renderSummary(); fillNotes(); renderContext(); renderWeights(); renderPrefix(); renderCategories(); renderNsfwFilterOptions(); renderPostRange(); renderArtists(); renderPresets(); renderLabHistory();
    migrateArtistHistory();
    E('alPresetCategory').value = A.presetCategoryFilter;
    var search = E('alSearch');
    E('alFilterBypass').onclick = function () {
      bypassFilters = bypassFilters ? '' : JSON.stringify([A.query, A.filter, A.nsfwFilter, A.minCount, A.maxCount]);
      A.limit = PAGE_SIZE; renderArtists();
    };
    E('alArtists').addEventListener('click', function (ev) {
      var button = ev.target.closest('button[data-artist]');
      if (!button) return;
      if (button.classList.contains('al-favorite')) toggleFavorite(button.dataset.artist, button);
      else toggleArtist(button.dataset.artist, button);
    });
    var minCount = E('alMinCount');
    var maxCount = E('alMaxCount');
    minCount.addEventListener('change', function () { setPostRange(minCount.value, maxCount.value, 'min'); });
    maxCount.addEventListener('change', function () { setPostRange(minCount.value, maxCount.value, 'max'); });
    var rangePresets = E('alRangePresets');
    rangePresets.addEventListener('click', function (ev) {
      var button = ev.target.closest('[data-min-count]');
      if (button) setPostRange(button.dataset.minCount, button.dataset.maxCount);
    });
    var nsfwFilter = E('alNsfwFilter');
    if (nsfwFilter) {
      nsfwFilter.value = A.nsfwFilter;
      nsfwFilter.addEventListener('change', function () {
        var value = nsfwFilter.value;
        A.nsfwFilter = ['all', 'main', 'has', 'none', 'sensitive', 'unknown'].indexOf(value) >= 0 ? value : 'all';
        A.limit = PAGE_SIZE; persist(); renderArtists();
      });
    }
    // Do not blur or submit while the keyboard is selecting an IME candidate.
    function updateQuery(ev) {
      clearTimeout(search._alTimer); search._alTimer = null;
      E('alSearchClear').hidden = !search.value;
      if (ev.isComposing) return;
      A.query = search.value; A.limit = PAGE_SIZE;
      search._alTimer = setTimeout(function () { renderArtists(); }, 125);
    }
    search.addEventListener('input', updateQuery);
    search.addEventListener('compositionend', updateQuery);
    search.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229) return;
      ev.preventDefault(); A.query = search.value; A.limit = PAGE_SIZE;
      search.blur(); renderArtists();
    });
    E('alSearchClear').addEventListener('click', function () { search.value = ''; A.query = ''; E('alSearchClear').hidden = true; A.limit = PAGE_SIZE; renderArtists(); });
    E('alCtxToggle').addEventListener('click', function () {
      A.ctxOpen = !A.ctxOpen;
      persist();
      StudioMotion.resize(E('alCtxPanel').parentElement, renderContext);
    });
    E('alClear').addEventListener('click', function () {
      if (!A.weights.length) return;
      function finishClear(ok) {
        if (!ok) return;
        A.weights=[]; persist(); renderWeights(); renderPrefix(); updateArtistRows(); renderContext(); toast('已清空画师串');
      }
      if (typeof uiConfirm === 'function') {
        uiConfirm('下方目录会取消高亮，画师串前缀将被清空；主体提示词和已测试出的图片保留。', {title:'清空已选画师？', message:'目录高亮和画师串前缀将清空；主体提示词与已生成图片保留。', confirmText:'清空画师', cancelText:'保留', danger:true, tone:'danger'}).then(finishClear);
      }
    });
    E('alBody').value = A.body;
    E('alBody').addEventListener('input', function () { A.body = E('alBody').value; persist(); renderPrefix(); });
    E('alNeg').value = A.neg;
    E('alNeg').addEventListener('input', function () { A.neg = E('alNeg').value; persist(); });
    ['alModel','alWidth','alHeight'].forEach(function (id) {
      var el = E(id); if (!el) return;
      if (id === 'alWidth') el.value = String(A.w); else if (id === 'alHeight') el.value = String(A.h);
      el.addEventListener('change', function () { if (id === 'alModel') { A.model = el.value; renderModelHint(); } else if (id === 'alWidth') A.w = Number(el.value); else A.h = Number(el.value); persist(); });
    });
    // Native selects stay native here so their menus also work when the page is rendered outside Android.
    E('alGenerate').addEventListener('click', generate);
    E('alStop').addEventListener('click', stopGenerate);
    E('alSave').addEventListener('click', saveResult);
    E('alRetry').onclick = function () { generate(true); };
    E('alRefreshBalance').addEventListener('click', refreshLabAccount);
    E('alMore').addEventListener('click', showMoreArtists);
    E('alCollapse').addEventListener('click', collapseArtistList);
    E('alWeightsMore').addEventListener('click', toggleWeightsExpanded);
    E('alSavePreset').addEventListener('click', savePreset);
    E('alDeletePreset').addEventListener('click', deletePreset);
    E('alApplyPreset').addEventListener('click', function () {
      var item = A.presets.find(function (p) { return p.id === E('alPresetSelect').value; });
      if (item) applyPreset(item);
    });
    E('alImportDraw').addEventListener('click', function () { importToDraw(); });
    if (window.deskTools?.artistTarget) {
      E('alImportDraw').textContent = '导入快捷绘图';
      E('alImportDraw').insertAdjacentHTML('afterend', '<button type="button" class="al-import-draft" id="alImportLocal">导入本机工作流</button>');
      E('alImportLocal').onclick = function () { importToDraw(null, true); };
    }
    E('alImportResult').addEventListener('click', function () { if (A.result) importToDraw(A.result); });
    E('alRestoreTrial').onclick = function () { restoreTrial(A.result, false); };
    E('alRestoreParams').onclick = function () { restoreTrial(A.result, true); };
    E('alArtistHistoryCard').addEventListener('toggle', function () { if (this.open) renderLabHistory(true); });
    E('alHistoryMore').addEventListener('click', function () { historyVisible += 12; StudioMotion.resize(E('alArtistHistory'), renderLabHistory); });
    E('alHistoryLess').addEventListener('click', function () {
      historyVisible = 3; StudioMotion.resize(E('alArtistHistory'), renderLabHistory);
      revealLabSection('alArtistHistoryCard');
    });
    E('alPresetSelect').addEventListener('change', function () {
      var item = A.presets.find(function (p) { return p.id === E('alPresetSelect').value; });
      E('alDeletePreset').disabled = !item;
      E('alApplyPreset').disabled = !item;
      if (item) applyPreset(item);
    });
    E('alPresetCategoryFilter').addEventListener('change', function () {
      A.presetCategoryFilter = E('alPresetCategoryFilter').value;
      E('alPresetCategory').value = A.presetCategoryFilter;
      persist(); renderPresets();
    });
    E('alClearHistory').addEventListener('click', function () {
      function confirmClear(ok) { if (ok) clearLabHistory(); }
      uiConfirm('将删除 ' + A.history.length + ' 张试画记录。相册和绘画台历史保留。', {title:'清空试验台历史？', confirmText:'清空', cancelText:'保留', danger:true}).then(confirmClear);
    });
    syncOptions(); updateBalance(false);
    if (typeof updateLabSpec === 'function') updateLabSpec();
  }
  window.alOpen = function () {
    if (!A.ready) init();
    if (!A.ready) { toast('画师目录未能载入'); return; }
    if (document.body.dataset.page !== 'artists') showPage('artists');
    else { syncOptions(); updateBalance(false); syncBusyUi(); }
  };
  // app.js owns navigation and calls artistLabOnShow after the page is displayed. Artist lab avoids duplicate requests when it is the active generator. 
  // A hardware Back press on the lab returns to drawing. Dialogs still take priority.
  var previousAndroidBack = window.onAndroidBack;
  if (typeof previousAndroidBack === 'function') {
    window.onAndroidBack = function () {
      var dialog = document.querySelector('.al-dialog[open]');
      if (dialog) { dialog.close(); return; }
      if (typeof window.uiDialogIsOpen === 'function' && window.uiDialogIsOpen()) {
        if (typeof window.uiCancelDialog === 'function') window.uiCancelDialog();
        return;
      }
      if (document.body.dataset.page === 'artists') { showPage('draw'); return; }
      return previousAndroidBack.apply(this, arguments);
    };
  }
  window.artistLabOnShow = function () {
    if (!A.ready) init();
    if (!A.ready) return;
    loadAliases();
    syncOptions(); updateBalance(false);
    if (!A.generating) Promise.resolve(refreshLabAccount(false));
    renderContext(); renderPrefix(); renderLabHistory(true); syncBusyUi();
    syncBackToTop();
  };
  window.AL = { state:A, prefix:prefixText, prompt:fullPrompt, generate:generate, stop:stopGenerate, refresh:refreshLabAccount, toggle:toggleArtist, syncOptions:syncOptions, nsfwStatus:nsfwStatus };
  // Initialize the catalogue only via alOpen / artistLabOnShow. Even idle
  // callbacks can run during an animation on the drawing page.
})();
