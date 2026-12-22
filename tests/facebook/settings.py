"""Offline checks for the owner panel using synthetic Facebook and admin responses."""
from pathlib import Path
import re
import shutil
from playwright.sync_api import sync_playwright, expect

owner = Path("business-owner.html").read_text()
start = owner.index('<section class="dashboard-section" data-section-view="social-media-platforms"')
panel = owner[start:owner.index('<section class="dashboard-section" data-section-view="orders"', start)]
panel = panel.replace('id="socialMediaPlatformsDashboard" hidden', 'id="socialMediaPlatformsDashboard"')
script = next(s for s in re.findall(r"<script>(.*?)</script>", owner, re.S) if "fbSettingsToggle" in s)
styles = re.findall(r"<style>(.*?)</style>", owner, re.S)
styles.insert(1, Path("theme.css").read_text())
styles.append(Path("facebook-products.css").read_text())
scripts = [script] + [Path(f"facebook-{name}.js").read_text() for name in ("api-config", "pages", "oauth")]
fixture = """<!doctype html><meta name="viewport" content="width=device-width"><style>""" + "\n".join(styles) + """
</style><select hidden id="businessSelect"><option value="one">Test store</option></select>""" + panel + """
<script>
const admin=location.pathname==='/admin';
window.StoreNestBusinessClient={
 auth:{getSession:async()=>({data:{session:{access_token:'fixture',user:{id:'user'}}}}),
 onAuthStateChange:()=>({data:{subscription:{}}})},
 rpc:async name=>name==='get_facebook_api_configuration_status'
 ? (admin?{data:{is_configured:false,oauth_redirect_url:'https://fixture.invalid/callback'}}:{error:true})
 : {data:{is_authorized:false}}
};
</script><script>""" + "</script><script>".join(scripts) + "</script>"

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=shutil.which('google-chrome') or shutil.which('chromium'))
    for width, theme, admin in [(320,'light',False),(390,'dark',True),(800,'light',True),(1440,'dark',False)]:
        page = browser.new_page(viewport=dict(width=width,height=840))
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.route("**/*", lambda route: route.fulfill(content_type='text/html',body=fixture)
                   if route.request.resource_type=='document' else route.fulfill(json={'accounts':[]}))
        url = 'https://fixture.invalid/' + ('admin' if admin else 'owner')
        page.goto(url)
        page.evaluate("theme=>document.documentElement.dataset.theme=theme", theme)
        toggle = page.get_by_role("button", name="Facebook settings", exact=True)
        expect(toggle).to_have_attribute("aria-expanded","false")
        expect(page.locator("#fbSettings")).to_be_hidden()
        expect(page.locator("#fpTitle")).to_be_visible()
        if width == 1440:
            assert toggle.bounding_box()['x'] > width/2
        toggle.click()
        expect(toggle).to_have_attribute("aria-expanded","true")
        for selector in ['#fbCard','#fbPermissions','.social-config-card','#fbProducts']:
            expect(page.locator(selector)).to_be_visible()
        expect(page.locator('#fbSettings').get_by_text('Your Facebook accounts',exact=True)).to_be_visible()
        assert page.locator('#facebookAdminConfigEditor').is_visible() == admin
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        toggle.press("Space")
        expect(page.locator("#fbSettings")).to_be_hidden()
        expect(page.locator("#fpTitle")).to_be_visible()
        page.goto(url+"?fb_error=page#facebook")
        expect(toggle).to_have_attribute("aria-expanded","true")
        expect(page.locator('#fbAlert')).to_be_visible()
        assert not errors, errors
        print(width, theme, 'admin' if admin else 'owner', 'PASS')
        page.close()
    browser.close()
