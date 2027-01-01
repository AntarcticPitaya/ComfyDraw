"""Offline regressions for chat persistence, cache safety and streaming completion."""
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
import phone_modes as fixtures

ROOT = Path(__file__).resolve().parents[1]


def check_storage(page):
    page.evaluate("""async () => {
      const original = Storage.prototype.setItem;
      window.blockWrites = false;
      Storage.prototype.setItem = function(key, value) {
        if (blockWrites && key === LLM_SESSIONS_KEY) throw new DOMException('test limit', 'QuotaExceededError');
        return original.call(this, key, value);
      };
      window.prunes = [];
      window.attachments = new Set(['first', 'recent']);
      const prune = ids => {
        prunes.push(ids);
        for (const id of attachments) if (!ids.includes(id)) attachments.delete(id);
      };
      if (window.DeskMedia) {
        const media = window.DeskMedia;
        for (const id of attachments) await media.put('chat', id, new Blob(['test'], {type:'image/jpeg'}));
        window.DeskMedia = {...media, prune:(kind, ids)=>{
          if (kind === 'chat') prune(ids);
          window.pruneDone = media.prune(kind, ids);
          return pruneDone;
        }};
      } else {
        window.AndroidBridge = {
          pruneChatImages: ids => prune(JSON.parse(ids)),
          loadChatImageData: id => attachments.has(id) ? 'data:image/jpeg;base64,dGVzdA==' : ''
        };
      }
      LLM_STATE.messages = Array.from({length:60}, (_,i)=>({
        role:'user',content:'turn-'+i,ts:i+1,
        images:i===0 ? [{id:'first'}] : i===59 ? [{id:'recent'}] : []
      }));
      llmSaveMessages();
      window.saved = localStorage.getItem(LLM_SESSIONS_KEY);
      window.legacy = localStorage.getItem('comfydraw_llm_history_v1');
      blockWrites = true;
      prunes.length = 0;
    }""")
    assert page.evaluate("llmPersistCurrentSession() === false && !prunes.length")
    assert page.evaluate("""async () => {
      window.uiConfirm = async () => true;
      const id = llmModeStore(LLM_STATE.activeMode, false).activeSessionId;
      const result = await llmDeleteSession(id);
      return !result && !prunes.length && LLM_STATE.messages.length === 60 &&
        localStorage.getItem(LLM_SESSIONS_KEY) === saved;
    }""")
    assert page.evaluate("""() => {
      LLM_STATE.messages.push({role:'assistant',content:'turn-60',ts:61});
      const result = llmSaveMessages();
      llmRenderMessages();
      return !result && !prunes.length && attachments.size===2 &&
        localStorage.getItem(LLM_SESSIONS_KEY)===saved &&
        localStorage.getItem('comfydraw_llm_history_v1')===legacy;
    }""")
    expect(page.locator("#llmThread article").last).to_contain_text("待保存")
    page.evaluate("blockWrites = false")
    page.locator("#llmRetrySave").click()
    expect(page.locator("#llmThread article").last).not_to_contain_text("待保存")
    assert page.evaluate("""async () => {
      await window.pruneDone;
      if (!await llmLoadChatImageData('recent')) return false;
      const messages=JSON.parse(localStorage.getItem(LLM_SESSIONS_KEY)).modes.prompt.sessions[0].messages;
      return prunes.length === 1 && attachments.has('recent') && messages.length===60 &&
        messages[59].content === 'turn-60' && messages[58].images[0].id === 'recent';
    }""")


def check_stream(page):
    page.evaluate(r"""() => {
      Object.assign(LLM_STATE, {baseUrl:'https://chat.test/v1', key:'qa', model:'qa', streamEnabled:true});
      window.calls = 0;
      llmRefreshQuota = async () => {};
      const stream = llmStreamChat;
      llmStreamChat = (url, opts, cb) => stream(url, {...opts,timeoutMs:window.scenario==='timeout'?40:3000}, cb);
      const original = window.fetch;
      window.fetch = async (url, opts) => {
        if (!url.endsWith('/chat/completions')) return original(url, opts);
        calls++;
        const mode = window.scenario;
        const bytes = new TextEncoder();
        const content = JSON.stringify({choices:[{delta:{content:'半句'}}]});
        return new Response(new ReadableStream({
          start(controller) {
            const push = line => controller.enqueue(bytes.encode('data: '+line+'\r\n\r\n'));
            push(content);
            if (mode==='network') {
              setTimeout(()=>controller.error(new Error('test disconnect')), 10);
            } else if (mode==='timeout' || mode==='cancelled') {
              opts.signal.addEventListener('abort',()=>controller.error(new DOMException('stop','AbortError')));
              if (mode==='cancelled') setTimeout(()=>llmStopGeneration(),10);
            } else {
              if (mode==='stop' || mode==='length') push(JSON.stringify({choices:[{finish_reason:mode}]}));
              if (mode==='done' || mode==='length') push('[DONE]');
              if (mode==='interrupted') push('{"choices"');
              controller.close();
            }
          },
        }), {headers:{'Content-Type':'text/event-stream'}});
      };
    }""")
    for count, reason in enumerate(("done", "stop", "length", "network", "timeout", "cancelled",
                                    "interrupted", "unconfirmed"), start=1):
        result = page.evaluate("""async mode => {
          window.scenario = mode;
          $('llmInput').value = 'qa';
          await llmSend();
          return {...LLM_STATE.messages.at(-1), calls};
        }""", reason)
        assert result["calls"] == count and result["content"] == "半句", result
        assert result["finishReason"] == reason and result["partial"] == (count > 2), result
    last = page.locator("#llmThread article").last
    expect(last).to_contain_text("结束状态未确认")
    last.get_by_role("button", name="续写").click()
    assert page.evaluate("calls === 8 && $('llmInput').value.includes('继续写')")
    page.reload()
    page.evaluate("showPage('chat')")
    expect(last).to_contain_text("结束状态未确认")
    expect(last.get_by_role("button", name="复制")).to_be_visible()


def run(browser, desktop):
    fixtures.WWW = ROOT / ("InkDesk/tools" if desktop else "project/www")
    for test in (check_storage, check_stream):
        mock = fixtures.MockStudio()
        page = browser.new_page(viewport={"width":1280 if desktop else 360, "height":820}, service_workers="block")
        page.set_default_timeout(8000)
        page.on("pageerror", lambda e: mock.errors.append(str(e)))
        page.route("**/*", mock.route)
        try:
            page.goto(fixtures.PAGE)
            page.evaluate("showPage('chat')")
            test(page)
            print("PASS", "desktop" if desktop else "phone", test.__name__)
        finally:
            page.close()
            assert not mock.errors, mock.errors


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", headless=True)
        try:
            run(browser, False)
            run(browser, True)
        finally:
            browser.close()
