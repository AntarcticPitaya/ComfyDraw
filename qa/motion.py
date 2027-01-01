"""Offline browser checks for navigation, disclosures and reduced motion."""
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright
import phone_modes as fixtures

ROOT = Path(__file__).resolve().parents[1]


def studio(browser):
    mock = fixtures.MockStudio()
    page = browser.new_page(viewport={"width":1340, "height":850}, service_workers="block")
    page.set_default_timeout(6000)
    page.on("pageerror", lambda e: mock.errors.append(str(e)))

    def route(request):
        url = urlsplit(request.request.url)
        if url.hostname != "phone.test":
            return request.abort()
        if url.path.startswith("/api/"):
            return request.fulfill(json={"online":False, "flows":[], "items":[]})
        asset = url.path[1:] or "index.html"
        path = ROOT / "InkDesk" / (asset if asset.startswith("tools/") else "ui/" + asset)
        if path.is_file():
            return request.fulfill(path=path)
        return request.fulfill(status=404)

    page.route("**/*", route)
    page.goto(fixtures.PAGE)
    page.evaluate("openTools('draw')")
    page.wait_for_selector("#toolsFrame.ready")
    return page, mock


def check(page, mock, desktop):
    ui = page.locator("#toolsFrame").element_handle().content_frame() if desktop else page
    switch = ("openTools" if desktop else "showPage")
    view = "tools" if desktop else "page-tags"

    def navigate(animate):
        result = page.evaluate("""([go,view]) => {
          window[go]('tags');
          const running = document.getElementById(view).getAnimations().length;
          window[go]('history');
          window[go]('draw');
          return !!running;
        }""", [switch, view])
        assert result == animate, (view, result, animate)
        assert ui.evaluate("document.body.dataset.page") == "draw"

    def toggle(enabled):
        ui.evaluate("""on => {
          const box = document.getElementById('pageMotionToggle');
          if (box.checked !== on) box.click();
        }""", enabled)
        page.wait_for_function("on => StudioMotion.enabled() === on", arg=enabled)

    # Height must take intermediate values in BOTH directions, including a
    # programmatic opening via the drawing shortcut and a rapid reversal.
    sizes = ui.evaluate("""async () => {
      const box = document.getElementById('drawParams');
      const click = () => box.querySelector('summary').click();
      const frames = async () => {
        const heights = [box.offsetHeight];
        const then = performance.now();
        do {
          await new Promise(requestAnimationFrame);
          heights.push(box.offsetHeight);
        } while (performance.now() - then < 290);
        return heights;
      };
      // Start measuring after the initial document has actually painted.
      // The load event in headless Edge can precede the first compositor frame.
      await document.fonts.ready;
      let previous=performance.now(), stable=0;
      for (let i=0;i<24 && stable<3;i++) {
        await new Promise(requestAnimationFrame);
        const now=performance.now();
        stable=now-previous<50 ? stable+1 : 0;
        previous=now;
      }
      const closed = box.offsetHeight;
      document.getElementById('paramsShortcut').click();
      const opening = await frames();
      click();
      const closing = await frames();
      click(); await new Promise(requestAnimationFrame); click(); click();
      const end = (await frames()).pop();
      return {closed,opening,closing,end,open:box.open};
    }""")
    low, high = sizes["closed"], sizes["end"]
    assert sizes["open"] and high > low, sizes
    for key in ("opening", "closing"):
        assert any(low < h < high for h in sizes[key]), sizes
    assert sizes["closing"][-1] == low, sizes
    navigate(True)
    ui.wait_for_function("() => !document.getElementById('page-draw').getAnimations().length")

    def instant():
        navigate(False)
        assert ui.evaluate("""() => {
          const panel = document.getElementById('drawParams');
          const height = panel.offsetHeight;
          panel.querySelector('summary').click();
          const closed = panel.offsetHeight;
          panel.querySelector('summary').click();
          return closed < height && panel.offsetHeight === height;
        }""")

    toggle(False)
    instant()
    toggle(True)
    page.emulate_media(reduced_motion="reduce")
    page.wait_for_function("() => !StudioMotion.enabled()")
    instant()
    page.emulate_media(reduced_motion="no-preference")
    page.wait_for_function("() => StudioMotion.enabled()")
    navigate(True)
    assert not mock.errors, mock.errors
    print("PASS", "desktop shell" if desktop else "phone",
          "folds, reversal, navigation, toggle and reduced motion")
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", headless=True)
        try:
            check(*fixtures.new_phone(browser, width=320), desktop=False)
            check(*studio(browser), desktop=True)
        finally:
            browser.close()
