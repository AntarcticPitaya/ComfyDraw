(() => {
  if (!document.body.classList.contains('desk-desktop')) return;
  const chat = document.getElementById('page-chat');
  const badge = document.getElementById('llmSessionBadge');
  if (!chat || !badge || chat.querySelector('.desk-conversations')) return;

  const rail = document.createElement('aside');
  rail.className = 'desk-conversations';
  rail.setAttribute('aria-label','当前角色的会话记录');
  rail.innerHTML = '<button type="button" class="btn primary desk-new-chat">＋ 新建会话</button>' +
    '<div class="desk-session-title">会话记录 <span></span></div>' +
    '<div class="llm-sessions-list"></div>';
  const list = rail.querySelector('.llm-sessions-list');
  const count = rail.querySelector('.desk-session-title span');
  rail.querySelector('.desk-new-chat').onclick = () => llmNewChat();
  chat.prepend(rail);

  // The existing UI updates the mode badge on every commit or session switch,
  // but not for each streaming token. Keep the manager dialog independent.
  const wide = matchMedia('(min-width:820px)');
  const rows = new Map();
  function render() {
    if (!wide.matches || !chat.classList.contains('active')) return;
    const current = llmModeStore(LLM_STATE.activeMode, false);
    if (!current) return;
    const {sessions, activeSessionId} = current;
    const ids = new Set(sessions.map(s => s.id));
    for (const [id, row] of rows) {
      if (!ids.has(id)) { row.remove(); rows.delete(id); }
    }
    count.textContent = String(sessions.length);
    sessions.forEach((s, index) => {
      let row = rows.get(s.id);
      if (!row) {
        row = document.createElement('div');
        row.className = 'llm-session-row';
        row.innerHTML = '<button type="button" class="llm-session-main"><b></b><span></span></button>' +
          '<button type="button" class="llm-session-delete" title="删除会话">×</button>';
        row.firstElementChild.onclick = () => llmSwitchSession(s.id);
        row.lastElementChild.onclick = () => llmDeleteSession(s.id);
        rows.set(s.id, row);
      }
      const main = row.firstElementChild;
      const selected = s.id === activeSessionId;
      row.classList.toggle('active', selected);
      main.setAttribute('aria-current', String(selected));
      main.title = main.firstElementChild.textContent = s.title || '新会话';
      row.lastElementChild.setAttribute('aria-label','删除会话：' + main.title);
      const turns = s.messages.filter(m => !m.greeting).length;
      main.lastElementChild.textContent = turns + ' 条消息 · ' + llmFormatSessionTime(s.activeAt || s.updatedAt || s.createdAt);
      if (list.children[index] !== row) list.insertBefore(row, list.children[index] || null);
    });
  }
  new MutationObserver(render).observe(badge, {childList:true});
  wide.addEventListener('change', render);
  render();
})();
