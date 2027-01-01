"""Artist lab: real UI and mocked image API on both layouts."""
import base64
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

import phone_modes as fixtures


def exercise(browser, desktop):
    fixtures.WWW = Path(__file__).resolve().parents[1] / ('InkDesk/tools' if desktop else 'project/www')
    if desktop:
        mock = fixtures.MockStudio()
        page = browser.new_page(viewport={'width': 1280, 'height': 820}, service_workers='block')
        page.on('pageerror', lambda e: mock.errors.append(str(e)))
        page.route('**/*', mock.route)
        page.goto(fixtures.PAGE)
    else:
        page, mock = fixtures.new_phone(browser, width=320, configured=False)
    page.set_default_timeout(6000)
    loc = page.locator

    def lab():
        page.evaluate("alOpen()")

    def ordinary():
        page.evaluate("showPage('draw')")
        loc('#posBox').fill('city')
        loc('#negBox').fill('fog')
        lab()
        loc('#alBody').fill('lake')
        page.evaluate("AL.toggle('yoneyama mai')")
        loc('#alImportDraw').click()
        loc('.al-dialog .al-close').click()
        expect(loc('#posBox')).to_have_value('city')
        loc('#alImportDraw').click()
        expect(loc('#alImportPreview')).to_contain_text('yoneyama mai, city')
        loc('#alApplyImport').click()
        expect(loc('#posBox')).to_have_value('yoneyama mai, city')
        expect(loc('#negBox')).to_have_value('fog')
        loc('#alUndoImport').click()
        expect(loc('#posBox')).to_have_value('city')
        expect(loc('#negBox')).to_have_value('fog')

    def nai():
        page.evaluate("""NaiStudio.applySnapshot({base:'2girls, city',negative:'mist',active:'character-2',
            characters:[{id:'character-1',positive:'red'},{id:'character-2',positive:'green'}]})""")
        before = page.evaluate('NaiStudio.snapshot()')
        lab()
        loc('#alBody').fill('3girls, lake')
        loc('#alImportDraw').click()
        loc('[data-mode=replace]').click()
        loc('#alApplyImport').click()
        expect(loc('#naiBase')).to_have_value('yoneyama mai, 3girls, lake')
        expect(loc('#naiNegative')).to_have_value('mist')
        loc('#alUndoImport').click()
        assert page.evaluate('NaiStudio.snapshot()') == before
        lab()

    def mobile_weights():
        for width in (320, 360, 390):
            page.set_viewport_size(dict(width=width, height=640))
            page.evaluate("document.getElementById('page-artists').scrollTop=0")
            loc('.al-runbar .lab-jump').first.click()
            expect(loc('#alSearch')).to_be_focused()
            expect(loc('#alSearch')).to_be_in_viewport(ratio=1)
            loc('#alSearch').blur()
            before = loc('#alBrowser').bounding_box()['y']
            loc('#alQuickWeights').click()
            expect(loc('.al-dialog .al-weight')).to_be_visible()
            loc('.al-dialog .al-mini').last.click()
            loc('.al-dialog .al-close').click()
            expect(loc('#alCtxPanel .al-weight')).to_be_attached()
            assert abs(loc('#alBrowser').bounding_box()['y'] - before) < 10
        assert '1.15::' in page.evaluate('AL.prefix()')

    def workflow():
        loc('.nav-item[data-page=console]').click()
        loc('#sl-host').fill(fixtures.HOST)
        loc('#sl-code').fill('123456')
        loc('#sl-pair').click()
        loc('#uiDialogConfirm').click()
        loc('#sl-use').click()
        pos = loc('#sl-main textarea').first
        pos.fill('mountains')
        lab()
        loc('#alImportDraw').click()
        expect(loc('#alImportPreview')).to_contain_text('mountains')
        loc('#alApplyImport').click()
        expect(pos).to_have_value(page.evaluate('AL.prefix()') + ', mountains')
        assert page.evaluate('StudioLink.promptBox(true).value') == 'blurry'
        loc('#alUndoImport').click()
        expect(pos).to_have_value('mountains')

    def api_history():
        expect(loc('#alGenerate')).to_have_text('配置在线绘图')
        loc('#alGenerate').click()
        expect(loc('#apiSettings')).to_be_visible()
        page.evaluate("""() => {
          API_STATE.key='test-api-fixture'; API_STATE.baseUrl='https://api.test/v1';
          API_STATE.models=[{id:'nai-diffusion-5-full'}];
        }""")
        lab()
        calls = []

        def handle(route):
            if route.request.method == 'OPTIONS':
                return route.fallback()
            calls.append(route.request.post_data_json)
            headers = {'Access-Control-Allow-Origin': '*'}
            if len(calls) == 1:
                return route.fulfill(json={'data':[{'b64_json': 'QQ==' * 600}]}, headers=headers)
            if len(calls) == 2:
                return route.fulfill(status=422, json={'error':{'message':'negative_prompt not supported'}}, headers=headers)
            return route.fulfill(json={'data':[{'b64_json': base64.b64encode(fixtures.PNG.getvalue()).decode()}]}, headers=headers)

        page.route('**/images/generations', handle)
        loc('#alGenerate').click()
        expect(loc('#alRetry')).to_contain_text('重新取图')
        loc('#alRetry').click()
        expect(loc('#alOutputBadge')).to_have_text('取图失败')
        assert len(calls) == 1 and not page.evaluate('AL.state.history.length')
        page.evaluate("AL.state.neg='rain'")
        loc('#alGenerate').click()
        expect(loc('#uiDialogConfirm')).to_have_text('忽略并重试')
        assert len(calls) == 2
        loc('#uiDialogConfirm').click()
        expect(loc('#alHistoryCount')).to_have_text('1 张')
        assert page.evaluate("AL.state.history[0].negativeOmitted && AL.state.history[0].neg === ''")
        assert len(calls) == 3 and 'negative_prompt' not in calls[-1]
        page.evaluate("AL.state.neg=''")
        loc('#alCtxPanel .al-mini').last.click()
        loc('#alGenerate').click()
        expect(loc('#alHistoryCount')).to_have_text('2 张')
        page.evaluate("jumpLab('alArtistHistoryCard')")
        loc('#alCompare').click()
        loc('.al-history-item').first.click()
        loc('.al-history-item').nth(1).click()
        expect(loc('.al-diff-line.changed').first).to_contain_text('yoneyama mai')
        expect(loc('.al-differences')).to_contain_text('未提供')
        assert len(calls) == 4
        loc('.al-pair button').nth(3).click()
        assert page.evaluate('AL.state.w') == 1216
        assert len(calls) == 4

    try:
        ordinary()
        nai()
        if not desktop:
            mobile_weights()
        api_history()
        if not desktop:
            workflow()
        assert not mock.errors, mock.errors
        print('PASS', 'desktop' if desktop else 'phone', 'artist transfer, undo, decode, explicit retry, A/B')
    finally:
        if mock.errors:
            print(mock.errors)
        page.close()


def desktop_workflow(browser):
    root = Path(__file__).resolve().parents[1] / 'InkDesk'
    page = browser.new_page(viewport={'width':1440, 'height':860}, service_workers='block')
    errors = []
    page.set_default_timeout(8000)
    page.on('pageerror', lambda e: errors.append(str(e)))

    def serve(route):
        url = urlsplit(route.request.url)
        assert url.hostname == 'phone.test'
        if url.path.startswith('/api/'):
            response = {
                '/api/flows': {'flows': fixtures.FLOWS}, '/api/flow': fixtures.schema(fixtures.FLOWS[0]),
                '/api/status': {'online':True, 'port':8188},
            }
            return route.fulfill(json=response.get(url.path, {'items':[]}))
        path = root / ('tools' if url.path.startswith('/tools/') else 'ui') / (url.path.split('/')[-1] or 'index.html')
        if path.is_file():
            return route.fulfill(path=path)
        return route.fulfill(status=404)

    try:
        page.route('**/*', serve)
        page.goto(fixtures.PAGE)
        pos = page.locator('#params textarea').first
        pos.fill('town')
        page.evaluate("openTools('lab')")
        frame = page.frame_locator('#toolsFrame')
        frame.locator('#alBody').fill('woods')
        frame.locator('#alArtists .al-artist').first.click()
        frame.locator('#alImportLocal').click()
        expect(frame.locator('#alImportPreview')).to_contain_text('town')
        frame.locator('#alApplyImport').click()
        expect(pos).to_have_value('dairi, town')
        expect(page.locator('#params textarea').last).to_have_value('blurry')
        page.locator('#alUndoImport').click()
        expect(pos).to_have_value('town')
        assert not errors, errors
        print('PASS desktop native workflow transfer and undo')
    finally:
        page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        try:
            exercise(browser, False)
            exercise(browser, True)
            desktop_workflow(browser)
        finally:
            browser.close()
