"""Isolated dashboard and simulated responses only. Abort every other request."""
from pathlib import Path
import shutil
from playwright.sync_api import sync_playwright, expect

source = Path("business-owner.html").read_text()
card = source.index('<article class="panel settings-panel social-flow-card" id="fbCard"')
markup = source[card:source.index('<article id="fbProducts"', card)]
html = """<!doctype html><meta charset="utf-8">
<select id="businessSelect"><option value="store">DINOS</option></select>
<section id="socialMediaPlatformsDashboard">""" + markup + """</section>
<script>
window.StoreNestBusinessClient={
  auth:{getSession:async()=>({data:{session:{access_token:"fixture",user:{id:"owner"}}}}),
    onAuthStateChange(fn){window.signOut=()=>fn("SIGNED_OUT");return {data:{subscription:{}}}}},
  rpc:async()=>({data:{is_authorized:true}})
};
</script><script>""" + Path("facebook-pages.js").read_text() + "</script><script>" + Path("facebook-oauth.js").read_text() + "</script>"

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium"))
    for width in (375, 1363):
        page = browser.new_page(viewport={"width":width,"height":800})
        page.set_default_timeout(4000)
        calls = []
        def route(r):
            if r.request.url == "https://www.storenest.co.za/":
                return r.fulfill(content_type="text/html",body=html)
            if r.request.url == "https://www.storenest.co.za/api/facebook/oauth/start":
                if r.request.method == "GET":
                    return r.fulfill(json={"available":True})
                calls.append(r.request.post_data_json)
                return r.fulfill(status=400,json={"error":"simulated_cancel"})
            if r.request.url != "https://www.storenest.co.za/api/facebook/pages":
                return r.abort()
            body = r.request.post_data_json
            ident = body.get("accountId","")
            responses = dict(accounts={"accounts":["111","222"]},profile={"name":"Primary"},
                             list={"pages":[{"name":"DINOS Page","id":"100"}],"selectedPageId":"100"},
                             accountPages={"name":"Person "+ident,"pages":[{"name":"Page "+ident,"id":ident}]})
            return r.fulfill(json=responses[body["action"]])
        page.route("**/*",route)
        page.goto("https://www.storenest.co.za/")
        expect(page.locator("#fbSelected")).to_contain_text("DINOS Page")
        page.get_by_text("Person 222",exact=False).click()
        expect(page.locator("details[open]")).to_contain_text("Page 222")
        expect(page.locator("details[open]")).not_to_contain_text("Page 111")
        page.get_by_role("button",name="Connect another Facebook account").click()
        expect(page.locator("#fbStatus")).to_have_text("Authorization failed")
        assert calls == [{"businessId":"store","reauthorize":False,"addAccount":True}]
        page.evaluate("window.signOut()")
        expect(page.locator("details")).to_have_count(0)
        page.close()
    browser.close()
