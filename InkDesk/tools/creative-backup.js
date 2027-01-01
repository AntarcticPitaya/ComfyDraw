/* Portable creative data only. Never copy storage wholesale, settings, pairing
   credentials, execution parameters, native paths, or automatic activation. */
(() => {
  'use strict';
  const panel=document.getElementById('uxSettingsCard');
  if (!panel || document.getElementById('creativeBackup')) return;
  const KEY={
    prompts:'comfy_custom_presets', lab:'comfydraw_artist_lab_v1',
    cards:'comfydraw_llm_imported_cards_v1', chats:'comfydraw_llm_sessions_v1',
    api:'studio_draft_v1:["api"]', nai:'comfydraw_nai_studio_v1'
  };
  const groups={prompts:'预设与快捷词',lab:'画师组合、收藏与备注',roles:'人物卡与对话',books:'世界书',drafts:'绘画草稿'};
  const MAX=48*1024*1024;
  const bytes=x=>new Blob([JSON.stringify(x)]).size;
  const size=n=>n<1024?n+' B':n<1048576?Math.ceil(n/1024)+' KB':(n/1048576).toFixed(1)+' MB';
  const error=msg=>{throw new Error(msg)};
  const check=ok=>ok || error('备份结构不正确或内容损坏，未导入。');
  const list=x=>{check(Array.isArray(x));return x;};
  const text=x=>{check(typeof x==='string');return x;};
  const name=x=>{check(text(x).trim());return x.trim();};
  const key=x=>name(x).normalize('NFKC').toLowerCase().replace(/\s+/g,' ');
  const strings=xs=>list(xs || []).map(text);
  const plain=x=>x && typeof x==='object' && !Array.isArray(x);
  const restricted=k=>['__proto__','constructor','prototype'].includes(k);
  const read=(k,fallback)=>JSON.parse(localStorage.getItem(k) ?? JSON.stringify(fallback));
  const id=prefix=>llmMakeLocalId(prefix);
  const fields=(x,keys)=>{
    const result={};
    for (const k of keys.split(' ')) if (x[k]!=null) {
      check(['string','number','boolean'].includes(typeof x[k]));
      result[k]=x[k];
    }
    return result;
  };
  // Detect truncated/edited JSON before preview. This checksum is for accidental
  // corruption, not authenticity; every field is independently restricted.
  function checksum(data) {
    const raw=JSON.stringify(data);
    let n=0;
    for(let i=0;i<raw.length;i++) n=(Math.imul(n,31)+raw.charCodeAt(i))>>>0;
    return n.toString(16).padStart(8,'0');
  }
  function libraryDB() {
    return new Promise((resolve,reject)=>{
      const r=indexedDB.open('comfydraw-worldbooks',1);
      r.onupgradeneeded=()=>r.result.createObjectStore('library');
      r.onerror=r.onblocked=()=>reject(Error('世界书存储不可用，请重试或取消勾选世界书。'));
      r.onsuccess=()=>resolve(r.result);
    });
  }
  async function getBooks() {
    const db=await libraryDB();
    try {
      return await new Promise((resolve,reject)=>{
        const r=db.transaction('library').objectStore('library').get('state');
        r.onerror=()=>reject(r.error);
        r.onsuccess=()=>resolve(r.result || {enabled:false,books:[]});
      });
    } finally {db.close();}
  }
  function presets(x) {
    const row=v=>({name:name(v.name),text:name(v.text)});
    return {pos:list(x.pos).map(row),neg:list(x.neg).map(row)};
  }
  function artists(x) {
    const favorites=strings(x.favorites).map(name);
    const notes=Object.fromEntries(Object.entries(x.notes || {}).filter(([k])=>!restricted(k))
      .map(([k,v])=>[name(k),name(v).slice(0,64)]));
    const presets=list(x.presets || []).map(p=>({
      name:name(p.name).slice(0,32),category:text(p.category || '').slice(0,24),
      weights:list(p.weights).map(w=>{
        check(Number.isFinite(w.weight) && w.weight>=.1 && w.weight<=2);
        return {name:name(w.name),weight:w.weight};
      })
    }));
    return {favorites,notes,presets};
  }
  function card(c) {
    const result={name:name(c.name)};
    for (const k of ['summary','description','personality','scenario','systemPrompt','postHistoryInstructions',
      'writingStyle','outputFormat','storyOutline','relationships','greeting','exampleDialogue']) result[k]=text(c[k] || '');
    result.tags=strings(c.tags);
    result.alternateGreetings=strings(c.alternateGreetings);
    result.isAdult=!!c.isAdult;
    result.worldBookEnabled=c.worldBookEnabled!==false;
    result.worldBookEntries=list(c.worldBookEntries || []).map((e,i)=>({
      id:'entry_'+i,title:text(e.title || ''),content:text(e.content),keywords:strings(e.keywords),
      ...fields(e,'enabled constant position depth order probability')
    }));
    return result;
  }
  function book(b) {
    return {name:name(b.name),entries:list(b.entries).map((e,i)=>({
      uid:i,key:strings(e.key),keysecondary:strings(e.keysecondary),
      comment:text(e.comment || ''),content:text(e.content),
      ...fields(e,'disable constant selective selectiveLogic order position depth probability useProbability caseSensitive matchWholeWords')
    }))};
  }
  function message(m,includeImages) {
    check(m.role==='assistant' || m.role==='user');
    const out={role:m.role,content:text(m.content),ts:Number(m.ts)||0,
      ...fields(m,'partial reverseResult greeting')};
    if (includeImages && m.images?.length) {
      check(list(m.images).length<=4);
      out.images=m.images.map(im=>{
        check(/^[\w.-]{1,160}$/.test(im.id) && !restricted(im.id));
        return {id:name(im.id),name:text(im.name || '参考图').slice(0,80),
          width:Number(im.width)||0,height:Number(im.height)||0};
      });
    }
    return out;
  }
  function session(s,includeImages) {
    check(list(s.messages).length<=60);
    return {title:text(s.title || '新会话'),createdAt:Number(s.createdAt)||0,
      updatedAt:Number(s.updatedAt)||0,messages:s.messages.map(m=>message(m,includeImages))};
  }
  function roles(cards,chats,includeImages) {
    const sessions=k=>list(chats.modes[k]?.sessions || []).filter(s=>s.messages.length).map(s=>session(s,includeImages));
    return [{card:null,sessions:sessions('prompt')},...list(cards).map(c=>({
      card:card(c),sessions:sessions('card:'+c.id)
    }))];
  }
  function nai(x) {
    const characters=list(x.characters || []).map(c=>({name:text(c.name || '').slice(0,32),positive:text(c.positive || '')}));
    check(characters.length<=22);
    return {base:text(x.base || ''),negative:text(x.negative || ''),characters};
  }
  const filled=x=>x.base || x.negative || x.characters.some(c=>c.name || c.positive);
  function drafts() {
    const other={pos:[],neg:[]}, result={other};
    const api=read(KEY.api,null)?.fields;
    if (api && (api.posBox || api.negBox)) result.api={posBox:text(api.posBox||''),negBox:text(api.negBox||'')};
    const n=nai(read(KEY.nai,{}));
    if (filled(n)) result.nai=n;
    // Host, fingerprint and installation path are embedded in workflow keys.
    // Only migrate the text, as ordinary presets with neutral labels.
    let index=0;
    for (let i=0;i<localStorage.length;i++) {
      const k=localStorage.key(i);
      if (!/^studio_draft_v1:\["(remote|desktop|direct)",/.test(k)) continue;
      const f=read(k,{}).fields || {};
      for (const [field,v] of Object.entries(f)) {
        const raw=typeof v==='string' ? v : v?.value;
        if (typeof raw!=='string' || !raw.trim()) continue;
        const kind=typeof v==='string' ? field : v.kind || '';
        if (/key|token|password|secret|url|path|address|command/i.test(kind)) continue;
        const side=/^(positive:string:|(?:pos|base|left|right)Box$)/.test(kind)?'pos':
          /^(negative:string:|(?:dualNeg|neg)Box$)/.test(kind)?'neg':'';
        if (side) other[side].push({name:'工作流提示词 '+(++index),text:raw.trim()});
      }
    }
    return result;
  }
  function allImages(entries) {
    return entries.flatMap(r=>r.sessions.flatMap(s=>s.messages.flatMap(m=>m.images || [])));
  }
  function cleanImage(data) {
    check(typeof data==='string' && data.length<18000000 &&
      /^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/]+={0,2}$/.test(data));
    const raw=atob(data.split(',')[1]);
    check(raw.startsWith('\x89PNG\r\n\x1a\n') || raw.startsWith('\xff\xd8\xff') ||
      (raw.startsWith('RIFF') && raw.slice(8,12)==='WEBP'));
    return data;
  }
  async function snapshot(selected,includeImages=false) {
    const out={};
    if (selected.prompts) out.prompts=presets(read(KEY.prompts,{pos:[],neg:[]}));
    if (selected.lab) out.lab=artists(read(KEY.lab,{}));
    if (selected.books) out.books=(await getBooks()).books.map(book);
    if (selected.drafts) out.drafts=drafts();
    if (selected.roles) {
      out.roles=roles(read(KEY.cards,[]),read(KEY.chats,LLM_STATE.sessionStore),includeImages);
      if (includeImages) {
        out.images={};
        let used=bytes(out);
        for (const im of allImages(out.roles)) {
          if (Object.hasOwn(out.images,im.id)) continue;
          const data=await llmLoadChatImageData(im.id);
          if (!data) error('部分聊天图片已不在本机，请取消勾选图片后导出文字。');
          if ((used+=data.length)>MAX) error('所选内容超过 48 MB，请分组导出或取消勾选聊天图片。');
          out.images[im.id]=cleanImage(data);
        }
      }
    }
    return out;
  }

  // Build the entire merge against a snapshot before modifying any store.
  async function plan(data,selected) {
    const before=new Map(),changes=new Map(),media=new Map();
    let initialBooks=null,nextBooks=null,added=0,duplicate=0,conflict=0,full=0;
    function get(k,fallback) {
      const raw=localStorage.getItem(k);
      before.set(k,raw);
      return JSON.parse(raw ?? JSON.stringify(fallback));
    }
    function stage(k,x){changes.set(k,JSON.stringify(x));}
    const prompts=get(KEY.prompts,{pos:[],neg:[]});
    const texts={},names={};
    for (const side of ['pos','neg']) {
      texts[side]=new Set(prompts[side].map(p=>key(p.text)));
      names[side]=new Set(prompts[side].map(p=>key(p.name)));
    }
    function addPrompt(side,p) {
      const t=key(p.text);
      if (texts[side].has(t)) {duplicate++;return;}
      let title=p.name,index=1;
      if (names[side].has(key(title))) {
        conflict++;
        do {title=p.name.slice(0,16)+' ('+(++index)+')';} while (names[side].has(key(title)));
      }
      prompts[side].push({name:title,text:p.text});
      texts[side].add(t); names[side].add(key(title)); added++;
      stage(KEY.prompts,prompts);
    }
    function mergePrompts(rows) {
      for(const [side,items] of Object.entries(presets(rows))) for(const p of items) addPrompt(side,p);
    }
    if(selected.prompts && data.prompts) mergePrompts(data.prompts);
    if(selected.drafts && data.drafts) {
      const d=data.drafts;
      if (d.other) mergePrompts(d.other);
      if (d.api) {
        const api={posBox:text(d.api.posBox),negBox:text(d.api.negBox)};
        const local=get(KEY.api,null)?.fields;
        if (local?.posBox || local?.negBox) {
          for (const [k,side] of [['posBox','pos'],['negBox','neg']]) if(api[k]) {
            if (api[k]===local[k]) duplicate++;
            else {conflict++;addPrompt(side,{name:'导入草稿',text:api[k]});}
          }
        } else {stage(KEY.api,{time:Date.now(),fields:api});added++;}
      }
      if (d.nai) {
        const n=nai(d.nai),local=get(KEY.nai,{});
        if (filled(nai(local))) {
          if (JSON.stringify(nai(local))===JSON.stringify(n)) duplicate++;
          else {
            conflict++;
            for (const [i,c] of n.characters.entries()) if(c.positive) addPrompt('pos',{name:c.name || '角色 '+(i+1),text:c.positive});
            if(n.base) addPrompt('pos',{name:'NAI Base',text:n.base});
            if(n.negative) addPrompt('neg',{name:'NAI 负向',text:n.negative});
          }
        } else {
          stage(KEY.nai,{...local,version:1,...n,nextId:n.characters.length+1,target:'base',
            characters:n.characters.map((c,i)=>({...c,id:'character-'+(i+1)}))});added++;
        }
      }
    }
    if(selected.lab && data.lab) {
      const x=artists(data.lab),lab=get(KEY.lab,{});
      const start=added;
      const favorites=new Set(lab.favorites || []);
      for(const item of x.favorites) if(favorites.has(item))duplicate++;else{favorites.add(item);added++;}
      lab.favorites=[...favorites];
      lab.notes ||= {};
      for(const [k,v] of Object.entries(x.notes)) {
        if (Object.hasOwn(lab.notes,k)) {if(lab.notes[k]===v)duplicate++;else conflict++;}
        else {lab.notes[k]=v;added++;}
      }
      lab.presets ||= [];
      const known=new Set(lab.presets.map(p=>JSON.stringify(p.weights)));
      const titles=new Set(lab.presets.map(p=>key(p.name)+'/'+key(p.category || '-')));
      for (const p of x.presets) {
        const signature=JSON.stringify(p.weights);
        if (known.has(signature)) {duplicate++;continue;}
        let n=p.name,index=1;
        const tag=()=>key(n)+'/'+key(p.category || '-');
        if (titles.has(tag())) {
          conflict++;
          do {n=p.name.slice(0,22)+' ('+(++index)+')';} while(titles.has(tag()));
        }
        lab.presets.push({...p,name:n,id:id('artist')});
        titles.add(tag());known.add(signature);added++;
      }
      if(added!==start) stage(KEY.lab,lab);
    }
    if(selected.books && data.books) {
      const library=await getBooks();
      initialBooks=JSON.stringify(library);
      const known=new Set(library.books.map(b=>JSON.stringify(book(b))));
      const titles=new Set(library.books.map(b=>key(b.name)));
      for(const raw of list(data.books)) {
        const b=book(raw),signature=JSON.stringify(b);
        if(known.has(signature)){duplicate++;continue;}
        if(titles.has(key(b.name))){conflict++;continue;}
        const parsed=Worldbooks.parse(b,b.name);
        library.books.push(parsed);known.add(signature);titles.add(key(b.name));
        nextBooks=library;added++;
      }
    }
    if(selected.roles && data.roles) {
      const cards=get(KEY.cards,[]),store=get(KEY.chats,LLM_STATE.sessionStore);
      // A fresh profile comes with a disposable empty prompt slot. Let all
      // 30 imported sessions fit while preserving existing conversations.
      if (store.modes.prompt?.sessions.length===1 && !store.modes.prompt.sessions[0].messages.length)
        delete store.modes.prompt;
      const existing=new Map(cards.map(c=>[key(c.name),c]));
      const includeImages=plain(data.images);
      const signatures=s=>JSON.stringify(s.messages.map(m=>[m.role,m.content,m.ts]));
      for(const row of list(data.roles)) {
        let mode='prompt';
        if (row.card!==null) {
          const c=card(row.card),old=existing.get(key(c.name));
          if (old) {
            if (JSON.stringify(card(old))!==JSON.stringify(c)) {conflict+=1+list(row.sessions).length;continue;}
            mode='card:'+old.id;duplicate++;
          } else {
            const normalized={...c,id:id('import'),formatLabel:'创作资料备份',builtIn:false,importedAt:Date.now()};
            cards.push(normalized);existing.set(key(c.name),normalized);mode='card:'+normalized.id;
            added++;stage(KEY.cards,cards);
          }
        }
        // The app creates an empty prompt session on launch only when the
        // mode is absent. Never persist a mode with zero sessions.
        if (!list(row.sessions).length) continue;
        const m=store.modes[mode] || {sessions:[],activeSessionId:''};
        const known=new Set(m.sessions.map(signatures));
        for (const raw of list(row.sessions)) {
          const s=session(raw,includeImages),signature=signatures(s);
          if (!s.messages.length || known.has(signature)) {duplicate++;continue;}
          if (m.sessions.length>=30) {full++;continue;}
          for(const msg of s.messages) for(const im of msg.images || []) {
            check(Object.hasOwn(data.images,im.id));
            const value=cleanImage(data.images[im.id]);
            im.id=id('chat');
            im.mime=value.slice(5,value.indexOf(';'));
            media.set(im.id,value);
          }
          s.id=id('s');s.activeAt=s.updatedAt;
          m.sessions.push(s);m.activeSessionId ||= s.id;store.modes[mode]=m;
          known.add(signature);added++;stage(KEY.chats,store);
        }
      }
    }
    async function commit() {
      const written=[],cached=[];
      let db;
      const update=()=>{
        for(const [k,old] of before) if(localStorage.getItem(k)!==old) error('本机资料已变化，请重新选择文件。');
        for(const [k,v] of changes) {localStorage.setItem(k,v);written.push(k);}
      };
      try {
        for (const [k,value] of media) {
          if (window.AndroidBridge?.cacheChatImage) check(AndroidBridge.cacheChatImage(value,k));
          else if(window.DeskMedia) {await DeskMedia.put('chat',k,value);cached.push(k);}
          else error('当前环境不支持恢复图片附件。');
        }
        if (nextBooks) {
          db=await libraryDB();
          await new Promise((resolve,reject)=>{
            const tx=db.transaction('library','readwrite'),store=tx.objectStore('library');
            tx.oncomplete=resolve;
            tx.onabort=()=>reject(tx.error || Error('写入失败，未合并。'));
            const r=store.get('state');
            r.onsuccess=()=>{
              try {
                if (JSON.stringify(r.result || {enabled:false,books:[]})!==initialBooks) error('世界书已变化，请重新选择文件。');
                store.put(nextBooks,'state'); update();
              } catch(e){tx.abort();reject(e);}
            };
          });
        } else update();
      } catch(e) {
        for(const k of written.reverse()) {
          const old=before.get(k);
          if(old===null) localStorage.removeItem(k); else localStorage.setItem(k,old);
        }
        for(const k of cached) await DeskMedia.remove('chat',k).catch(()=>{});
        throw e;
      } finally {db?.close();}
    }
    return {added,duplicate,conflict,full,commit,images:media.size};
  }

  function counts(x) {
    return {
      prompts:x.prompts?.pos.length+x.prompts?.neg.length,
      lab:x.lab?.presets.length+x.lab?.favorites.length+Object.keys(x.lab?.notes || {}).length,
      roles:x.roles?.reduce((n,r)=>n+Number(!!r.card)+r.sessions.length,0),
      books:x.books?.length,
      drafts:Number(!!x.drafts?.api)+Number(!!x.drafts?.nai)+x.drafts?.other.pos.length+x.drafts?.other.neg.length
    };
  }
  async function save(payload) {
    const filename='绘图台-创作资料-'+new Date().toISOString().slice(0,10)+'.json';
    const json=JSON.stringify({format:'comfydraw-creative',version:1,checksum:checksum(payload),data:payload});
    const blob=new Blob([json],{type:'application/json'});
    if(blob.size>MAX) error('备份超过 48 MB，请分组导出。');
    if(window.AndroidBridge?.exportWorldbook) {
      AndroidBridge.exportWorldbook(filename,json);
      return '已交给系统保存 · '+size(blob.size);
    }
    if(window.showSaveFilePicker && window.top===window) {
      const handle=await window.showSaveFilePicker({suggestedName:filename,types:[{description:'创作资料',accept:{'application/json':['.json']}}]});
      const writer=await handle.createWritable();
      await writer.write(blob);await writer.close();
      return '已导出 · '+size(blob.size);
    }
    const a=document.createElement('a');
    a.href=URL.createObjectURL(blob);a.download=filename;
    document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
    return '已开始下载 · '+size(blob.size);
  }
  const view=document.createElement('section');
  view.id='creativeBackup';
  view.style.cssText='border-top:1px solid var(--line);margin-top:18px;padding-top:16px';
  view.innerHTML='<div class="card-title">我的数据 <span>本地备份</span></div>'+
    '<div class="api-help">勾选要导出或合并的资料。备份是明文文件，请妥善保管。</div>'+
    '<div id="backupGroups" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:2px 18px;margin:10px 0"></div>'+
    '<div class="api-help">工作流草稿只提取正负向提示词，导入为预设。作品原图、接口设置、密钥和配对信息不在备份内。</div>'+
    '<div class="btn-row" style="margin:12px 0 0"><button type="button" class="btn primary" id="backupExport">导出备份</button><button type="button" class="btn" id="backupImport">导入合并</button></div>'+
    '<input type="file" accept=".json,application/json" hidden id="backupFile">'+
    '<div class="api-help" id="backupStatus" role="status" style="overflow-wrap:anywhere"></div>';
  panel.append(view);
  const el=id=>view.querySelector('#'+id);
  const toggles={},badges={};
  for (const [k,label] of Object.entries({...groups,images:'包含聊天图片'})) {
    const row=document.createElement('label');
    row.style.cssText='display:flex;gap:9px;align-items:center;min-height:42px;cursor:pointer;font-size:13px;color:var(--txt)';
    const toggle=toggles[k]=document.createElement('input'),badge=badges[k]=document.createElement('small');
    toggle.type='checkbox';toggle.id='backup-'+k;toggle.checked=k!=='images';
    toggle.style.cssText='width:18px;height:18px;flex:none;accent-color:var(--accent)';
    badge.style.cssText='color:var(--txt3);margin-left:auto;font-size:11px';
    row.append(toggle,label,badge);el('backupGroups').append(row);
  }
  badges.images.textContent='仅导出时可选';
  toggles.roles.onchange=()=>{toggles.images.disabled=!toggles.roles.checked;};
  const selected=()=>Object.fromEntries(Object.keys(groups).map(k=>[k,toggles[k].checked]));
  const status=s=>el('backupStatus').textContent=s;
  async function refresh() {
    if(document.getElementById('page-settings')?.dataset.section!=='ux')return;
    for(const k of Object.keys(groups)) try {
      const x=await snapshot({[k]:true}),n=counts(x)[k];
      badges[k].textContent=n?n+' 项 · '+size(bytes(x[k])):'暂无';
    } catch {badges[k].textContent='读取失败';}
  }
  const page=document.getElementById('page-settings');
  new MutationObserver(refresh).observe(page,{attributes:true,attributeFilter:['data-section','class']});
  refresh();
  function idle() {
    if (window.COMFY_GENERATION_LOCK || S.generating || LLM_STATE.generating || LLM_STATE.pendingImages?.length ||
      LLM_STATE.preparingImages || localStorage.getItem('studio_phone_job_v1')) error('请先结束绘图或聊天任务，处理未发送的图片后再导入。');
  }
  async function run(fn) {
    const buttons=[...view.querySelectorAll('button,input')];
    buttons.forEach(b=>b.disabled=true);
    try {await fn();}
    catch(e) {
      if(e.name==='AbortError') status('已取消。');
      else if(e.name==='QuotaExceededError') status('存储空间不足，请减少勾选类别后重试。');
      else if(e.constructor===Error) status(e.message);
      else status('无法处理文件，请检查备份格式和可用空间。');
    } finally {buttons.forEach(b=>b.disabled=false);toggles.roles.onchange();}
  }
  el('backupExport').onclick=()=>run(async()=>{
    status('正在准备备份…');
    window.PromptDraft?.save();
    const data=await snapshot(selected(),toggles.images.checked);
    if(!Object.values(counts(data)).some(Boolean)) error('勾选的类别中没有可导出的资料。');
    status(await save(data));
  });
  el('backupImport').onclick=()=>el('backupFile').click();
  el('backupFile').onchange=()=>{
    const file=el('backupFile').files[0]; el('backupFile').value='';
    if(!file)return;
    run(async()=>{
      idle();
      status('正在验证并检查重复资料…');
      if(file.size>MAX)error('请使用不超过 48 MB 的创作资料备份。');
      const x=JSON.parse((await file.text()).replace(/^\uFEFF/,''));
      check(x?.format==='comfydraw-creative' && x.version===1 && plain(x.data) && checksum(x.data)===x.checksum);
      const p=await plan(x.data,selected());
      const summary='新增 '+p.added+' 项 · 重复 '+p.duplicate+' 项 · 同名或草稿冲突 '+p.conflict+' 项'+
        (p.images?' · 图片 '+p.images+' 张':'')+(p.full?' · 会话已满，跳过 '+p.full+' 个':'');
      if(!p.added)return status(summary+'。未修改本机资料。');
      status(summary);
      const ok=await uiConfirm(summary+'。保留本机资料，同名预设另存，冲突的人物卡、会话、世界书和备注跳过。合并后将重新载入，未保存的编辑会丢失。',{
        title:'合并创作资料？',confirmText:'合并并重新载入',cancelText:'取消'});
      if(!ok)return status('已取消，未修改本机资料。');
      idle();status('正在合并…');
      await p.commit();
      await uiAlert('已合并 '+p.added+' 项资料。导入的世界书默认不选中。',{title:'导入成功',confirmText:'重新载入'});
      location.reload();
    });
  };
})();
