"""Offline phone workflow, console and drawing integration test. No server needed.

Run: python qa/phone_modes.py [mobile-www-directory]
Requires Microsoft Edge, Python, playwright and Pillow.
The browser starts with an empty profile. All HTTP requests are fulfilled
by local fixtures or aborted; no account, phone, GPU or LAN access is needed.
"""
import base64
import io
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from PIL import Image
from playwright.sync_api import sync_playwright, expect

HERE = Path(__file__).resolve().parent
WWW = (Path(sys.argv[1]) if len(sys.argv) > 1 else
       next(d / "project" / "www" for d in HERE.parents if (d / "project/www/index.html").is_file()))
PAGE = "http://phone.test/"
HOST = "192.168.137.1:17965"
NEW_HOST = "192.168.43.20:17965"
FINGER = "0123456789ABCDEF"
FLOWS = ["landscape.json", "水彩 · 山间小屋＆溪流（测试长名称）.json"]
MODELS = ["default.safetensors", "watercolor_v2.safetensors"]
KEY = "test-api-fixture"
CHAT_KEY = "test-chat-fixture"
PAIR = "test-studio-fixture"
PNG = io.BytesIO()
Image.new("RGB", (480, 360), (84, 126, 166)).save(PNG, format="PNG")


def schema(flow):
    return dict(missing=[], warnings=[], fields=[
        dict(id="4:ckpt_name", node="4", title="Checkpoint", name="ckpt_name",
             type="choice", role="model", value=MODELS[0], options=MODELS),
        dict(id="6:text", node="6", title="CLIP+", name="text",
             type="string", role="positive", value="rain" if flow == FLOWS[0] else "mist"),
        dict(id="7:text", node="7", title="CLIP-", name="text",
             type="string", role="negative", value="blurry"),
        dict(id="3:seed", node="3", title="KSampler", name="seed",
             type="int", role="seed", value=38, min=0, max=4294967295),
        dict(id="3:steps", node="3", title="KSampler", name="steps",
             type="int", role="steps", value=20, min=1, max=100),
        dict(id="9:lora_name", node="9", title="Load LoRA", name="lora_name", type="choice",
             role="lora", value="mist.safetensors", options=["mist.safetensors", "cloud.safetensors"]),
    ])


class MockStudio:
    def __init__(self):
        self.errors, self.remote, self.online, self.jobs = [], [], [], []
        self.requests = []
        self.actions = []
        self.revoked = False
        self.has_metrics = True
        device = "cuda:0 NVIDIA GeForce Laptop GPU : cudaMallocAsync"
        self.status = dict(online=True, device=device, power=True, control=True, shutting=False,
                           managed=True, queue=0, vram=8 * 1024**3, free=3 * 1024**3)
        self.metrics = dict(cpu=27, cpuTemp=None, gpu=62, gpuTemp=55, device=device,
                            vram=8 * 1024**3, free=3 * 1024**3, uptime=9876, canFree=True,
                            processes=[dict(name="qa-worker.exe", pid=2790, bytes=3 * 1024**3)])

    def route(self, route):
        req = route.request
        url = urlsplit(req.url)
        path = url.path
        if url.hostname == "phone.test":
            if req.resource_type in ("fetch", "xhr") and req.headers.get("authorization"):
                self.errors.append("credentials sent to the app origin: " + path)
                return route.abort()
            filename = path[1:] or "index.html"
            if "/" not in filename and (WWW / filename).is_file():
                return route.fulfill(path=WWW / filename)
            return route.fulfill(status=404)
        headers = {"Access-Control-Allow-Origin": "*",
                   "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
                   "Access-Control-Allow-Headers": "Content-Type,Authorization"}
        if req.method == "OPTIONS":
            return route.fulfill(status=204, headers=headers)
        self.requests.append((url.netloc, path))
        auth = req.headers.get("authorization")
        body = req.post_data_json if req.method == "POST" else None

        def reply(data):
            return route.fulfill(json=data, headers=headers)

        if url.hostname == "chat.test" and auth == "Bearer " + CHAT_KEY:
            if path == "/v1/models":
                return reply({"data": [{"id": "test-chat-model"}]})
            if path == "/user/balance":
                return reply(dict(balance_infos=[dict(total_balance="5", currency="CNY")]))
        if url.hostname == "api.test":
            if path == "/v1/models" and auth == "Bearer " + KEY:
                return reply({"data": [{"id": "nai-diffusion-5-full"}]})
            if path == "/v1/images/generations" and auth == "Bearer " + KEY:
                self.online.append(body)
                return reply({"data": [{"b64_json": base64.b64encode(PNG.getvalue()).decode()}]})
            if path == "/api/usage/token":
                return reply(dict(data=dict(user_quota=dict(total_available=100000, total_used=0))))
            if path in ("/api/log/token", "/api/status"):
                return reply(dict(data={}))
        if url.netloc in (HOST, NEW_HOST):
            if self.revoked and auth:
                self.errors.append("unexpected request after unpair: " + path)
                return route.abort()
            if path == "/api/status":
                info = dict(service="huihua-studio", lan=True, fingerprint=FINGER)
                if auth == "Bearer " + PAIR:
                    info.update(self.status)
                elif auth:
                    self.errors.append("unexpected Studio credentials")
                return reply(info)
            if path == "/api/claim" and body == dict(code="123456", fingerprint=FINGER) and not auth:
                return reply(dict(token=PAIR, fingerprint=FINGER, device="QA"))
            if auth == "Bearer " + PAIR:
                if path == "/api/console" and req.method == "GET":
                    if not self.has_metrics:
                        return route.fulfill(status=404, json={"error": "not supported"}, headers=headers)
                    return reply(self.metrics)
                if path == "/api/unpair" and req.method == "POST":
                    self.revoked = True
                    return reply(dict(ok=True))
                if path in ("/api/service", "/api/power") and req.method == "POST":
                    action = body.get("action")
                    self.actions.append((url.netloc, path, action))
                    if path == "/api/power" and action in ("restart", "shutdown", "cancel"):
                        self.status["shutting"] = action != "cancel"
                        return reply(dict(ok=True, shutting=self.status["shutting"]))
                    if path == "/api/service" and action in ("start", "stop", "free"):
                        if action != "free":
                            self.status.update(online=action == "start", managed=action == "start")
                        return reply(dict(**self.status, fingerprint=FINGER, lan=True, ok=True))
                if path == "/api/flows":
                    return reply(dict(flows=FLOWS))
                if path == "/api/flow" and parse_qs(url.query).get("name", [""])[0] in FLOWS:
                    return reply(schema(parse_qs(url.query)["name"][0]))
                if path == "/api/generate" and body:
                    self.remote.append(body)
                    jid = "qa" + str(len(self.remote))
                    self.jobs.append(dict(id=jid, **body, time=1700000000000,
                                          images=[dict(url="/output/QA.png")], state="done"))
                    return reply(dict(id=jid))
                if path == "/api/job" and self.jobs and parse_qs(url.query)["id"][0] == self.jobs[-1]["id"]:
                    return reply(self.jobs[-1])
                if path == "/output/QA.png":
                    return route.fulfill(body=PNG.getvalue(), content_type="image/png", headers=headers)
                if path == "/api/history":
                    return reply(dict(items=self.jobs))
        self.errors.append(f"unhandled {req.method} {url.netloc}{path}")
        return route.abort()


def new_phone(browser, width=390, *, configured=True):
    mock = MockStudio()
    page = browser.new_page(viewport=dict(width=width, height=800), has_touch=True,
                            is_mobile=True, service_workers="block")
    page.set_default_timeout(5000)
    page.on("pageerror", lambda e: mock.errors.append(str(e)))
    page.route("**/*", mock.route)
    page.add_init_script("""
      if (!sessionStorage.qaSeeded) {
        sessionStorage.qaSeeded = "1";
        if (%s) localStorage.setItem("comfydraw_api_base", "https://api.test/v1");
        sessionStorage.qaDrawingKey = %s ? JSON.stringify({base: 'https://api.test/v1', key: '%s'}) : '%s';
      }
      // A leftover console setting from an older release must not affect pairing.
      localStorage.setItem("comfydraw_clean_studio_v800", "1");
      localStorage.setItem("comfy_console_host", "192.168.99.9:8768");
      sessionStorage.setItem("comfydraw_console_token_session", "obsolete-fixture");
      window.readObsoleteToken = false;
      window.scanRows = [{host: '%s', fingerprint: '%s'}];
      window.AndroidBridge = {
        discoverStudio(id) {setTimeout(() => onStudioDiscovery(id, scanRows, []), 10)},
        loadStudioRemoteToken() {return sessionStorage.getItem('paired') || ''},
        saveStudioRemoteToken(text) {sessionStorage.setItem('paired',text); return true},
        clearStudioRemoteToken() {sessionStorage.removeItem('paired'); return true},
        loadConsoleToken() {window.readObsoleteToken=true; return 'obsolete-fixture'},
        loadApiKey() {return sessionStorage.qaDrawingKey || ''},
        saveApiKey(key) {sessionStorage.qaDrawingKey=key; return true},
        clearApiKey() {delete sessionStorage.qaDrawingKey; return true},
        loadLlmApiKey() {return sessionStorage.qaChatKey || ''},
        saveLlmApiKey(key) {sessionStorage.qaChatKey=key; return true},
        clearLlmApiKey() {delete sessionStorage.qaChatKey; return true},
        saveImage(data, filename) {window.savedQA = {data,filename}}
      };
    """ % (str(configured).lower(), str(configured).lower(), KEY, KEY if not configured else "orphan-test-fixture", HOST, FINGER))
    page.goto(PAGE)
    return page, mock


def api_privacy_test(browser):
    page, mock = new_phone(browser, configured=False)
    try:
        expect(page.locator("#apiBaseBox")).to_have_value("")
        assert page.evaluate("API_STATE.baseUrl === '' && !localStorage.getItem('comfydraw_api_base')")
        # Include relative requests: an empty base must never resolve to phone.test/models.
        attempted = []
        page.on("request", lambda r: attempted.append(r.url) if r.resource_type in ("fetch", "xhr") else None)
        page.evaluate("() => Promise.allSettled([refreshApiAccount(), fetchApiModels(), refreshApiBalance()])")
        assert not attempted and not mock.requests and not mock.errors, (attempted, mock.requests, mock.errors)

        def save(draw, chat, draw_key="", chat_key=""):
            page.evaluate("""async ([draw, chat, drawKey, chatKey]) => {
              $('apiBaseBox').value = draw;
              $('apiKeyBox').value = drawKey;
              await saveApiSettings();
              $('llmBaseBox').value = chat;
              $('llmKeyBox').value = chatKey;
              $('llmModelBox').value = 'test-chat-model';
              await llmSaveSettings();
            }""", [draw, chat, draw_key, chat_key])

        draw, chat = "https://api.test/v1", "https://chat.test/v1"
        connected = "API_STATE.health === 'ok' && LLM_STATE.health === 'ok' && !LLM_STATE.quotaChecking"
        save(draw, chat, KEY, CHAT_KEY)
        page.wait_for_function(connected)
        mock.requests.clear()
        page.reload()
        page.wait_for_function(connected)
        assert {("api.test", "/v1/models"), ("chat.test", "/v1/models")} <= set(mock.requests)
        expect(page.locator("#apiBaseBox")).to_have_value(draw)
        expect(page.locator("#llmBaseBox")).to_have_value(chat)

        attempted.clear()
        save("https://other-draw.test/v1", "https://other-chat.test/v1")
        assert not attempted, attempted
        assert page.evaluate("""[API_STATE.baseUrl, LLM_STATE.baseUrl,
            localStorage.getItem('comfydraw_api_base'), localStorage.getItem('comfydraw_llm_base_v1')]""") == [
                draw, chat, draw, chat]
        # A different saved address must not inherit a credential on the next startup either.
        page.evaluate("""() => {
          localStorage.setItem('comfydraw_api_base', 'https://other-draw.test/v1');
          localStorage.setItem('comfydraw_llm_base_v1', 'https://other-chat.test/v1');
        }""")
        page.reload()
        assert page.evaluate("!API_STATE.key && !LLM_STATE.key")
        assert not attempted and not mock.errors, (attempted, mock.errors)
        print("PASS no implicit drawing endpoint, saved accounts restored, no key reuse across providers")
    finally:
        page.close()


def shot(page, key):
    """Check the active page after motion settles, and save a review screenshot."""
    page.locator("#toast.show").wait_for(state="detached")
    page.wait_for_timeout(330)
    sizes = page.locator(".page.active").evaluate("e => [e.clientWidth,e.scrollWidth]")
    assert sizes[1] <= sizes[0] + 1, (key, sizes)
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth + 1"), key
    page.screenshot(path=HERE / ("qa-" + key + ".png"))


def connection_test(browser):
    page, mock = new_phone(browser, width=320)
    loc = page.locator
    loc(".nav-item[data-page=console]").click()
    expect(loc("#page-workflows.active #sl-connect")).to_be_visible()
    expect(loc("#ccStart")).to_be_hidden()
    loc(".page.active [data-pc-page=console]").click()
    expect(loc("#page-console.active")).to_be_visible()
    expect(loc("#ccOnboarding")).to_be_visible()
    expect(loc("#ccDashboard")).to_be_hidden()
    expect(loc("#sl-switch-target, #sl-console, #ccHostBox, #ccTokenBox")).to_have_count(0)
    expect(loc("#sl-connect")).to_be_hidden()
    assert "旧版控制台" not in loc(".page.active").inner_text()
    shot(page, "320-console")
    loc("#ccPair").click()
    expect(loc("#page-workflows.active #sl-connect")).to_be_visible()
    shot(page, "320-connection")
    # A changed device fingerprint must not autofill an untrusted address.
    page.evaluate("scanRows[0].fingerprint='FEDCBA9876543210'")
    loc("#sl-scan-host").click()
    expect(loc("#sl-scan-info")).to_contain_text("没有发现")
    expect(loc("#sl-host")).to_have_value("")
    page.evaluate("scanRows=[]")
    loc("#sl-scan-host").click()
    expect(loc("#sl-scan-host")).to_be_enabled()
    loc("#sl-host").fill(HOST)
    expect(loc("#sl-host")).to_have_value(HOST)
    loc("#sl-clear").click()
    page.evaluate("rows => window.scanRows=rows", [
        dict(host=HOST, fingerprint=FINGER), dict(host=NEW_HOST, fingerprint=FINGER)])
    loc("#sl-scan-host").click()
    candidates = loc("#sl-scan-results [data-host]")
    expect(candidates).to_have_count(2)
    candidates.nth(1).click()
    expect(loc("#sl-host")).to_have_value(NEW_HOST)
    assert not any(path in ("/api/console", "/api/claim") for _, path in mock.requests)
    assert not page.evaluate("readObsoleteToken")
    assert not mock.errors, mock.errors
    print("PASS 320px, unpaired console, manual fallback, mismatched and multiple candidates")
    page.close()


def enter_console(page):
    loc = page.locator
    if not loc("#page-console.active").count():
        if not loc("#page-workflows.active").count():
            loc(".nav-item[data-page=console]").click()
        if loc("#page-workflows.active").count():
            loc(".page.active [data-pc-page=console]").click()
    expect(loc("#page-console.active")).to_be_visible()


def dashboard_test(page, mock):
    loc = page.locator
    enter_console(page)
    expect(loc("#ccDashboard")).to_be_visible()
    expect(loc("#ccHost")).to_contain_text(HOST)
    expect(loc("#ccGpuVal")).to_contain_text("62")
    expect(loc("#ccCpuVal")).to_contain_text("27")
    expect(loc("#ccMemVal")).to_contain_text("5")
    expect(loc("#ccFreeVal")).to_contain_text("3")
    expect(loc("#ccDevice")).to_contain_text("NVIDIA")
    expect(loc("#ccTempVal")).to_contain_text("55")
    expect(loc("#ccCpuTempVal")).to_contain_text("—")
    expect(loc("#ccProcList")).to_contain_text("qa-worker.exe")
    expect(loc("#ccStart")).to_be_disabled()
    expect(loc("#ccStop")).to_be_enabled()
    expect(loc("#ccFree")).to_be_enabled()
    expect(loc("#sl-flow")).to_be_hidden()
    expect(loc("#sl-run")).to_be_hidden()
    shot(page, "paired-console")
    assert not mock.actions and not page.evaluate("readObsoleteToken")

    # A computer with the previous version still exposes status and start/stop.
    # Missing metrics must not be confused with lost pairing or fake readings.
    mock.has_metrics = False
    loc("#ccRefreshBtn").click()
    expect(loc("#ccGpuVal")).not_to_contain_text("62")
    expect(loc("#ccStop")).to_be_enabled()
    expect(loc("#ccFree")).to_be_disabled()
    expect(loc("#ccReconnect")).to_be_hidden()
    mock.has_metrics = True

    # A manual refresh must fetch the paired device, not poll an old console.
    mock.metrics.update(gpu=45, cpu=0)
    mock.status.update(queue=1)
    loc("#ccRefreshBtn").click()
    expect(loc("#ccGpuVal")).to_contain_text("45")
    expect(loc("#ccAiTag")).to_contain_text("1")
    expect(loc("#ccCpuVal")).to_contain_text("0")
    expect(loc("#ccStop")).to_be_disabled()
    expect(loc("#ccFree")).to_be_disabled()
    expect(loc("#ccShutdownBtn")).to_be_disabled()
    mock.status.update(queue=0, control=False, power=False)
    mock.metrics.update(gpu=12)
    loc("#ccRefreshBtn").click()
    expect(loc("#ccGpuVal")).to_contain_text("12")
    expect(loc("#ccStop")).to_be_disabled()
    expect(loc("#ccFree")).to_be_disabled()
    expect(loc("#ccShutdownBtn")).to_be_disabled()
    mock.status.update(control=True, power=True)
    loc("#ccRefreshBtn").click()
    expect(loc("#ccStop")).to_be_enabled()

    loc("#ccStop").click()
    loc("#uiDialogCancel").click()
    assert not mock.actions, "cancelled stop generated a request"
    loc("#ccStop").click()
    loc("#uiDialogConfirm").click()
    expect(loc("#ccStart")).to_be_enabled()
    expect(loc("#ccStop")).to_be_disabled()
    loc("#ccStart").click()
    expect(loc("#ccStop")).to_be_enabled()
    loc("#ccFree").click()
    with page.expect_response("**/api/service"):
        loc("#uiDialogConfirm").click()
    assert mock.actions == [(HOST, "/api/service", a) for a in ("stop", "start", "free")]
    print("PASS metrics, legacy fallback, busy state, permissions, service controls and VRAM release")

    loc("#ccSubnav [data-cc-tab=power]").click()
    expect(loc("#ccViewPower")).to_be_visible()
    expect(loc("#ccViewControl")).to_be_hidden()
    expect(loc("#ccQueueVal")).to_contain_text("0")
    expect(loc("#ccUptimeVal")).to_contain_text("2 小时 44 分钟")
    shot(page, "power")
    # Keep power requests mocked and require both the hold and the confirmation.
    loc("#ccShutdownBtn").click(delay=150)
    assert not page.evaluate("uiDialogIsOpen()")
    loc("#ccRebootBtn").click(delay=2250)
    expect(loc("#uiDialogTitle")).to_contain_text("重启")
    loc("#uiDialogCancel").click()
    assert len(mock.actions) == 3
    loc("#ccShutdownBtn").click(delay=2250)
    expect(loc("#uiDialogTitle")).to_contain_text("关闭电脑")
    expect(loc("#uiDialogMessage")).to_contain_text(HOST)
    assert len(mock.actions) == 3
    with page.expect_response("**/api/power"):
        loc("#uiDialogConfirm").click()
    expect(loc("#ccCancelPower")).to_be_enabled()
    with page.expect_response("**/api/power"):
        loc("#ccCancelPower").click()
    assert mock.actions[3:] == [(HOST, "/api/power", a) for a in ("shutdown", "cancel")]
    assert not mock.status["shutting"]
    expect(loc("#ccPending")).to_be_hidden()
    loc("#ccSubnav [data-cc-tab=control]").click()
    loc(".page.active [data-pc-page=workflows]").click()
    print("PASS power: short press, cancelled confirmation, simulated shutdown and cancellation")


def drawing_test(browser):
    page, mock = new_phone(browser)
    loc = page.locator
    try:
        loc("#drawModeApi").click()
        loc("#posBox").fill("a field of lilies")
        loc(".nav-item[data-page=console]").click()
        loc("#sl-scan-host").click()
        expect(loc("#sl-host")).to_have_value(HOST)
        loc("#sl-code").fill("123456")
        loc("#sl-pair").click()
        expect(loc("#uiDialogMessage")).to_contain_text("0123 4567 89AB CDEF")
        loc("#uiDialogConfirm").click()
        flow = loc("#sl-flow")
        expect(flow).to_be_enabled()
        expect(flow).to_have_value(FLOWS[0])
        flow.select_option(FLOWS[1])
        expect(loc("#sl-use")).to_be_enabled()
        model = loc("#sl-models select").first
        model.select_option(MODELS[1])
        expect(loc("#sl-run")).to_be_hidden()
        expect(loc("#ccStart")).to_be_hidden()
        shot(page, "models")
        loc("#sl-use").click()
        expect(loc("#page-draw.active #sl-remote")).to_be_visible()
        expect(loc("#drawStandard")).to_be_hidden()
        expect(loc("#ccStop")).to_be_hidden()
        pos = loc("#sl-main textarea").first
        pos.fill("blue mountain hut")
        shot(page, "remote")
        loc("#sl-run").click()
        expect(loc("#sl-save")).to_be_enabled()
        page.wait_for_function("() => S.history.some(r => r.backend === 'studio')")
        assert len(mock.remote) == 1 and not mock.online
        assert mock.remote[0]["name"] == FLOWS[1]
        assert mock.remote[0]["values"]["4:ckpt_name"] == MODELS[1]
        assert mock.remote[0]["values"]["6:text"] == "blue mountain hut"
        expect(loc("#sl-picture")).to_be_visible()
        assert loc("#sl-picture").evaluate("el => el.naturalWidth") == 480
        shot(page, "result")
        loc("#sl-save").click()
        assert page.evaluate("() => savedQA.data.startsWith('data:image/png;base64,')")
        loc("#sl-dismiss").click()
        expect(loc("#sl-picture")).to_be_hidden()
        loc("#sl-history > summary").click()
        expect(loc("#sl-list")).to_contain_text(FLOWS[1])
        loc("#sl-list .sl-entry button").first.click()
        expect(loc("#sl-picture")).to_be_visible()
        print("PASS scanned, paired, workflow and model selection, remote generation, history and save")

        loc("#drawModeApi").click()
        expect(loc("#sl-remote")).to_be_hidden()
        expect(loc("#drawStandard")).to_be_visible()
        expect(loc("#posBox")).to_have_value("a field of lilies")
        shot(page, "api")
        loc("#genBtn").click()
        page.wait_for_function("() => !S.generating && S.history.some(r => r.backend==='api')")
        assert len(mock.online) == len(mock.remote) == 1
        assert mock.online[0]["prompt"] == "a field of lilies"
        loc("#drawModeRemote").click()
        expect(pos).to_have_value("blue mountain hut")
        expect(loc("#sl-picture")).to_be_visible()
        loc(".nav-item[data-page=tags]").click()
        chip = loc('#tagGroups .chip[data-neg="0"]').first
        chip.click()
        expect(chip).to_have_attribute("aria-pressed", "true")
        assert chip.get_attribute("data-en").split(",")[0].strip() in pos.input_value()
        expect(loc("#posBox")).to_have_value("a field of lilies")
        print("PASS isolated drafts, API request, return to Studio result and tag entry")

        dashboard_test(page, mock)
        expect(flow).to_have_value(FLOWS[1])
        expect(model).to_have_value(MODELS[1])
        page.evaluate("host => scanRows[0].host=host", NEW_HOST)
        if loc("#sl-rescan-host").evaluate("el => !!el.closest('details:not([open])')"):
            loc("details:has(#sl-rescan-host) > summary").click()
        loc("#sl-rescan-host").click()
        page.wait_for_function("host => JSON.parse(sessionStorage.paired).host===host", arg=NEW_HOST)
        expect(flow).to_be_enabled()
        expect(flow).to_have_value(FLOWS[1])
        expect(model).to_have_value(MODELS[1])
        marker = len(mock.requests)
        mock.metrics.update(gpu=71)
        enter_console(page)
        expect(loc("#ccHost")).to_contain_text(NEW_HOST)
        expect(loc("#ccGpuVal")).to_contain_text("71")
        assert (NEW_HOST, "/api/console") in mock.requests[marker:]
        loc("#ccHost").click()
        expect(loc("#sl-toggle")).to_be_visible()
        loc("#sl-toggle").click()
        expect(loc("#sl-use")).to_be_disabled()
        enter_console(page)
        expect(loc("#ccStop")).to_be_disabled()
        expect(loc("#ccShutdownBtn")).to_be_disabled()
        expect(loc("#ccReconnectBtn")).to_be_visible()
        expect(loc("#ccGpuVal")).to_have_text("—")
        expect(loc("#ccPageState")).to_contain_text("已断开")
        mock.metrics.update(gpu=42)
        loc("#ccReconnectBtn").click()
        expect(loc("#ccStop")).to_be_enabled()
        expect(loc("#ccGpuVal")).to_contain_text("42")
        expect(loc("#ccHost")).to_contain_text(NEW_HOST)
        loc("#ccViewControl .sl-route").click()
        expect(loc("#page-draw.active #sl-remote")).to_be_visible()
        expect(loc("#sl-run")).to_be_enabled()
        expect(pos).to_be_visible()
        assert "blue mountain hut" in pos.input_value()
        print("PASS paired console follows hotspot changes, disconnect and reconnect; drafts preserved")
        saved_draft = pos.input_value()
        page.reload()
        expect(loc("#page-draw.active #sl-remote")).to_be_visible()
        expect(loc("#sl-run")).to_be_enabled()
        expect(flow).to_have_value(FLOWS[1])
        expect(model).to_have_value(MODELS[1])
        expect(loc("#sl-main textarea").first).to_have_value(saved_draft)
        assert len(mock.online) == len(mock.remote) == 1, "reload triggered generation"
        print("PASS restart restores computer, selected backend, workflow and model")
        page.set_viewport_size(dict(width=320, height=710))
        page.evaluate("applyStudioTheme('rose')")
        enter_console(page)
        expect(loc("#ccGpuVal")).to_contain_text("42")
        expect(loc("#ccHost")).to_contain_text(NEW_HOST)
        shot(page, "320-paired")
        loc(".nav-item[data-page=settings]").click()
        expect(loc("#consoleSettingsCard")).to_be_visible()
        expect(loc("#ccSettingsInfo")).to_contain_text(NEW_HOST)
        loc("#consoleSettingsCard button").last.click()
        expect(loc("#ccHost")).to_contain_text(NEW_HOST)
        loc("#ccHost").click()
        loc("#sl-forget").click()
        loc("#uiDialogConfirm").click()
        expect(loc("#sl-connect")).to_be_visible()
        assert mock.revoked and not page.evaluate("sessionStorage.getItem('paired')")
        enter_console(page)
        expect(loc("#ccOnboarding")).to_be_visible()
        expect(loc("#ccDashboard")).to_be_hidden()
        loc(".nav-item[data-page=draw]").click()
        expect(loc("#sl-setup")).to_be_visible()
        assert sum(path == "/api/claim" for _, path in mock.requests) == 1
        assert (NEW_HOST, "/api/unpair") in mock.requests[marker:]
        assert not any(host == HOST for host, path in mock.requests[marker:])
        assert not page.evaluate("readObsoleteToken") and not mock.errors, mock.errors
        print("PASS one pairing only, no stale host or obsolete token, unpair leaves no active dashboard")
    except Exception:
        page.screenshot(path=HERE / "qa-failure.png")
        print("Errors:", mock.errors, "requests:", mock.requests)
        raise
    finally:
        page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", headless=True)
        try:
            api_privacy_test(browser)
            connection_test(browser)
            drawing_test(browser)
        finally:
            browser.close()
