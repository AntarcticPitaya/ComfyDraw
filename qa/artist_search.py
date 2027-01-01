"""Offline artist lookup and prompt identity on Android layout and Windows tools."""
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

import phone_modes as fixtures

ROOT = Path(__file__).resolve().parents[1]


def exercise(browser, desktop):
    fixtures.WWW = ROOT / ('InkDesk/tools' if desktop else 'project/www')
    if desktop:
        mock = fixtures.MockStudio()
        page = browser.new_page(viewport={'width': 1280, 'height': 820}, service_workers='block')
        page.set_default_timeout(5000)
        page.on('pageerror', lambda e: mock.errors.append(str(e)))
        page.route('**/*', mock.route)
        page.goto(fixtures.PAGE)
        page.evaluate("deskTools.navigate('lab')")
    else:
        page, mock = fixtures.new_phone(browser, width=320, configured=False)
        page.evaluate('alOpen()')
    loc = page.locator
    field = loc('#alSearch')
    rows = loc('#alArtists .al-artist')

    def lookup(term, first):
        field.fill(term)
        field.press('Enter')
        expect(rows.first).to_have_attribute('data-artist', first)
        assert loc('#alBrowser').evaluate("el => el.scrollWidth <= el.clientWidth + 1")

    try:
        # Search during lazy loading; no second keystroke should be needed.
        field.fill('米山舞')
        expect(rows.first).to_have_attribute('data-artist', 'yoneyama mai', timeout=10000)
        expect(rows.first.locator('.al-match')).to_contain_text('米山舞')
        rows.first.click()
        loc('#alArtists .al-favorite').first.click()
        lookup('＠ＹＯＮＥＹＡＭＡＩ', 'yoneyama mai')
        expect(rows.first.locator('.al-match')).to_contain_text('X · @yoneyamai')
        expect(rows.first).to_have_attribute('aria-pressed', 'true')
        assert page.evaluate('AL.prefix()') == 'yoneyama mai'

        if not desktop:
            expect(loc('#alSearchCats')).not_to_have_attribute('open', '')
            loc('#alSearchCats summary').click()
        loc('#alCats [data-filter="favorites"]').click()
        expect(rows).to_have_count(1)
        lookup('よねやままい', 'yoneyama mai')
        rows.first.click()
        assert not page.evaluate('AL.prefix()')
        loc('#alSearchClear').click()
        loc('#alCats [data-filter="all"]').click()
        expect(rows).to_have_count(72)

        for term, name in [
            ('えびふりゃ', 'ebifurya'), ('에비후랴', 'ebifurya'),
            ('https://twitter.com/ebihurya332?lang=ja', 'ebifurya'),
            ('pixiv.net/stacc/tibbald', 'ebifurya'),
            ('taka-michi', 'taka-michi'), ('takamichi', 'takamichi'),
            ('时雨忧', 'shigure ui'), ('時雨憂', 'shigure ui'),
            ('ｼｸﾞﾚｳｲ', 'shigure ui'), ('UI_SHIG', 'shigure ui'),
            ('https://www.pixiv.net/en/users/431873', 'shigure ui'),
            ('UID: 431873', 'shigure ui'), ('431873', 'shigure ui'),
            ('pixiv.net/users/431873/artworks?test=1', 'shigure ui'),
            ('pixiv.net/en/users/431873/illustrations/', 'shigure ui'),
            ('x.com/yoneyamai/media', 'yoneyama mai'),
            ('https://x.com/yoneyamai/status/1234/photo/1?s=20', 'yoneyama mai'),
            ('artist:yoneyama_mai', 'yoneyama mai'),
            ('1.2::artist:yoneyama mai::', 'yoneyama mai'),
            ('希亚', 'sheya'), ('weibo.com/kisinSheya', 'sheya'),
            ('mai yoneyama', 'yoneyama mai'), ('米山 まい', 'yoneyama mai'),
        ]:
            lookup(term, name)
        field.fill('https://www.pixiv.net/artworks/431873')
        field.press('Enter')
        expect(rows).to_have_count(0)
        expect(loc('#alNoResult')).to_contain_text('请复制作者主页')
        lookup('はるか', 'dairi')
        loc('#alArtists .al-identity').first.click()
        expect(loc('.al-dialog .al-paper')).to_contain_text('历史别名')
        loc('#alNote').fill('QA comment')
        loc('.al-dialog .al-primary').click()
        expect(rows.first).to_contain_text('QA comment')
        expect(rows.first.locator('.al-test-count')).to_contain_text('项试验')
        expect(loc('.al-artist[data-artist="shugao"]')).to_be_visible()
        ids = rows.evaluate_all('els => els.map(el => el.dataset.artist)')
        assert len(set(ids)) == len(ids) > 1
        lookup('时雨忧', 'shigure ui')
        loc('#alFilters > summary').click()
        loc('#alMinCount').fill('999999')
        loc('#alMinCount').blur()
        expect(rows).to_have_count(0)
        loc('#alFilterBypass').click()
        expect(rows).to_have_count(1)
        expect(loc('#alMinCount')).to_have_value('999999')
        loc('#alFilterBypass').click()
        expect(rows).to_have_count(0)
        loc('#alMinCount').fill('0')
        loc('#alMinCount').blur()
        expect(rows).to_have_count(1)

        # IME Enter accepts a candidate; it must not close the keyboard.
        field.focus()
        field.dispatch_event('keydown', {'key': 'Enter', 'isComposing': True})
        expect(field).to_be_focused()
        field.fill('a')
        expect(loc('#alMore')).to_be_visible()
        loc('#alMore').click()
        expect(rows).to_have_count(144)
        loc('#alSearchClear').click()
        expect(rows).to_have_count(72)
        expect(rows.first).to_have_attribute('data-artist', 'dairi')
        expect(loc('#alArtists .al-match')).to_have_count(0)
        assert not mock.errors, mock.errors
        print('PASS', 'desktop' if desktop else 'phone', 'artist names, accounts, UID, IME, favorites, filters, pagination')
    finally:
        if mock.errors:
            print(mock.errors)
        page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True)
        try:
            exercise(browser, False)
            exercise(browser, True)
        finally:
            browser.close()
