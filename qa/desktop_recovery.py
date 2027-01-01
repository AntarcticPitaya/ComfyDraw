"""Desktop shell and embedded editor recovery, using only local test responses."""
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

from phone_modes import FLOWS, MODELS, PNG, schema

ROOT = Path(__file__).resolve().parents[1] / 'InkDesk'
URL = 'http://desktop.test/'
CURSOR = 'older+32/32='


class OfflineStudio:
    def __init__(self):
        self.errors, self.posts, self.history, self.jobs = [], [], [], []
        self.devices = [dict(id='first', name='Phone A', online=True, control=True, power=False),
                        dict(id='second', name='Phone B', online=False, lastSeen=1735689600000, control=False, power=True)]
        self.permissions = dict(control=True, power=False)
        self.fail_rights = False

    def status(self):
        return dict(online=True, port=8188, root='test', lan=True, devices=self.devices,
                    paired=bool(self.devices), managed=True, **self.permissions)

    def serve(self, route):
        request = route.request
        url = urlsplit(request.url)
        path, query = url.path, parse_qs(url.query)
        if url.hostname != 'desktop.test':
            self.errors.append('unexpected connection: ' + url.hostname)
            return route.abort()
        if request.method != 'GET':
            self.posts.append((path, request.post_data_json))
            if path == '/api/device-permissions':
                if self.fail_rights:
                    return route.fulfill(status=500, json={'error':'权限未保存'})
                body = request.post_data_json
                device = next(d for d in self.devices if d['id'] == body['id'])
                device.update(control=body['control'], power=body['power'])
                return route.fulfill(json=self.status())
            if path == '/api/config':
                self.permissions.update(request.post_data_json)
                return route.fulfill(json=self.status())
            if path == '/api/revoke-device':
                self.devices = [d for d in self.devices if d['id'] != request.post_data_json['id']]
                return route.fulfill(json=self.status())
            self.errors.append('unexpected write: ' + path)
            return route.fulfill(status=400)
        if path.startswith('/output/'):
            return route.fulfill(body=PNG.getvalue(), content_type='image/png')
        if not path.startswith('/api/'):
            folder = 'tools' if path.startswith('/tools/') else 'ui'
            file = ROOT / folder / (path.split('/')[-1] or 'index.html')
            return route.fulfill(path=file) if file.is_file() else route.fulfill(status=404)
        if path == '/api/status':
            return route.fulfill(json=self.status())
        if path == '/api/flows':
            return route.fulfill(json={'flows': FLOWS})
        if path == '/api/flow':
            flow = query['name'][0]
            spec = schema(flow)
            if flow == FLOWS[0]:
                for n in ('11', '12'):
                    spec['fields'].append(dict(id=n+':text', node=n, title='CLIP '+n, name='text',
                                               type='string', role='positive', value='old '+n))
            return route.fulfill(json=spec)
        if path == '/api/jobs':
            return route.fulfill(json={'items': []})
        if path == '/api/history':
            self.history.append(query)
            second = 'cursor' in query
            rows = [dict(id=f'job-{n}', name=FLOWS[1], time=1735689600000-n,
                         images=[dict(url=f'/output/{n}.png', name=f'{n}.png')])
                    for n in (range(31, 35) if second else range(32))]
            # Overlap one image so the next page must deduplicate it.
            return route.fulfill(json=dict(items=rows, nextCursor='' if second else CURSOR))
        if path == '/api/job':
            self.jobs.append(query['id'][0])
            return route.fulfill(json=dict(values={'6:text': 'restored lake', '7:text': 'blur',
                                                    '3:steps': 44, '4:ckpt_name': MODELS[1]}))
        self.errors.append('unexpected read: ' + path)
        return route.fulfill(status=404)


def field(page, key):
    return page.locator(f'[id="control-{key}"]')


def switch(page, flow):
    page.locator('#choose').click()
    page.get_by_role('option', name=flow, exact=True).click()
    expect(page.locator('#current')).to_have_text(flow)
    expect(field(page, '6:text')).to_be_visible()


def quick(page):
    page.locator('nav [data-page=draw]').click()
    frame = page.frame_locator('#toolsFrame')
    expect(frame.locator('#page-draw')).to_be_visible()
    return frame.locator


def drafts(page):
    pos, steps = field(page, '6:text'), field(page, '3:steps')
    pos.fill('sketch')
    steps.fill('37')
    expect(page.locator('#draftStamp')).to_contain_text('草稿')
    switch(page, FLOWS[1])
    expect(pos).to_have_value('mist')
    pos.fill('watercolour')
    switch(page, FLOWS[0])
    expect(pos).to_have_value('sketch')
    editor = quick(page)
    editor('#posBox').fill('quick draft')
    editor('#negBox').fill('quick negative')
    page.reload()
    expect(pos).to_have_value('sketch')
    expect(steps).to_have_value('37')
    page.locator('#dropDraft').click()
    page.locator('#ask [value=no]').click()
    expect(pos).to_have_value('sketch')
    page.locator('#dropDraft').click()
    page.locator('#askYes').click()
    expect(pos).to_have_value('rain')
    expect(steps).to_have_value('20')
    editor = quick(page)
    expect(editor('#posBox')).to_have_value('quick draft')
    expect(editor('#negBox')).to_have_value('quick negative')
    editor('.prompt-draft button').click()
    editor('#uiDialogConfirm').click()
    expect(editor('#posBox')).to_have_value('')
    page.reload()
    expect(pos).to_have_value('rain')
    expect(page.locator('#localDraft')).to_be_hidden()
    switch(page, FLOWS[1])
    expect(pos).to_have_value('watercolour')
    switch(page, FLOWS[0])
    editor = quick(page)
    expect(editor('#posBox')).to_have_value('')
    expect(editor('#negBox')).to_have_value('')
    print('PASS isolated workflow + quick drafts, reload, cancel and clear')


def transfer(page):
    editor = quick(page)
    editor('#naiModeButton').click()
    editor('#naiBase').fill('2girls, city')
    characters = editor('#naiCharacters textarea')
    expect(characters).to_have_count(2)
    characters.first.fill('red coat')
    characters.last.fill('green coat')
    fields = [field(page, key + ':text') for key in ('6', '11', '12', '7')]
    loc = page.locator

    def verify(values):
        for box, value in zip(fields, values, strict=True):
            expect(box).to_have_value(value)

    for index, target in enumerate((characters.last, editor('#naiBase'), characters.first)):
        if index:
            editor = quick(page)
        target.click()
        editor('#deskTransfer').click()
        expect(loc('#transfer')).to_be_visible()
        expect(loc('#transferSource .prompt-map p')).to_have_text(['2girls, city', 'red coat', 'green coat'])
        expect(loc('#transferPreview .prompt-map')).to_have_count(1)
        expect(loc('#transferPreview')).to_contain_text('2girls, city, red coat, green coat')
        expect(loc('#transferNote')).to_contain_text('保留')
        if index == 0:
            loc('#transferBack').click()
            verify(['rain', 'old 11', 'old 12', 'blurry'])
        elif index == 1:
            loc('#transferApply').click()
            verify(['2girls, city, red coat, green coat', 'old 11', 'old 12', 'blurry'])
        else:
            loc('#transferSelect').select_option('split')
            expect(loc('#transferPreview .prompt-map')).to_have_count(3)
            for i, text in enumerate(('2girls, city', 'red coat', 'green coat')):
                expect(loc('#transferPreview .prompt-map').nth(i)).to_contain_text('改为：' + text)
            loc('#transferApply').click()
            verify(['2girls, city', 'red coat', 'green coat', 'blurry'])
    switch(page, FLOWS[1])
    editor = quick(page)
    editor('#naiNegative').fill('avoid rain')
    editor('#deskTransfer').click()
    expect(loc('#transferMode')).to_be_hidden()
    expect(loc('#transferPreview')).to_contain_text('avoid rain')
    loc('#transferApply').click()
    expect(fields[0]).to_have_value('2girls, city, red coat, green coat')
    expect(fields[-1]).to_have_value('avoid rain')
    print('PASS full NAI transfer from all three targets, cancel, merge, split and negative')


def gallery(page, mock):
    loc = page.locator
    with page.expect_response('**/api/history?limit=32&summary=1'):
        loc('nav [data-page=gallery]').click()
    rows = loc('#galleryGrid article')
    expect(rows).to_have_count(32)
    assert not mock.jobs
    loc('#more').click()
    expect(rows).to_have_count(35)
    expect(loc('#more')).to_be_hidden()
    assert all(q.get('summary') == ['1'] and q.get('limit') == ['32'] for q in mock.history)
    assert mock.history[-1]['cursor'] == [CURSOR] and not mock.jobs
    rows.last.get_by_text('恢复参数').click()
    expect(field(page, '6:text')).to_have_value('restored lake')
    expect(field(page, '7:text')).to_have_value('blur')
    expect(field(page, '3:steps')).to_have_value('44')
    expect(field(page, '4:ckpt_name')).to_have_value(MODELS[1])
    expect(loc('#download')).to_have_attribute('href', '/output/34.png')
    assert mock.jobs == ['job-34']
    print('PASS paged gallery, duplicate suppression, on-demand metadata and restoration')


def permissions(page, mock):
    loc = page.locator
    loc('#mobile').click()
    first, second = loc('#devices .row').first, loc('#devices .row').last
    service = first.locator('[data-permission=control]')
    power = first.locator('[data-permission=power]')
    other = second.locator('[data-permission=power]')
    expect(service).to_contain_text('已授权')
    expect(power).to_have_attribute('aria-pressed', 'false')
    expect(other).to_contain_text('暂停')
    power.click()
    expect(loc('#askText')).to_contain_text('Phone A')
    expect(loc('#askText')).to_contain_text('总开关已关闭')
    loc('#ask [value=no]').click()
    expect(power).to_have_attribute('aria-pressed', 'false')
    loc('#power').click()
    expect(loc('#askText')).to_contain_text('Phone B')
    expect(loc('#askText')).not_to_contain_text('Phone A')
    loc('#ask [value=no]').click()
    expect(loc('#power')).not_to_be_checked()
    assert not mock.posts
    power.click()
    loc('#askYes').click()
    expect(power).to_contain_text('暂停')
    expect(loc('#power')).not_to_be_checked()
    expect(service).to_have_attribute('aria-pressed', 'true')
    assert mock.posts == [('/api/device-permissions', {'id':'first', 'control':True, 'power':True})]
    loc('#power').click()
    expect(loc('#askText')).to_contain_text('Phone A')
    expect(loc('#askText')).to_contain_text('Phone B')
    loc('#askYes').click()
    expect(loc('#power')).to_be_checked()
    expect(power).not_to_contain_text('暂停')
    expect(other).not_to_contain_text('暂停')
    mock.fail_rights = True
    service.click()
    expect(loc('#toast')).to_contain_text('权限未保存')
    expect(service).to_have_attribute('aria-pressed', 'true')
    mock.fail_rights = False
    service.click()
    expect(service).to_have_attribute('aria-pressed', 'false')
    expect(power).to_have_attribute('aria-pressed', 'true')
    assert mock.posts[-1] == ('/api/device-permissions', {'id':'first', 'control':False, 'power':True})
    assert len(mock.posts) == 4 and mock.posts[1] == ('/api/config', {'power':True})
    assert not mock.devices[1]['control'] and mock.devices[1]['power']
    assert loc('#mobileSheet').evaluate('el => el.scrollWidth <= el.clientWidth + 1')
    print('PASS individual permissions: global limits, cancel, explicit enable, failed save and revoke')


def revoke(page, mock):
    loc = page.locator
    before = len(mock.posts)
    devices = loc('#devices .row')
    expect(devices).to_have_count(2)
    for confirm in (False, True):
        devices.last.get_by_text('解除').click()
        expect(loc('#askText')).to_contain_text('Phone B')
        if not confirm:
            loc('#ask [value=no]').click()
            expect(loc('#ask')).to_be_hidden()
            expect(devices).to_have_count(2)
            assert len(mock.posts) == before
        else:
            loc('#askYes').click()
            expect(devices).to_have_count(1)
            expect(devices.first).to_contain_text('Phone A')
    assert mock.posts[before:] == [('/api/revoke-device', {'id':'second'})]
    print('PASS single-device revoke: cancel and confirm only the selected phone')


def run(browser):
    mock = OfflineStudio()
    page = browser.new_page(viewport={'width':1440, 'height':860}, service_workers='block')
    page.on('pageerror', lambda e: mock.errors.append(str(e)))
    page.set_default_timeout(6500)
    page.route('**/*', mock.serve)
    try:
        page.goto(URL)
        drafts(page)
        transfer(page)
        gallery(page, mock)
        permissions(page, mock)
        revoke(page, mock)
        assert not mock.errors, mock.errors
    finally:
        if mock.errors:
            print(mock.errors)
        page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        try:
            run(browser)
        finally:
            browser.close()
