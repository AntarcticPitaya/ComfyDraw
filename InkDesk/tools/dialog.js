/* ============================================================
   绘图台 v6.4 · 站内确认 / 输入弹层
   ------------------------------------------------------------
   取代 WebView 原生 confirm / prompt / AlertDialog 的旧式系统弹窗。
   所有 API 均为异步 Promise；界面与 App 深色卡片保持一致。
   ============================================================ */
(function () {
  'use strict';

  let state = null;
  const icons = {
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 10.5v6M12 7.4v.2"/></svg>',
    danger: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l9.2 16H2.8L12 3z"/><path d="M12 9v5M12 17.2v.2"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20l4.2-1 10.9-10.9a2.2 2.2 0 0 0-3.1-3.1L5.1 15.9 4 20z"/><path d="M13.8 7.2l3 3"/></svg>',
    exit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5"/><path d="M14 8l4 4-4 4M18 12H8"/></svg>',
  };

  function build() {
    if (document.getElementById('uiDialogMask')) return;
    const mask = document.createElement('div');
    mask.id = 'uiDialogMask';
    mask.className = 'ui-dialog-mask';
    mask.setAttribute('aria-hidden', 'true');
    mask.innerHTML =
      '<div class="ui-dialog-card" role="alertdialog" aria-modal="true" aria-labelledby="uiDialogTitle" aria-describedby="uiDialogMessage">' +
        '<div class="ui-dialog-head">' +
          '<div class="ui-dialog-icon" id="uiDialogIcon"></div>' +
          '<div class="ui-dialog-copy"><div class="ui-dialog-title" id="uiDialogTitle"></div><div class="ui-dialog-message" id="uiDialogMessage"></div></div>' +
        '</div>' +
        '<div class="ui-dialog-input-wrap" id="uiDialogInputWrap"><input type="text" id="uiDialogInput" autocomplete="off" maxlength="80"></div>' +
        '<div class="ui-dialog-actions">' +
          '<button type="button" class="ui-dialog-btn cancel" id="uiDialogCancel"></button>' +
          '<button type="button" class="ui-dialog-btn confirm" id="uiDialogConfirm"></button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(mask);
    mask.addEventListener('click', function (e) { if (e.target === mask) settle(false); });
    document.getElementById('uiDialogCancel').addEventListener('click', function () { settle(false); });
    document.getElementById('uiDialogConfirm').addEventListener('click', function () { settle(true); });
    const input = document.getElementById('uiDialogInput');
    input.addEventListener('input', function (e) {
      state = state || {};
      if (state && state.input) state.input.value = input.value;
    });
    document.addEventListener('keydown', function (e) {
      if (!state) return;
      if (e.key === 'Escape') { e.preventDefault(); settle(false); }
      else if (e.key === 'Enter' && !e.isComposing) {
        if (state.type === 'prompt' || !state.danger) { e.preventDefault(); settle(true); }
      }
    }, true);
  }

  function open(options) {
    build();
    if (state) settle(false);
    const mask = document.getElementById('uiDialogMask');
    const card = mask.querySelector('.ui-dialog-card');
    const icon = document.getElementById('uiDialogIcon');
    const title = document.getElementById('uiDialogTitle');
    const message = document.getElementById('uiDialogMessage');
    const inputWrap = document.getElementById('uiDialogInputWrap');
    const input = document.getElementById('uiDialogInput');
    const cancel = document.getElementById('uiDialogCancel');
    const confirm = document.getElementById('uiDialogConfirm');
    const type = options.type || 'confirm';
    const danger = !!options.danger;
    const tone = options.tone || (type === 'prompt' ? 'edit' : (danger ? 'danger' : 'info'));
    mask.dataset.tone = tone;
    card.className = 'ui-dialog-card' + (danger ? ' danger' : '') + (type === 'prompt' ? ' prompt' : '');
    icon.className = 'ui-dialog-icon ' + tone;
    icon.innerHTML = icons[options.icon || tone] || icons.info;
    title.textContent = options.title || (type === 'prompt' ? '请输入内容' : '请确认操作');
    message.textContent = String(options.message || '');
    message.style.display = options.message ? 'block' : 'none';
    inputWrap.style.display = type === 'prompt' ? 'block' : 'none';
    input.value = options.defaultValue || '';
    input.placeholder = options.placeholder || '';
    input.maxLength = Number(options.maxLength) || 80;
    cancel.textContent = options.cancelText || '取消';
    confirm.textContent = options.confirmText || (type === 'prompt' ? '确定' : '确认');
    confirm.className = 'ui-dialog-btn confirm' + (danger ? ' danger' : '');
    cancel.style.display = options.hideCancel ? 'none' : 'inline-flex';
    mask.setAttribute('aria-hidden', 'false');
    return new Promise(function (resolve) {
      state = { resolve: resolve, type: type, danger: danger, input: input };
      requestAnimationFrame(function () {
        mask.classList.add('show');
        setTimeout(function () {
          if (!state) return;
          try {
            if (type === 'prompt') { input.focus(); input.select(); }
            // Keep confirmation focus off the mobile IME. The safe action is preselected for danger dialogs.
            else if (danger) cancel.focus({preventScroll:true});
            else confirm.focus({preventScroll:true});
          } catch (e) { }
        }, 120);
      });
    });
  }

  function settle(confirmed) {
    if (!state) return;
    const current = state;
    state = null;
    const mask = document.getElementById('uiDialogMask');
    if (mask) mask.classList.remove('show');
    setTimeout(function () {
      if (!state && mask) mask.setAttribute('aria-hidden', 'true');
    }, 230);
    let value = confirmed;
    if (current.type === 'prompt') value = confirmed ? current.input.value : null;
    current.resolve(value);
  }

  window.uiConfirm = function (message, options) {
    options = options || {};
    return open({
      type: 'confirm', message: message, title: options.title || '请确认操作',
      confirmText: options.confirmText || '确认', cancelText: options.cancelText || '取消',
      danger: !!options.danger, tone: options.tone, icon: options.icon,
    }).then(function (v) { return !!v; });
  };

  window.uiPrompt = function (message, defaultValue, options) {
    options = options || {};
    return open({
      type: 'prompt', message: message, title: options.title || '请输入内容',
      confirmText: options.confirmText || '确定', cancelText: options.cancelText || '取消',
      defaultValue: defaultValue || '', placeholder: options.placeholder || '',
      maxLength: options.maxLength || 80,
    });
  };

  window.uiAlert = function (message, options) {
    options = options || {};
    return open({
      type: 'alert', message: message, title: options.title || '提示',
      confirmText: options.confirmText || '知道了', hideCancel: true,
      tone: options.tone || 'info', icon: options.icon,
    }).then(function () { });
  };

  window.uiDialogIsOpen = function () { return !!state; };
  window.uiCancelDialog = function () { settle(false); };

  // Match the order of the visible overlays. Nested editors close before their managers.
  window.closeTopLayer = function () {
    if (state) { settle(false); return true; }
    if (typeof CS_PICKER !== 'undefined' && CS_PICKER) { closePicker(); return true; }
    const closeLayers = [
      ['llmImageViewer', 'llmCloseImageViewer'], ['histViewer', 'closeHistViewer'],
      ['llmSkillEditorSheet', 'llmCloseSkillEditor'], ['llmBuiltinSkillSheet', 'llmCloseBuiltinSkill'],
      ['llmSkillSheet', 'llmCloseSkillManager'], ['llmCardSheet', 'llmCloseCardManager'],
      ['llmWorldbookSheet', 'llmCloseWorldbookManager'], ['llmInjectSheet', 'llmCloseInjectEditor'],
      ['loraSheet', 'closeLoraPanel']
    ];
    for (const [id, close] of closeLayers) {
      const el = document.getElementById(id);
      if (el && el.classList.contains('show') && typeof window[close] === 'function') {
        window[close]();
        return true;
      }
    }
    return false;
  };
  window.onAndroidBack = function () {
    if (window.closeTopLayer()) return;
    if (document.body.dataset.page === 'settings') {
      const previous = window._studioSettingsReturnPage;
      window.showPage(previous && previous !== 'settings' ? previous : 'draw');
      return;
    }
    window.uiConfirm('退出后未发送的输入会丢失，已保存的会话、人物卡和设置不受影响。', {
      title: '退出绘图台？', message: '退出后未发送的输入会丢失，已保存的会话、人物卡和设置不受影响。',
      confirmText: '退出', cancelText: '继续使用', danger: true, tone: 'danger', icon: 'exit',
    }).then(function (ok) {
      if (ok && window.AndroidBridge && typeof window.AndroidBridge.exitApp === 'function') {
        window.AndroidBridge.exitApp();
      }
    });
  };
})();
