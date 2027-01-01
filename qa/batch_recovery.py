"""Test a three-result Studio job across Android reloads without a real bridge."""
from playwright.sync_api import expect, sync_playwright
import phone_modes as phone


def run(browser):
    page, mock = phone.new_phone(browser, width=320)
    page.set_default_timeout(7000)
    loc = page.locator
    try:
        loc("#drawModeApi").click()
        loc("#posBox").fill("field")
        loc("#negBox").fill("fog")
        loc(".nav-item[data-page=console]").click()
        loc("#sl-host").fill(phone.HOST)
        loc("#sl-code").fill("123456")
        loc("#sl-pair").click()
        loc("#uiDialogConfirm").click()
        loc("#sl-use").click()
        mock.jobs.append(dict(id="group", name=phone.FLOWS[0], values={"6:text":"waterfall"},
                              time=1700000000000, state="done",
                              images=[dict(url=f"/output/{i}.png") for i in range(3)]))
        urls = []
        def image(route):
            urls.append(route.request.url)
            route.fulfill(body=phone.PNG.getvalue(),content_type="image/png",
                          headers={"Access-Control-Allow-Origin":"*"})
        page.route("**/output/*.png", image)
        page.add_init_script("""
          addEventListener('DOMContentLoaded',()=>{
            AndroidBridge.cacheImage=(data,name)=>{sessionStorage[name]=data;return true;};
            AndroidBridge.getCachedImageUrl=name=>sessionStorage[name]||'';
            window.saved=[];
            AndroidBridge.saveImage=(data,name)=>{saved.push(name);setTimeout(()=>onSaveResult(true,'',name),10);};
          });
        """)
        page.evaluate("localStorage.studio_phone_job_v1='group'")
        page.reload()
        expect(loc("#sl-coverage")).to_contain_text("手机缓存 1")
        expect(loc("#sl-coverage")).to_contain_text("电脑 3 张")
        page.reload()
        expect(loc("#sl-run")).to_be_enabled()
        page.evaluate("showPage('history')")
        link = loc("#page-history .hist-btn").filter(has_text="查看整组")
        expect(link).to_contain_text("1/3")
        link.click()
        expect(loc("#sl-cache-all")).to_be_enabled()
        loc("#sl-cache-all").click()
        expect(loc("#sl-coverage")).to_contain_text("手机缓存 3")
        expect(loc("#sl-cache-all")).to_be_disabled()
        loc("#sl-save-all").click()
        loc("#uiDialogConfirm").click()
        expect(loc("#sl-coverage")).to_contain_text("已存相册 3")
        assert page.evaluate("saved.length===3 && S.history.length===3")
        assert len(urls)==3, urls
        loc("#drawModeApi").click()
        expect(loc("#posBox")).to_have_value("field")
        expect(loc("#negBox")).to_have_value("fog")
        assert not mock.remote and not mock.errors, mock.errors
        print("PASS offline group recovery, 3 unique requests, 3 cached, 3 confirmed saves, drafts isolated")
    finally:
        page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel="msedge",headless=True)
        run(browser)
        browser.close()
