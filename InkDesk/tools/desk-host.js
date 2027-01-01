(() => {
  // This entry point is bundled only with Studio. Its markup already selects
  // the desktop grid before any scripts or artist catalogues are loaded.
  let outer = null;
  try {
    if (parent !== window && parent.location.origin === location.origin && parent.deskNavigation) outer = parent;
  } catch {}
  const active = () => document.body.dataset.page;
  const layers = () => !!(window.uiDialogIsOpen() || CS_PICKER || document.querySelector('.sheet.show,.hist-viewer.show,.llm-image-viewer.show'));
  function closeLayers() {
    while (layers() && window.closeTopLayer()) { /* nested skill editors */ }
  }
  function positive() {
    return S.isDual && S.activeBoxId==='dualNegBox' ? $('baseBox') : getActiveTextBox(false);
  }
  function syncPrompt() {
    const pos = positive(), neg = getActiveTextBox(true);
    $('deskPosLabel').textContent = window.NaiStudio?.isActive?.()
      ? window.NaiStudio.targetLabel()
      : (({baseBox:'整体画面',leftBox:'左侧人物',rightBox:'右侧人物'})[pos.id] || '正向提示词');
    for (const [field,source] of [[$('deskPos'),pos],[$('deskNeg'),neg]]) {
      if (field.value!==source.value) field.value=source.value;
    }
  }
  for (const id of ['deskPos','deskNeg']) {
    $(id).oninput = e => {
      const source = id==='deskPos' ? positive() : getActiveTextBox(true);
      source.value=e.target.value;
      source.dispatchEvent(new Event('input',{bubbles:true}));
      if (S.isDual) updateCounts();
    };
  }
  $('deskTransfer').onclick = $('deskTagTransfer').onclick = () => {
    const nai=window.NaiStudio?.snapshot();
    const parts=nai ? [{name:'Base',text:nai.base},...nai.characters.map((c,i)=>({
      name:'角色 '+(i+1)+' · '+c.name, text:c.positive
    }))] : S.isDual ? ['baseBox','leftBox','rightBox'].map((id,i)=>({
      name:['整体','左侧人物','右侧人物'][i],text:$(id).value
    })) : [{name:'正向提示词',text:positive().value}];
    const pos=parts.map(p=>p.text.trim()).filter(Boolean).join(', ');
    if (!pos) return toast('请先填写正向提示词');
    outer?.usePrompt(pos,nai ? nai.negative : getActiveTextBox(true).value,parts);
  };
  $('deskLocalFlows').onclick = () => outer?.openTools('studio');
  document.querySelectorAll('[data-desk-panel]').forEach(b=>{
    b.onclick=()=>outer?.deskNavigation.panel(b.dataset.deskPanel);
  });
  window.deskTools = {
    closeLayers, syncPrompt,
    artistTarget: outer?.deskNavigation.artistTarget,
    changed(name) {
      if (name==='tags') syncPrompt();
      outer?.deskNavigation.changed(name==='artists'?'lab':name);
    },
    navigate(name,trials) {
      const next=name==='lab'?'artists':name;
      if (next!==active()) showPage(next);
      if (trials) jumpLab('alArtistHistoryCard');
    }
  };
  new MutationObserver(() => {
    $('tagLibrary').scrollTop=0;
    syncPrompt();
  }).observe($('tagGroups'),{childList:true});
  $('tagPresetBtn').addEventListener('click',()=>{document.querySelector('.desk-categories').scrollTop=0;});
  // The desktop catalogue scrolls independently of the editor and results.
  const catalogue = $('alBrowser');
  const search = $('alSearch').closest('.al-search');
  const toolbar = document.createElement('div');
  toolbar.className = 'desk-artist-toolbar';
  search.before(toolbar);
  toolbar.append(search);
  const toTop = document.createElement('button');
  toTop.id = 'deskArtistTop';
  toTop.type = 'button';
  toTop.title = '回到画师目录顶部';
  toTop.setAttribute('aria-label', toTop.title);
  toTop.setAttribute('aria-controls', catalogue.id);
  toTop.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4h14M6 14l6-6 6 6M12 8v12"/></svg><span>置顶</span>';
  toolbar.append(toTop);
  function syncCatalogueTop() {
    const hidden = catalogue.scrollTop < 40;
    if (toTop.hidden !== hidden) toTop.hidden = hidden;
  }
  syncCatalogueTop();
  catalogue.addEventListener('scroll', syncCatalogueTop, {passive:true});
  toTop.addEventListener('click', e => {
    if (e.detail === 0) $('alSearch').focus({preventScroll:true});
    const smooth = catalogue.scrollTop <= catalogue.clientHeight &&
      document.body.classList.contains('page-motion-enabled') && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    catalogue.scrollTo({top:0, behavior:smooth ? 'smooth' : 'instant'});
  });
  $('alSearch').addEventListener('input',()=>{ catalogue.scrollTop=0; });
  document.addEventListener('keydown', e => {
    if (e.isComposing || e.defaultPrevented) return;
    if (e.key==='Escape' && layers()) {
      e.preventDefault(); e.stopImmediatePropagation();
      window.closeTopLayer();
      return;
    }
    if (layers()) return;
    if (e.ctrlKey && e.key.toLowerCase()==='k') {
      const search=({tags:'tagSearch',artists:'alSearch'})[active()];
      if (search) { e.preventDefault(); $(search).focus(); $(search).select(); }
    }
    if (e.ctrlKey && e.key==='Enter' && !e.repeat && !e.altKey && !e.shiftKey) {
      const button=active()==='draw' && e.target.matches('#posBox,#negBox,.dual-box,#naiPromptPanel textarea,#deskPos,#deskNeg') ? $('genBtn') :
                   active()==='artists' && e.target.matches('#alBody,#alNeg') ? $('alGenerate') : null;
      if (button && !button.disabled && !S.generating && !window.AL?.state.generating) {
        e.preventDefault(); button.click();
      }
    }
  },true);
  $('genBtn').title=$('alGenerate').title='在提示词框内按 Ctrl + Enter 生成';
  $('alSearch').title=$('tagSearch').title='Ctrl + K 搜索';
  const canAttach=()=>!layers() && (active()==='chat' || active()==='draw' && isApiMode());
  function attach(files) {
    if (active()==='chat') {
      if (LLM_STATE.generating) return toast('当前回复完成后可添加图片');
      llmPickChatImageChange({files});
    } else {
      if (S.generating) return toast('生成结束后可更换参考图');
      apiPickReferenceChange({files}).then(()=>{
        if (active()==='draw' && API_STATE.reference) $('apiImg2ImgCard').scrollIntoView({block:'nearest'});
      });
    }
  }
  document.addEventListener('paste', e=>{
    if (!canAttach()) return;
    const files=[...e.clipboardData.files].filter(f=>f.type.startsWith('image/'));
    if (files.length) {e.preventDefault();attach(files);}
  });
  document.addEventListener('dragover',e=>{
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect=canAttach()?'copy':'none';
    document.body.classList.toggle('desk-dropping',canAttach());
  });
  document.addEventListener('dragleave',e=>{if (!e.relatedTarget) document.body.classList.remove('desk-dropping');});
  document.addEventListener('drop',e=>{
    document.body.classList.remove('desk-dropping');
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    if (!canAttach()) return;
    const files=[...e.dataTransfer.files].filter(f=>f.type.startsWith('image/'));
    if (files.length) attach(files); else toast('请拖入图片文件');
  });
})();
