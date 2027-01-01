/* Local drafts: no API settings, tokens, uploaded files or other temporary URLs. */
window.StudioDrafts = (() => {
  'use strict';
  const key = id => 'studio_draft_v1:' + JSON.stringify(id);
  const label = t => t ? '草稿 · ' + new Date(t).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '';
  function read(id) {
    try {
      const record=JSON.parse(localStorage.getItem(key(id)) || 'null');
      if (record && Number.isFinite(record.time) && record.fields && typeof record.fields==='object') return record;
    } catch {}
    return null;
  }
  function write(id,fields) {
    const time=Date.now();
    try {
      if (Object.keys(fields).length) localStorage.setItem(key(id),JSON.stringify({time,fields}));
      else localStorage.removeItem(key(id));
      return Object.keys(fields).length ? label(time) : '';
    } catch { return '草稿未保存 · 请检查空间'; }
  }
  const identity=f=>[f.role,f.type,f.name].join(':');
  function saveFlow(id,fields,values) {
    const entries={};
    for (const f of fields) {
      if (f.role==='image' || !Object.hasOwn(values,f.id) || /password|api[_-]?key|secret|token/i.test(f.name)) continue;
      entries[f.id]={kind:identity(f),value:values[f.id]};
    }
    return write(id,entries);
  }
  function flow(id,fields) {
    const record=read(id),values={},skipped=[];
    for (const [k,entry] of Object.entries(record?.fields || {})) {
      const f=fields.find(f=>f.id===k),v=entry?.value;
      if (!f || f.role==='image' || identity(f)!==entry?.kind || v==null ||
        (f.type==='choice' && !f.options?.some(o=>String(o)===String(v))) ||
        (f.type==='bool' && typeof v!=='boolean') ||
        (f.type==='string' && typeof v!=='string') ||
        (['int','float'].includes(f.type) && (v==='' || !Number.isFinite(+v) || +v<f.min || +v>f.max ||
          f.type==='int' && !Number.isSafeInteger(+v)))) {
        skipped.push(f?.title || k); continue;
      }
      values[k]=v;
    }
    return {values,skipped,stamp:label(record?.time)};
  }
  return {read,write,saveFlow,flow,label};
})();

if (document.getElementById('posBox')) {
  document.addEventListener('DOMContentLoaded',()=>{
    const {read,write,label}=StudioDrafts;
    const bar=document.createElement('div'),status=document.createElement('span'),clear=document.createElement('button');
    bar.className='prompt-draft'; clear.type='button'; clear.className='chip small';
    clear.textContent='清除草稿'; bar.append(status,clear);
    const ordinary=['posBox','negBox'],dual=['baseBox','leftBox','rightBox','dualNegBox'];
    const id=()=>S.backend==='comfy' ? ['direct',S.host,$('wfBox')?.value || '__builtin__',!!S.isDual] : ['api'];
    let ids=[],current=null,last='',ready=false;
    const snapshot=()=>Object.fromEntries(ids.map(k=>[k,$(k).value]));
    const note=text=>{status.textContent=text;bar.hidden=!text;};
    function save() {
      if (!ready || !current || window.NaiStudio?.isActive()) return;
      const fields=snapshot(),encoded=JSON.stringify(fields);
      if (encoded===last) return;
      const message=write(current,Object.values(fields).some(Boolean)?fields:{});
      if (!message.includes('未保存')) last=encoded;
      note(message);
    }
    function change() {
      const next=id();
      if (JSON.stringify(current)===JSON.stringify(next)) return;
      save();
      ready=false;current=next;
      ids=S.isDual ? dual : ordinary;
      $(S.isDual?'dualPrompt':'singlePrompt').append(bar);
      const record=read(current);
      for (const k of ids) $(k).value=typeof record?.fields[k]==='string' ? record.fields[k] : '';
      last=JSON.stringify(snapshot());
      note(label(record?.time));
      updateCounts();ready=true;
    }
    clear.onclick=async()=>{
      const old=current;
      if (!await uiConfirm('仅清空当前模式的提示词，历史作品不受影响。',{title:'清除草稿？',confirmText:'清除',danger:true}) || old!==current) return;
      for (const k of ids) $(k).value='';
      last='';save();updateCounts();
    };
    window.PromptDraft={save,change};
    change();
    for (const k of [...ordinary,...dual]) $(k)?.addEventListener('input',save);
    window.addEventListener('pagehide',save);
    document.addEventListener('visibilitychange',()=>{if (document.hidden) save();});
  },{once:true});
}
