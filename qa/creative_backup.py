"""Round-trip creative backups between the phone and desktop editors.

Run: python qa/creative_backup.py
Requires Microsoft Edge, Python, Playwright and Pillow. Browser profiles and
all fixture data are temporary; network requests are served locally or blocked.
"""
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

import desktop_recovery
import phone_modes

ROOT = Path(__file__).resolve().parents[1]
PNG_DATA = "data:image/png;base64," + phone_modes.base64.b64encode(phone_modes.PNG.getvalue()).decode()
CHAT_IMAGE_ID = "qa_image_original"


def app_frame(page):
    for frame in page.frames:
        if frame.locator("#creativeBackup").count():
            return frame
    if page.locator("#creativeBackup").count():
        return page.main_frame
    expect(page.frame_locator("#toolsFrame").locator("#creativeBackup")).to_be_visible()
    for frame in page.frames:
        if frame.locator("#creativeBackup").count():
            return frame
    raise AssertionError("creative backup UI did not load")


def open_backup(page):
    frame = app_frame(page)
    frame.evaluate("showPage('settings'); jumpSettings('ux')")
    expect(frame.locator("#creativeBackup")).to_be_visible()
    return frame


def seed(page, mobile=False):
    data = {
        "pos": [{"name": "晨雾", "text": "soft morning mist"}],
        "neg": [{"name": "负向", "text": "low quality"}],
        "lab": {"favorites": ["QA artist"], "notes": {"QA artist": "blue palette"},
                "presets": [{"id": "qa_artist_set", "name": "QA set", "category": "soft",
                             "weights": [{"name": "QA artist", "weight": 1.2}]}]},
        "card": {"id": "qa_card", "name": "QA character", "summary": "test card",
                 "description": "", "personality": "", "scenario": "", "systemPrompt": "",
                 "postHistoryInstructions": "", "writingStyle": "", "outputFormat": "",
                 "storyOutline": "", "relationships": "", "greeting": "", "exampleDialogue": "",
                 "tags": [], "alternateGreetings": [], "worldBookEntries": []},
        "session": {"id": "qa_session", "title": "QA chat", "createdAt": 1700000000000,
                    "updatedAt": 1700000001000, "activeAt": 1700000001000,
                    "messages": [{"role": "user", "content": "describe this image", "ts": 1700000001000,
                                  "images": [{"id": CHAT_IMAGE_ID, "name": "reference.png",
                                              "width": 480, "height": 360, "mime": "image/png"}]},
                                 {"role": "assistant", "content": "a blue reference image", "ts": 1700000002000}]},
        "books": {"enabled": True, "books": [{"id": "qa_book", "name": "QA world",
                   "entries": [{"uid": 0, "key": ["mist"], "keysecondary": [], "comment": "weather",
                                "content": "A quiet misty morning.", "disable": False,
                                "constant": False, "selective": True, "order": 100,
                                "position": 0, "depth": 4, "probability": 100}]}]},
    }
    if mobile:
        page.add_init_script("""(() => {
          document.addEventListener('DOMContentLoaded', () => {
            if (!window.AndroidBridge) return;
            const read=()=>JSON.parse(sessionStorage.getItem('qaChatImages') || '{}');
            const write=value=>sessionStorage.setItem('qaChatImages',JSON.stringify(value));
            const images=read();
            images.qa_image_original=%s;
            write(images);
            window.qaChatImages=images;
            window.AndroidBridge.loadChatImageData=id=>read()[id] || '';
            window.AndroidBridge.cacheChatImage=(value,id)=>{const next=read();next[id]=value;write(next);window.qaChatImages=next;return true};
            window.AndroidBridge.pruneChatImages=ids=>{
              const keep=new Set(JSON.parse(ids)),next=read();
              for(const id of Object.keys(next)) if(!keep.has(id)) delete next[id];
              write(next);window.qaChatImages=next;
            };
          },{once:true});
        })();""" % json.dumps(PNG_DATA))
    page.evaluate("""async data => {
      localStorage.setItem('comfy_custom_presets', JSON.stringify({pos:data.pos, neg:data.neg}));
      localStorage.setItem('comfydraw_artist_lab_v1', JSON.stringify(data.lab));
      localStorage.setItem('comfydraw_llm_imported_cards_v1', JSON.stringify([data.card]));
      localStorage.setItem('comfydraw_llm_sessions_v1', JSON.stringify({version:1,modes:{
        prompt:{activeSessionId:'qa_prompt',sessions:[{id:'qa_prompt',title:'QA prompt',createdAt:1,updatedAt:1,activeAt:1,messages:[]}]},
        'card:qa_card':{activeSessionId:data.session.id,sessions:[data.session]}
      }}));
      localStorage.setItem('studio_draft_v1:[\"api\"]', JSON.stringify({time:1700000003000,fields:{posBox:'clean api draft',negBox:'avoid blur'}}));
      localStorage.setItem('studio_draft_v1:[\"direct\",\"192.168.7.8:8188\",\"qa.json\",false]',
        JSON.stringify({time:1700000003000,fields:{'6:text':{kind:'positive:string:text',value:'clean workflow draft'},
          secret:{kind:'text:string:api_key',value:'DRAFT_SECRET_MUST_NOT_EXPORT'}}}));
      localStorage.setItem('comfydraw_api_key', 'API_SECRET_MUST_NOT_EXPORT');
      localStorage.setItem('comfydraw_llm_key_v1', 'CHAT_SECRET_MUST_NOT_EXPORT');
      const req=indexedDB.open('comfydraw-worldbooks',1);
      await new Promise((resolve,reject)=>{
        req.onupgradeneeded=()=>req.result.createObjectStore('library');
        req.onerror=()=>reject(req.error);
        req.onsuccess=()=>{
          const tx=req.result.transaction('library','readwrite');
          tx.objectStore('library').put(data.books,'state');
          tx.oncomplete=()=>{req.result.close();resolve()};
          tx.onabort=()=>reject(tx.error);
        };
      });
      if (window.AndroidBridge) {
        window.qaChatImages = Object.create(null);
        window.AndroidBridge.loadChatImageData = id => window.qaChatImages[id] || '';
        window.AndroidBridge.cacheChatImage = (value,id) => {window.qaChatImages[id]=value;return true};
        window.AndroidBridge.pruneChatImages = ids => {
          const keep=new Set(JSON.parse(ids));
          for(const id of Object.keys(window.qaChatImages)) if(!keep.has(id)) delete window.qaChatImages[id];
        };
        window.qaChatImages['qa_image_original'] = %s;
        sessionStorage.setItem('qaChatImages', JSON.stringify(window.qaChatImages));
      }
    }""" % json.dumps(PNG_DATA), data)
    if mobile:
        assert page.evaluate("window.AndroidBridge && qaChatImages.qa_image_original")


def export_backup(page):
    frame = app_frame(page)
    frame.evaluate("""() => {
      window.__backupText='';
      window.showSaveFilePicker=async()=>({createWritable:async()=>({
        write:async blob=>{window.__backupText=await blob.text()}, close:async()=>{}
      })});
    }""")
    frame.locator("#backup-roles").check()
    frame.locator("#backup-images").check()
    frame.locator("#backupExport").click()
    frame.wait_for_function("() => window.__backupText.length > 0")
    return frame.evaluate("window.__backupText")


def import_backup(page, payload):
    frame = app_frame(page)
    frame.locator("#backup-roles").check()
    frame.locator("#backup-images").check()
    frame.locator("#backupFile").set_input_files({
        "name": "creative-backup.json", "mimeType": "application/json",
        "buffer": json.dumps(payload, ensure_ascii=False).encode("utf-8"),
    })


def confirm_import(page):
    frame = app_frame(page)
    expect(frame.locator("#uiDialogConfirm")).to_be_visible()
    frame.locator("#uiDialogConfirm").click()
    expect(frame.locator("#uiDialogConfirm")).to_be_visible()
    frame.locator("#uiDialogConfirm").click()
    page.wait_for_load_state("domcontentloaded")
    open_backup(page)


def assert_imported(page, mobile=False):
    frame = app_frame(page)
    assert frame.evaluate("JSON.parse(localStorage.comfy_custom_presets).pos[0].text") == "soft morning mist"
    assert frame.evaluate("JSON.parse(localStorage.comfydraw_artist_lab_v1).favorites[0]") == "QA artist"
    assert frame.evaluate("JSON.parse(localStorage.comfydraw_llm_imported_cards_v1).some(c=>c.name==='QA character')")
    chat_id = frame.evaluate("""() => {
      const store=JSON.parse(localStorage.comfydraw_llm_sessions_v1);
      const session=store.modes[Object.keys(store.modes).find(k=>k.startsWith('card:'))].sessions[0];
      return session.messages[0].images[0].id;
    }""")
    if mobile:
        assert frame.evaluate("id => !!window.qaChatImages[id]", chat_id)
        image_data = frame.evaluate("id => window.qaChatImages[id]", chat_id)
    else:
        image_data = frame.evaluate("id => DeskMedia.getDataUrl('chat',id)", chat_id)
    assert image_data == PNG_DATA
    assert frame.evaluate("""async () => {
      const db=await new Promise((resolve,reject)=>{
        const r=indexedDB.open('comfydraw-worldbooks',1); r.onsuccess=()=>resolve(r.result); r.onerror=()=>reject(r.error);
      });
      return await new Promise((resolve,reject)=>{
        const r=db.transaction('library').objectStore('library').get('state');
        r.onsuccess=()=>{db.close();resolve(r.result.books.some(b=>b.name==='QA world'))};
        r.onerror=()=>reject(r.error);
      });
    }""")


def round_trip(browser):
    phone, phone_mock = phone_modes.new_phone(browser, configured=False)
    desktop = browser.new_page(viewport={"width": 1280, "height": 900}, service_workers="block")
    desktop_mock = desktop_recovery.OfflineStudio()
    desktop.route("**/*", desktop_mock.serve)
    desktop.on("pageerror", lambda error: desktop_mock.errors.append(str(error)))
    try:
        open_backup(phone)
        seed(phone, mobile=True)
        phone_payload = json.loads(export_backup(phone))
        assert phone_payload["format"] == "comfydraw-creative" and phone_payload["version"] == 1
        assert "API_SECRET_MUST_NOT_EXPORT" not in json.dumps(phone_payload)
        assert "CHAT_SECRET_MUST_NOT_EXPORT" not in json.dumps(phone_payload)
        assert "DRAFT_SECRET_MUST_NOT_EXPORT" not in json.dumps(phone_payload)
        assert "192.168.7.8:8188" not in json.dumps(phone_payload)
        assert phone_payload["data"]["images"][CHAT_IMAGE_ID] == PNG_DATA

        desktop.goto(desktop_recovery.URL + "tools/index.html")
        desktop_frame = open_backup(desktop)
        import_backup(desktop, phone_payload)
        confirm_import(desktop)
        assert_imported(desktop)
        desktop_payload = json.loads(export_backup(desktop))
        assert desktop_payload["data"]["images"]

        import_backup(phone, desktop_payload)
        confirm_import(phone)
        assert_imported(phone, mobile=True)
        print("PASS phone → desktop → phone preserves selected creative data and chat images")

        phone_frame = app_frame(phone)
        before = phone_frame.evaluate("""() => JSON.stringify({
          prompts:localStorage.getItem('comfy_custom_presets'), cards:localStorage.getItem('comfydraw_llm_imported_cards_v1'),
          chats:localStorage.getItem('comfydraw_llm_sessions_v1'), lab:localStorage.getItem('comfydraw_artist_lab_v1')
        })""")
        import_backup(phone, desktop_payload)
        expect(phone_frame.locator("#backupStatus")).to_contain_text("重复")
        assert phone_frame.evaluate("""() => JSON.stringify({
          prompts:localStorage.getItem('comfy_custom_presets'), cards:localStorage.getItem('comfydraw_llm_imported_cards_v1'),
          chats:localStorage.getItem('comfydraw_llm_sessions_v1'), lab:localStorage.getItem('comfydraw_artist_lab_v1')
        })""") == before

        damaged = json.loads(json.dumps(desktop_payload))
        damaged["data"]["prompts"]["pos"].append({"name": "corrupt", "text": "must not write"})
        import_backup(phone, damaged)
        expect(phone_frame.locator("#backupStatus")).to_contain_text("损坏")
        assert phone_frame.evaluate("""() => JSON.stringify({
          prompts:localStorage.getItem('comfy_custom_presets'), cards:localStorage.getItem('comfydraw_llm_imported_cards_v1'),
          chats:localStorage.getItem('comfydraw_llm_sessions_v1'), lab:localStorage.getItem('comfydraw_artist_lab_v1')
        })""") == before
        assert not phone_mock.errors, phone_mock.errors
        assert not desktop_mock.errors, desktop_mock.errors
        print("PASS repeated import is idempotent; damaged package leaves local records unchanged")
    finally:
        phone.close()
        desktop.close()


def main():
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="msedge", headless=True)
        try:
            round_trip(browser)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
