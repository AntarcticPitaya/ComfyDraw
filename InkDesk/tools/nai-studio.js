/* Shared editor for mobile and desktop. Only the selected card receives positive shortcuts. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const tags = window.NaiTags;
  const STORAGE = 'comfydraw_nai_studio_v1';
  const LIMIT = 22;
  let enabled = false, assist = false;
  let base = '', negative = '', target = 'base', characters = [], nextId = 1;
  let lastExport = null;
  let actionTags;

  const character = id => characters.find(c => c.id === id);
  const label = c => c.name || 'Character ' + (characters.indexOf(c) + 1);
  const targetLabel = () => target === 'base' ? 'Base' : label(character(target));
  const targetBox = isNeg => isNeg ? $('naiNegative') : target === 'base' ? $('naiBase') : $('nai-' + target);
  const selectedCard = () => targetBox(false).closest('.nai-card');

  function save() {
    try {
      localStorage.setItem(STORAGE, JSON.stringify({ version:1, enabled, assist, base, negative, characters, target, nextId }));
    } catch (_) { /* The in-memory draft remains usable when storage is full. */ }
  }

  function appendCharacter(positive = '') {
    if (characters.length >= LIMIT) return;
    characters.push({ id:'character-' + nextId++, name:'', positive });
  }

  function restore(data) {
    base = String(data.base || '');
    negative = String(data.negative || '');
    characters = [];
    nextId = 1;
    const list = Array.isArray(data.characters) ? data.characters : [];
    for (const item of list.slice(0, LIMIT)) {
      const id = String(item?.id || '');
      const valid = /^character-[1-9]\d{0,7}$/.test(id) && !character(id);
      if (valid) nextId = Math.max(nextId, Number(id.slice(10)) + 1);
      const name = String(item?.name || '').slice(0, 32);
      characters.push({
        id:valid ? id : 'character-' + nextId++,
        name:name === 'Character ' + (characters.length + 1) ? '' : name,
        positive:String(item?.positive || '')
      });
    }
    const active = data.active || data.target;
    target = character(active) ? active : 'base';
  }

  function snapshot() {
    if (!enabled) return null;
    return {
      mode:'nai-v5-multichar', model:selectedApiModel(), base, negative, active:target,
      characters:characters.map(c => ({ ...c, name:label(c) }))
    };
  }

  function applySnapshot(data) {
    restore(data);
    selectApiModel(data.model || 'nai-diffusion-5-full');
    enabled = true;
    render();
    save();
  }

  function expandForCount() {
    const wanted = Math.min(tags.count(base), LIMIT);
    if (wanted <= characters.length) return;
    while (characters.length < wanted) appendCharacter();
    renderCharacters();
  }

  // Presets and chat can set .value directly before calling updateCounts().
  function capture() {
    if (!enabled) return;
    const oldBase = base;
    base = $('naiBase').value;
    negative = $('naiNegative').value;
    for (const c of characters) c.positive = $('nai-' + c.id).value;
    if (oldBase !== base && tags.count(oldBase) !== tags.count(base)) expandForCount();
    save();
  }

  function tagSets() {
    return [targetBox(false), targetBox(true)].map(box => new Set(tags.keys(box.value)));
  }
  function selectedTag(set, text) {
    const keys = tags.keys(text);
    return keys.length > 0 && keys.every(k => set.has(k));
  }
  function toggleTag(raw, isNeg) {
    const box = targetBox(isNeg);
    // Composite chips add only the missing parts, or remove all if fully selected.
    const selected = selectedTag(new Set(tags.keys(box.value)), raw);
    box.value = tags.toggle(box.value, raw, !selected);
    updateCounts();
  }

  function updateTagContext() {
    const query = $('tagSearch').value.trim();
    const neg = !query && S.inlineCat === '负面词';
    const scope = shortcutScope();
    $('tagContext').textContent = neg
      ? '负面词 → 全局负向提示词'
      : scope
        ? '提示词辅助 · 仅显示可填入 ' + targetLabel() + ' 的词'
        : query
          ? '搜索结果 · 写入 ' + targetLabel() + ' · 负面词写入全局负向提示词'
          : '快捷词 → ' + targetLabel() + '　·　负面词单独写入';
    $('naiAssistTagline').textContent = scope
      ? '仅显示适合填入 ' + targetLabel() + ' 的词'
      : '关闭 · 显示完整词库';
  }

  function shortcutScope() {
    return enabled && assist ? (target === 'base' ? 'base' : 'character') : null;
  }

  function toggleAssist() {
    if (!enabled) return;
    assist = !assist;
    save();
    $('naiTagAssist').setAttribute('aria-checked', String(assist));
    updateTagContext();
    window.dispatchEvent(new Event('nai-tag-filter-change'));
  }

  function highlight() {
    for (const card of $('naiPromptPanel').querySelectorAll('[data-nai-target]')) {
      const on = card.dataset.naiTarget === target;
      card.classList.toggle('is-target', on);
      card.querySelector('.nai-title').setAttribute('aria-pressed', String(on));
      card.querySelector('.nai-current').hidden = !on;
    }
    $('naiRouteHint').textContent = '快捷词 → ' + targetLabel();
    if (document.body.dataset.page === 'tags') updateTagContext();
  }

  function selectCard(e) {
    if (e.target.closest('.nai-remove, .nai-rename')) return;
    const card = e.target.closest('[data-nai-target]');
    if (!card || target === card.dataset.naiTarget) return;
    target = card.dataset.naiTarget;
    highlight();
    save();
  }

  function reveal() {
    selectedCard().scrollIntoView({ block:'nearest' });
  }

  async function remove(c) {
    if (c.positive.trim() && !await uiConfirm('将同时移除这个角色的提示词。', {
      title:'删除 ' + label(c) + '？', confirmText:'删除', danger:true
    })) return;
    characters = characters.filter(x => x !== c);
    if (target === c.id) target = 'base';
    renderCharacters();
    save();
  }

  async function rename(c) {
    const name = await uiPrompt('留空时使用默认编号。', c.name, {
      title:'角色名称', placeholder:label(c), maxLength:32, confirmText:'保存'
    });
    if (name == null) return;
    c.name = name.trim();
    renderCharacters();
    save();
  }

  function renderCharacters() {
    const group = $('naiCharacters');
    group.replaceChildren();
    for (const c of characters) {
      const card = $('naiCharacterTemplate').content.firstElementChild.cloneNode(true);
      card.dataset.naiTarget = c.id;
      const area = card.querySelector('textarea');
      area.id = 'nai-' + c.id;
      area.dataset.char = c.id;
      area.value = c.positive;
      area.setAttribute('aria-label', label(c) + ' 提示词');
      const title = card.querySelector('.nai-title');
      title.textContent = label(c);
      title.setAttribute('aria-controls', area.id);
      const edit = card.querySelector('.nai-rename'), del = card.querySelector('.nai-remove');
      edit.setAttribute('aria-label', '重命名 ' + label(c));
      del.setAttribute('aria-label', '删除 ' + label(c));
      edit.onclick = () => rename(c);
      del.onclick = () => remove(c);
      group.append(card);
    }
    $('naiAddCharacter').disabled = characters.length >= LIMIT;
    renderRelationSelectors();
    highlight();
  }

  function renderRelationSelectors() {
    const from = $('naiSource'), to = $('naiReceiver');
    for (const sel of [from, to]) {
      const old = sel.value;
      sel.disabled = characters.length < (sel === to ? 2 : 1);
      sel.nextElementSibling.inert = sel.disabled;
      if (sel.disabled) sel.replaceChildren(new Option('待添加', ''));
      else sel.replaceChildren(...characters.map(c => new Option(label(c), c.id)));
      if (character(old) && (sel !== to || old !== from.value)) sel.value = old;
      else if (sel === to && characters.length > 1) sel.value = characters.find(c => c.id !== from.value).id;
      sel._syncLabel?.();
    }
    syncPair();
  }

  function syncPair() {
    const from = $('naiSource'), to = $('naiReceiver');
    const invalid = !from.value || !to.value || from.value === to.value;
    $('naiAddRelation').disabled = $('naiSwap').disabled = invalid;
    $('naiPairHint').textContent = characters.length < 2 ? '请先添加至少两位角色' : '请选择两个不同角色';
    $('naiPairHint').hidden = !invalid;
    if (!actionTags) initActionPicker();
  }

  function initActionPicker() {
    const input = $('naiAction'), search = $('naiActionSearch'), list = $('naiActionTags');
    actionTags = (window.PROMPT_TAGS || [])
      .filter(t => tags.classify(t).scope === 'interaction')
      .sort((a, b) => Number(b.c === '姿势') - Number(a.c === '姿势'));

    function highlightAction() {
      const current = tags.key(input.value);
      for (const chip of list.querySelectorAll('button')) {
        chip.setAttribute('aria-pressed', String(tags.key(chip.dataset.en) === current));
      }
    }

    function renderActions() {
      const query = tags.key(search.value);
      const items = document.createDocumentFragment();
      for (const tag of actionTags) {
        if (query && !tag.zh.includes(query) && !tags.key(tag.en).includes(query)) continue;
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.textContent = tag.zh;
        chip.title = chip.dataset.en = tag.en;
        chip.onclick = () => {
          input.value = tag.en;
          highlightAction();
        };
        items.append(chip);
      }
      list.replaceChildren(items);
      if (!list.childElementCount) list.textContent = '未找到互动词，可在下方自填英文标签';
      list.scrollTop = 0;
      highlightAction();
    }

    search.addEventListener('input', renderActions);
    input.addEventListener('input', highlightAction);
    renderActions();
  }

  function addRelation() {
    const from = character($('naiSource').value), to = character($('naiReceiver').value);
    const action = $('naiAction').value.trim();
    if (!from || !to || from === to) return toast('请选择两个不同角色');
    // Only catalog shortcuts can combine actions; each part needs its own role prefix.
    const builtIn = actionTags.some(tag => tag.en === action);
    if (!action || /[|#]/.test(action) || (!builtIn && /[,，、;；]/.test(action))) {
      return toast('请填写单个互动标签，例如 hugging');
    }
    const parts = tags.split(action);
    from.positive = tags.toggle(from.positive, parts.map(part => 'source#' + part).join(', '), true);
    to.positive = tags.toggle(to.positive, parts.map(part => 'target#' + part).join(', '), true);
    renderCharacters();
    save();
    toast('已添加互动：' + label(from) + ' → ' + label(to));
  }

  function render() {
    document.body.classList.toggle('nai-enabled', enabled);
    $('naiModeButton').setAttribute('aria-pressed', String(enabled));
    $('naiPromptPanel').hidden = !enabled;
    $('naiAssistBar').hidden = !enabled;
    $('naiTagAssist').setAttribute('aria-checked', String(assist));
    $('singlePrompt').style.display = enabled || S.isDual ? 'none' : '';
    $('naiRouteHint').hidden = !enabled;
    $('naiStandardButton').setAttribute('aria-pressed', String(!enabled));
    if (!enabled) return;
    $('naiBase').value = base;
    $('naiNegative').value = negative;
    renderCharacters();
  }

  function enable() {
    if (enabled || !isApiMode()) return;
    const pos = $('posBox').value, neg = $('negBox').value;
    const changed = lastExport ? pos !== lastExport.pos : !!pos.trim();
    if (changed) {
      const blocks = pos.split('|');
      if (blocks.length > LIMIT + 1) return toast('提示词分段超过编辑器上限，请减少角色后再试');
      base = blocks.shift().trim();
      characters = [];
      target = 'base';
      blocks.forEach(text => appendCharacter(text.trim()));
    }
    if (lastExport || neg || changed) negative = neg;
    const count = Math.min(LIMIT, Math.max(1, tags.count(base)));
    while (characters.length < count) appendCharacter();
    if (!/^nai-diffusion-5-(full|curated)$/i.test(selectedApiModel())) selectApiModel('nai-diffusion-5-full');
    enabled = true;
    render();
    save();
  }

  function disable() {
    if (!enabled) return;
    // Preserve empty middle slots when returning to the ordinary prompt editor.
    const blocks = [base, ...characters.map(c => c.positive)];
    while (blocks.length > 1 && !blocks[blocks.length - 1].trim()) blocks.pop();
    $('posBox').value = blocks.join(' | ');
    $('negBox').value = negative;
    lastExport = { pos:$('posBox').value };
    enabled = false;
    render();
    save();
    updateCounts();
  }

  function mount() {
    const panel = $('naiPromptPanel');
    $('naiModeButton').onclick = enable;
    $('naiStandardButton').onclick = disable;
    $('naiTagAssist').onclick = toggleAssist;
    panel.addEventListener('click', selectCard);
    panel.addEventListener('focusin', selectCard);
    panel.addEventListener('input', e => {
      if (e.target.matches('textarea')) updateCounts();
    });
    $('naiAddCharacter').onclick = () => {
      appendCharacter();
      renderCharacters();
      save();
      $('naiCharacters').lastElementChild?.scrollIntoView({ block:'nearest' });
    };
    $('naiAddRelation').onclick = addRelation;
    for (const id of ['naiSource','naiReceiver']) {
      const sel = $(id);
      enhanceSelect(sel, { compact:true, title:sel.getAttribute('aria-label') });
      sel.addEventListener('change', syncPair);
    }
    $('naiSwap').onclick = () => {
      const from = $('naiSource'), to = $('naiReceiver');
      [from.value, to.value] = [to.value, from.value];
      from._syncLabel();
      to._syncLabel();
    };
    try {
      const data = JSON.parse(localStorage.getItem(STORAGE));
      if (data?.version === 1) {
        assist = !!data.assist;
        restore(data);
        enabled = !!data.enabled && isApiMode();
      }
    } catch (_) { /* Broken or unavailable storage must not disable drawing. */ }
    render();
  }

  window.NaiStudio = {
    isActive:() => enabled, snapshot, applySnapshot, disable,
    targetBox, targetLabel, capture, toggleTag, tagSets, selectedTag, updateTagContext, shortcutScope, reveal
  };
  document.addEventListener('DOMContentLoaded', mount, { once:true });
})();
