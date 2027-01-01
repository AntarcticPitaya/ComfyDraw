"""Offline cross-client NAI mode regression. Run: python qa/nai_mode.py"""
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
import phone_modes as fixtures

ROOT = Path(__file__).resolve().parents[1]


def check(browser, desktop):
    fixtures.WWW = ROOT / ("InkDesk/tools" if desktop else "project/www")
    if desktop:
        mock = fixtures.MockStudio()
        page = browser.new_page(viewport={"width":1280, "height":820}, service_workers="block")
        page.set_default_timeout(5000)
        page.on("pageerror", lambda error: mock.errors.append(str(error)))
        page.route("**/*", mock.route)
        page.add_init_script("""
          localStorage.setItem("comfydraw_api_base", "https://api.test/v1");
          sessionStorage.setItem("comfydraw_api_key_session",
            JSON.stringify({base:"https://api.test/v1",key:"%s"}));
        """ % fixtures.KEY)
        page.goto(fixtures.PAGE)
    else:
        page, mock = fixtures.new_phone(browser, width=360)
    loc = page.locator

    def click(selector):
        if desktop:
            loc(selector).click()
        else:
            loc(selector).tap()

    def go(name):
        if desktop:
            page.evaluate("name => deskTools.navigate(name)", name)
        else:
            click(f'.nav-item[data-page="{name}"]')

    def chip(en, selected=False):
        loc("#tagSearch").fill(en)
        selector = f'#tagGroups [data-en="{en}"]'
        expect(loc(selector).first).to_have_attribute("aria-pressed", str(selected).lower())
        loc(selector).first.click()
        expect(loc(selector).first).to_have_attribute("aria-pressed", str(not selected).lower())
        assert not page.evaluate("uiDialogIsOpen()")

    def target(label):
        expect(loc(".nai-card.is-target .nai-title")).to_have_text(label)
        expect(loc("#naiRouteHint")).to_contain_text(label)

    assist = loc("#naiTagAssist")

    def check_categories(allowed, excluded):
        loc("#tagSearch").fill("")
        expect(loc("#catChips button[aria-pressed=true]")).to_be_visible()
        categories = loc("#catChips button").all_text_contents()
        by_key = page.evaluate("Object.fromEntries(PROMPT_TAGS.map(t => [t.en, t.c]))")
        assert all(by_key[key] in categories for key in allowed), categories
        assert all(by_key[key] not in categories for key in excluded), categories
        expect(loc("#tagGroups [data-en]").first).to_be_visible()

    def search(en, found):
        loc("#tagSearch").fill(en)
        if found:
            expect(loc(f'#tagGroups [data-en="{en}"]').first).to_be_visible()
        else:
            expect(loc("#tagGroups .tags-none")).to_be_visible()
            expect(loc("#tagGroups [data-en]")).to_have_count(0)

    try:
        catalog = page.evaluate("""() => {
          const counts = {base:0, character:0, interaction:0, negative:0, unknown:0};
          const examples = Object.fromEntries(PROMPT_TAGS.map(tag => [tag.en, tag]));
          for (const tag of PROMPT_TAGS) counts[NaiTags.classify(tag).scope]++;
          const placement = (name, scope) => NaiTags.matchesScope(examples[name], scope);
          const selected = {
            'looking at viewer':['表情','视线','character'],
            reading:['姿势','日常动作','character'],
            couple:['人数','双人','base'],
            futanari:['角色','性别特征','character'],
            uncensored:['画面呈现','遮罩与修饰','base'],
            rain:['背景','天气与时段','base']
          };
          const wrong = [];
          for (const [name, [category, subcategory, scope]] of Object.entries(selected)) {
            const tag = examples[name], actual = NaiTags.classify(tag).scope;
            if (!tag || tag.c !== category || tag.s !== subcategory || !placement(name, scope) || actual !== scope) wrong.push(name);
          }
          return {counts, wrong, size:PROMPT_TAGS.length,
            composite:NaiTags.toggle('red hair','red hair, blue eyes',true)};
        }""")
        assert catalog["size"] == 1627, catalog
        assert catalog["counts"] == {"base":307,"character":1111,"interaction":44,"negative":165,"unknown":0}, catalog
        assert catalog["wrong"] == [], catalog
        assert catalog["composite"] == "blue eyes, red hair", catalog
        click("#naiModeButton")
        target("Base")
        go("tags")
        expect(assist).to_have_attribute("aria-checked", "false")
        click("#naiTagAssist")
        expect(assist).to_have_attribute("aria-checked", "true")
        expect(loc("#tagContext")).to_contain_text("Base")
        check_categories(["2girls", "garden"], ["red hair", "lowres"])
        search("couple", True)
        search("smile", False)
        search("garden", True)
        search("lowres", False)
        chip("2girls")
        go("draw")
        expect(loc("#naiCharacters textarea")).to_have_count(2)
        target("Base")
        click("#naiCharacters .nai-card:first-child .nai-title")
        target("Character 1")
        click("#naiAddCharacter")
        target("Character 1")
        go("tags")
        search("2girls", False)
        check_categories(["red hair", "smile"], ["2girls", "garden", "lowres"])
        for en in ("reading", "hugging", "looking at viewer"):
            search(en, True)
        search("garden", False)
        chip("smile")
        chip("red hair")
        search("lowres", False)
        click("#naiTagAssist")
        expect(assist).to_have_attribute("aria-checked", "false")
        chip("lowres")
        chip("garden")
        expect(loc("#tagContext")).to_contain_text("Character 1")
        if desktop:
            expect(loc("#deskPosLabel")).to_contain_text("Character 1")
            expect(loc("#deskPos")).to_have_value("garden, red hair, smile")
        click("#naiTagAssist")
        expect(loc("#tagGroups .tags-none")).to_be_visible()
        search("red hair", True)
        expect(loc('#tagGroups [data-en="red hair"]').first).to_have_attribute("aria-pressed", "true")
        go("draw")
        expect(loc("#naiBase")).to_have_value("2girls")
        expect(loc("#naiNegative")).to_have_value("lowres")
        one, two, three = [loc("#naiCharacters textarea").nth(i) for i in range(3)]
        expect(one).to_have_value("garden, red hair, smile")
        expect(two).to_have_value("")
        click("#naiCharacters .nai-card:nth-child(2) textarea")
        target("Character 2")
        go("tags")
        chip("red hair")
        chip("long hair")
        chip("red hair", selected=True)
        chip("blue eyes")
        go("draw")
        target("Character 2")
        expect(two).to_have_value("blue eyes, long hair")
        expect(one).to_have_value("garden, red hair, smile")
        expect(three).to_have_value("")
        expect(loc(".nai-card.is-target")).to_have_count(1)
        expect(loc("#naiPromptPanel")).to_be_visible()
        assert page.evaluate("document.querySelector('#naiPromptPanel').scrollWidth <= document.querySelector('#naiPromptPanel').clientWidth + 1")
        click("#naiCharacters .nai-card:nth-child(2) .nai-rename")
        loc("#uiDialogInput").fill("小蓝")
        click("#uiDialogConfirm")
        target("小蓝")
        page.reload()
        target("小蓝")
        expect(two).to_have_value("blue eyes, long hair")
        go("tags")
        expect(assist).to_have_attribute("aria-checked", "true")
        expect(loc("#tagContext")).to_contain_text("小蓝")
        search("couple", False)
        chip("smile")
        go("draw")
        expect(two).to_have_value("blue eyes, long hair, smile")
        click(".nai-interaction summary")
        source, receiver = loc("#naiSource"), loc("#naiReceiver")
        pair = (source.input_value(), receiver.input_value())
        assert pair[0] != pair[1]
        click("#naiSwap")
        assert (receiver.input_value(), source.input_value()) == pair
        click("#naiSwap")
        action = loc("#naiAction")
        picker = loc("#naiActionSearch")
        hugging = '#naiActionTags [data-en="hugging"]'
        expect(loc("#naiActionTags button")).to_have_count(catalog["counts"]["interaction"])
        assert loc(".nai-interaction").evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        picker.fill("garden")
        expect(loc("#naiActionTags button")).to_have_count(0)
        picker.fill("HUGGING")
        expect(loc(hugging)).to_be_visible()
        picker.fill("搂抱")
        click(hugging)
        expect(action).to_have_value("hugging")
        expect(loc(hugging)).to_have_attribute("aria-pressed", "true")
        expect(one).to_have_value("garden, red hair, smile")
        expect(two).to_have_value("blue eyes, long hair, smile")
        click("#naiAddRelation")
        expect(one).to_have_value("garden, red hair, smile, source#hugging")
        expect(two).to_have_value("blue eyes, long hair, smile, target#hugging")
        # Reapplying the same relation manually must not add another pair.
        action.fill("hugging")
        click("#naiAddRelation")
        target("小蓝")
        expect(one).to_have_value("garden, red hair, smile, source#hugging")
        expect(two).to_have_value("blue eyes, long hair, smile, target#hugging")
        expect(three).to_have_value("")
        click("#genBtn")
        page.wait_for_function("() => !S.generating && S.history.some(r => r.backend==='api')")
        assert len(mock.online) == 1, mock.errors
        expected = "2girls|garden, red hair, smile, source#hugging|blue eyes, long hair, smile, target#hugging"
        assert mock.online[0]["prompt"] == expected, mock.online[0]["prompt"]
        assert mock.online[0]["negative_prompt"] == "lowres"
        click("#naiStandardButton")
        expect(loc("#posBox")).to_be_visible()
        loc("#posBox").fill("landscape")
        page.evaluate("applyHistoryPrompt(0)")
        target("小蓝")
        expect(two).to_have_value("blue eyes, long hair, smile, target#hugging")
        expect(loc("#naiNegative")).to_have_value("lowres")
        click("#naiCharacters .nai-card:nth-child(2) .nai-remove")
        click("#uiDialogConfirm")
        target("Base")
        click("#naiAddCharacter")
        assert page.evaluate("new Set([...document.querySelectorAll('#naiCharacters textarea')].map(a=>a.id)).size === 3")
        click("#naiCharacters .nai-card:nth-child(3) .nai-title")
        go("tags")
        chip("long hair")
        go("draw")
        expect(two).to_have_value("")
        expect(three).to_have_value("long hair")
        click("#genBtn")
        page.wait_for_function("() => !S.generating && S.history.length === 2")
        assert mock.online[-1]["prompt"].endswith("source#hugging||long hair")
        three.fill("long hair | smile")
        click("#genBtn")
        expect(loc("#toast")).to_contain_text("竖线")
        assert len(mock.online) == 2
        three.fill("long hair")
        click("#naiStandardButton")
        click("#naiModeButton")
        target("Character 3")
        expect(two).to_have_value("")
        expect(three).to_have_value("long hair")
        # A custom interaction uses the chosen pair, independent of the active card.
        if not loc(".nai-interaction").evaluate("el => el.open"):
            click(".nai-interaction summary")
        click("#naiSource + .cselect")
        click(".picker-sheet.show .picker-item:nth-child(3)")
        click("#naiReceiver + .cselect")
        click(".picker-sheet.show .picker-item:first-child")
        action.fill("passing a book")
        expect(loc("#naiActionTags [aria-pressed=true]")).to_have_count(0)
        click("#naiAddRelation")
        target("Character 3")
        expect(one).to_have_value("garden, red hair, smile, source#hugging, target#passing a book")
        expect(two).to_have_value("")
        expect(three).to_have_value("long hair, source#passing a book")
        # A compound shortcut must prefix both parts for the selected pair.
        picker.fill("握手对视")
        click("#naiActionTags button")
        click("#naiAddRelation")
        expect(one).to_have_value("garden, red hair, smile, source#hugging, target#passing a book, "
                                  "target#holding hands, target#looking at each other")
        expect(three).to_have_value("long hair, source#passing a book, source#holding hands, source#looking at each other")
        expect(two).to_have_value("")
        if not desktop:
            click("#drawModeRemote")
            assert not page.evaluate("NaiStudio.isActive()")
            click("#drawModeApi")
            click("#naiModeButton")
            target("Character 3")
        click("#naiStandardButton")
        go("tags")
        expect(assist).to_be_hidden()
        for en in ("garden", "smile", "lowres"):
            search(en, True)
        assert not mock.errors, mock.errors
        print("PASS", "desktop" if desktop else "phone", "shortcut filtering, selection, sorting, isolation, reload, interactions, request, history")
    finally:
        if mock.errors:
            print("Fixture errors:", mock.errors)
        page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", headless=True)
        try:
            check(browser, False)
            check(browser, True)
        finally:
            browser.close()
