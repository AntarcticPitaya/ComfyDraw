"""Offline safety checks against both bundled editors. Uses isolated Edge profiles."""
import base64
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
import phone_modes as fixtures

ROOT = Path(__file__).resolve().parents[1]
PNG = base64.b64encode(fixtures.PNG.getvalue()).decode()


def check_history(page, desktop):
    if desktop:
        page.evaluate("""async () => {
          const image = new Blob(['qa'], {type:'image/png'});
          for (const filename of ['a','b']) await DeskMedia.put('draw', filename, image);
          localStorage.comfy_history = '{bad';
          localStorage.comfy_history_backup = JSON.stringify([{filename:'a'}, {filename:'b'}]);
        }""")
    else:
        page.add_init_script("""
          window.readFails = true;
          window.writes = window.prunes = 0;
          window.AndroidBridge = {
            loadGenerationHistory() {
              if (readFails) throw new Error('test read');
              return JSON.stringify([{filename:'a', ts:1}]);
            },
            saveGenerationHistory() { writes++; return false; },
            pruneCachedImages() { prunes++; },
          };
        """)
    page.reload()
    page.evaluate("showPage('history')")
    assert page.evaluate("historyStore.locked && !persistHistory()")
    if desktop:
        assert page.evaluate("""async () => {
          const items = await Promise.all(['a','b'].map(id => DeskMedia.getUrl('draw', id)));
          return items.every(Boolean) && localStorage.comfy_history === '{bad';
        }""")
        page.get_by_role("button", name="从备份恢复").click()
        page.locator("#uiDialogConfirm").click()
        page.wait_for_function("() => !historyStore.locked")
        page.reload()
        assert page.evaluate("S.history.length === 2")
        assert page.evaluate("""async () => {
          const put = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key, value) {
            if (key === 'comfy_history') throw new DOMException('test quota', 'QuotaExceededError');
            return put.call(this, key, value);
          };
          try {
            window.uiConfirm = async () => true;
            await clearHistory();
            return S.history.length === 2 && JSON.parse(localStorage.comfy_history).length === 2 &&
                   !!(await DeskMedia.getUrl('draw','b'));
          } finally { Storage.prototype.setItem = put; }
        }""")
    else:
        assert page.evaluate("!writes && !prunes")
        page.evaluate("window.readFails = false")
        page.get_by_role("button", name="重新读取").click()
        assert page.evaluate("S.history.length === 1 && !writes && !prunes")
        assert page.evaluate("""() => {
          S.history.unshift({filename:'b',ts:2});
          return persistHistory() && historyStore.pending && writes===1;
        }""")
        page.add_init_script("window.readFails = false")
        page.reload()
        assert page.evaluate("S.history[0].filename === 'b' && !writes && !prunes")
    print("PASS", "desktop" if desktop else "phone", "index recovery and no startup pruning")


def check_cancel(page, desktop):
    page.evaluate("""() => {
      Object.assign(S,{backend:'comfy',host:'queue.test',batch:2,queueMode:true});
      $('posBox').value = 'qa';
      window.pending = ['B'];
      window.mutations = [];
      window.submissions = 0;
      window.running = ['other'];
      window.fetch = async (url, opts={}) => {
        if (url === 'http://queue.test/system_stats') return Response.json({devices:[{name:'QA'}]});
        if (url === 'http://queue.test/prompt') {
          submissions++;
          pending.push('A');
          return Response.json({prompt_id:'A'});
        }
        if (opts.method) mutations.push({url, body:opts.body});
        if (url !== 'http://queue.test/queue') throw new Error('unexpected ' + url);
        if (opts.method === 'POST') {
          const id = JSON.parse(opts.body).delete[0];
          window.pending = pending.filter(item => item !== id);
        }
        return Response.json({queue_running:running.map(id=>[1,id]),queue_pending:pending.map(id=>[1,id])});
      };
      ensureProgressSocket = async () => true;
      buildWorkflow = () => ({wf:{}, seed:1, w:480, h:360});
      window.drawing = generate();
    }""")
    page.wait_for_function("() => S.currentPromptId === 'A'")
    page.evaluate("""async () => {
      const cancel = interrupt();
      pending.push('C');
      await Promise.all([cancel, drawing]);
      if (S.generating || S.currentPromptId) throw new Error('stale job state');
      // Stopping with no identifier must not even mutate the direct queue.
      Object.assign(S,{generating:true,stopRequested:false});
      await interrupt();
    }""")
    assert page.evaluate("""pending.join() === 'B,C' && running.join()==='other' && submissions===1 &&
      mutations.length===1 && mutations[0].url==='http://queue.test/queue' &&
      mutations[0].body==='{"delete":["A"]}'""")
    print("PASS", "desktop" if desktop else "phone", "queued generation cancels only A; B/C and running task survive")


def check_api(page, desktop):
    loc = page.locator
    expect(loc("#genText")).to_have_text("配置在线绘图")
    page.evaluate("showPage('artists')")
    loc("#alGenerate").click()
    expect(loc("#apiBaseBox")).to_be_visible()
    page.evaluate("showPage('draw')")
    loc("#genBtn").click()
    expect(loc("#apiBaseBox")).to_be_visible()
    loc("#apiBaseBox").fill("https://api.test/v1")
    loc("#apiKeyBox").fill(fixtures.KEY)
    page.evaluate("saveApiSettings()")
    expect(loc("#page-draw")).to_be_visible()
    loc("#posBox").fill("green")
    loc("#negBox").fill("avoid red")
    page.evaluate("""png => {
      window.png = png;
      window.calls = [];
      window.generation = {b64_json: png};
      const previous = apiHttp;
      apiHttp = async (url, options) => {
        if (!url.endsWith('generations')) return previous(url, options);
        const body = JSON.parse(options.body);
        calls.push(body);
        if (window.rejectNeg && body.negative_prompt)
          throw apiHttpError(422, {error:{message:'negative_prompt too long'}}, '');
        return {data:{data:[generation]}};
      };
      window.rejectNeg = true;
    }""", PNG)
    loc("#genBtn").click()
    expect(loc("#uiDialogMessage")).to_contain_text("长度限制")
    assert page.evaluate("calls.length === 1")
    loc("#uiDialogCancel").click()
    page.wait_for_function("() => !S.generating")
    assert page.evaluate("!S.history.length && calls.length === 1")
    loc("#genBtn").click()
    loc("#uiDialogConfirm").click()
    page.wait_for_function("() => !S.generating")
    assert page.evaluate("""() => {
      const item = S.history[0];
      return calls.length === 3 && !calls[2].negative_prompt && item.prompt.neg === '' &&
             item.prompt.originalNeg === 'avoid red' && item.prompt.negativeOmitted &&
             item.w === 480 && item.h === 360;
    }""")
    assert page.evaluate("""async () => {
      try { await requestOneApiImage({prompt:'green',neg:'red',naiStudio:true}); }
      catch (e) { return e.kind === 'negative_prompt' && calls.length === 4; }
    }""")
    page.evaluate("rejectNeg = false; generation = {b64_json:'AAAA'.repeat(500)}")
    loc("#genBtn").click()
    expect(loc("#status")).to_contain_text("无法解码")
    assert page.evaluate("calls.length === 5 && S.history.length === 1 && API_STATE.health === 'image_error'")
    loc("#status button").click()
    page.wait_for_function("() => !S.generating")
    assert page.evaluate("calls.length === 5 && S.history.length === 1")
    page.evaluate("generation = {url:'http://phone.test/expired.png'}")
    loc("#genBtn").click()
    expect(loc("#status")).to_contain_text("取图失败")
    assert page.evaluate("S.history.length === 1 && calls.length === 6")
    page.route("**/expired.png", lambda route: route.fulfill(content_type="image/png", body=fixtures.PNG.getvalue()))
    loc("#status button").click()
    page.wait_for_function("() => !S.generating")
    assert page.evaluate("calls.length === 6 && S.history.length === 2")
    assert page.evaluate("""async () => {
      const abort = new AbortController();
      const wait = decodeApiResult({cacheSource:'http://phone.test/slow.png'}, abort.signal);
      abort.abort();
      try { await wait; } catch (e) { return e.kind==='cancelled' && calls.length===6; }
    }""")
    if not desktop:
        page.evaluate("S.batch = 3; generation = {b64_json:png}")
        loc("#genBtn").click()
        expect(loc("#status")).to_contain_text("后续生成已暂停")
        assert page.evaluate("calls.length === 7 && S.history.length === 3")
        page.reload()
        page.evaluate("showPage('history')")
        expect(loc("#histGrid .hist-item")).to_have_count(3)
        expect(loc("#histGrid .hist-btn.import:enabled")).to_have_count(3)
    print("PASS", "desktop" if desktop else "phone", "setup, prompt consent, decode, image-only retry, cache failure")


def run(browser, desktop):
    fixtures.WWW = ROOT / ("InkDesk/tools" if desktop else "project/www")
    for test in (check_history, check_cancel, check_api):
        mock = fixtures.MockStudio()
        page = browser.new_page(viewport={"width":1280 if desktop else 360, "height":820},
                                service_workers="block")
        page.set_default_timeout(6000)
        page.on("pageerror", lambda e: mock.errors.append(str(e)))
        page.route("**/*", mock.route)
        try:
            page.goto(fixtures.PAGE)
            test(page, desktop)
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
