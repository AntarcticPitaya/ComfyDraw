/* ============================================================
   自定义下拉选择器（替换原生 <select>，深色现代化）
   ============================================================ */

let CS_PICKER = null;   // 当前打开的选择器

/** 给某个 select 套上自定义外观 */
function enhanceSelect(sel, opts) {
  opts = opts || {};
  if (!sel || sel._enhanced) return;
  sel._enhanced = true;

  // 隐藏原生 select，但保留它作为数据源
  sel.style.display = 'none';

  // 创建显示按钮
  const btn = document.createElement('div');
  btn.className = 'cselect' + (opts.compact ? ' compact' : '');
  btn.setAttribute('role', 'button');
  btn.setAttribute('tabindex', '0');

  const label = document.createElement('span');
  label.className = 'cselect-label';

  const arrow = document.createElement('span');
  arrow.className = 'cselect-arrow';
  arrow.innerHTML = '<svg width="10" height="6" viewBox="0 0 10 6"><path d="M0 0h10L5 6z" fill="currentColor"/></svg>';

  btn.appendChild(label);
  btn.appendChild(arrow);

  sel.parentNode.insertBefore(btn, sel.nextSibling);

  const syncLabel = () => {
    const cur = sel.options[sel.selectedIndex];
    label.textContent = cur ? cur.textContent : (opts.placeholder || '请选择');
    btn.classList.toggle('disabled', sel.disabled);
  };
  sel._syncLabel = syncLabel;
  syncLabel();

  // 点击打开选择弹层
  btn.onclick = () => {
    if (sel.disabled) return;
    openPicker(sel, btn, opts.title || '');
  };

  // 原 select 变化时同步显示
  sel.addEventListener('change', syncLabel);
}

/** 打开底部选择弹层 */
function openPicker(sel, btn, title) {
  closePicker();

  const mask = document.createElement('div');
  mask.className = 'picker-mask';
  mask.onclick = closePicker;

  const sheet = document.createElement('div');
  sheet.className = 'picker-sheet';

  // 手柄
  const handle = document.createElement('div');
  handle.className = 'picker-handle';
  sheet.appendChild(handle);

  // 标题栏
  if (title) {
    const head = document.createElement('div');
    head.className = 'picker-head';
    head.textContent = title;
    sheet.appendChild(head);
  }

  // 选项列表
  const list = document.createElement('div');
  list.className = 'picker-list';

  for (let i = 0; i < sel.options.length; i++) {
    const opt = sel.options[i];
    const item = document.createElement('div');
    item.className = 'picker-item' + (i === sel.selectedIndex ? ' on' : '');

    const txt = document.createElement('span');
    txt.className = 'picker-item-text';
    txt.textContent = opt.textContent;

    const check = document.createElement('span');
    check.className = 'picker-check';
    check.innerHTML = '<svg width="16" height="12" viewBox="0 0 16 12"><path d="M1 6l4.5 4.5L15 1" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    item.appendChild(txt);
    item.appendChild(check);

    item.onclick = () => {
      sel.selectedIndex = i;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      if (sel._syncLabel) sel._syncLabel();
      closePicker();
    };

    list.appendChild(item);
  }
  sheet.appendChild(list);

  document.body.appendChild(mask);
  document.body.appendChild(sheet);

  // 入场动画
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (!CS_PICKER || CS_PICKER.sheet !== sheet) return;
      mask.classList.add('show');
      sheet.classList.add('show');
    });
  });

  // 滚动到选中项
  setTimeout(() => {
    if (!CS_PICKER || CS_PICKER.sheet !== sheet) return;
    const on = list.querySelector('.picker-item.on');
    if (on) on.scrollIntoView({ block: 'center', behavior: 'instant' });
  }, 50);

  CS_PICKER = { mask, sheet };
}

function closePicker() {
  if (!CS_PICKER) return;
  const { mask, sheet } = CS_PICKER;
  CS_PICKER = null;

  mask.classList.remove('show');
  sheet.classList.remove('show');
  setTimeout(() => {
    if (mask.parentNode) mask.remove();
    if (sheet.parentNode) sheet.remove();
  }, 300);
}
