"""Run with local Supabase JS 2.118.0 UMD path, DINOS items.json and Chromium. All network calls intercepted."""
from pathlib import Path
import json, os, sys, subprocess, shutil, base64, time
from urllib.parse import urlsplit, parse_qs
from playwright.sync_api import sync_playwright

origin="https://storenest-test.netlify.app"
sdk=Path(sys.argv[1]).resolve()
root=Path(subprocess.check_output(["node","netlify/owner/build.cjs",str(sdk)],
    env=dict(os.environ,NODE_ENV="test",STORENEST_PUBLIC_ORIGIN=origin),text=True).strip())
uid="10000000-0000-4000-8000-000000000001"
user=dict(id=uid,email="owner@example.invalid",role="authenticated",user_metadata={"full_name":"Test One"})
business=dict(id="ffb63b63-ecd0-4c34-8136-50af201c1f68",name="DINOS",owner_id=uid,slug="dinos",is_published=True)
def part(data):
    return base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=")
token=part({"alg":"HS256"})+"."+part({"sub":uid,"exp":int(time.time())+3600})+".ZmFrZQ"
events=[]
catalogue=Path(sys.argv[2]).resolve()
items=json.loads(catalogue.read_text())[1]
assert len(items)==7 and all(i["business_id"]==business["id"] for i in items)
def query(op):
    assert op=="read"
    return [business]
stamps=[]
mode="connected"
valid=False
def intercept(route):
    global valid
    req=route.request
    url=urlsplit(req.url)
    path=url.path
    if path.startswith("/api/"):
        stamps.append("unexpected API request")
        return route.abort()
    if path=="/rest/v1/business_items" and valid:
        if req.method=="GET":return route.fulfill(json=items,headers={"access-control-allow-origin":origin})
    for item in items:
        if req.url==item["image_url"]:return route.fulfill(path=catalogue.parent/item["id"],content_type="image/jpeg")
    if url.hostname=="cdn.jsdelivr.net" and path=="/npm/@supabase/supabase-js@2.118.0":
        return route.fulfill(path=sdk,content_type="application/javascript")
    if url.hostname=="cypbjzbagezdelmemuhb.supabase.co":
        if req.method=="OPTIONS":
            return route.fulfill(status=204,headers={"access-control-allow-origin":origin,
              "access-control-allow-methods":"GET, POST, OPTIONS","access-control-allow-headers":"* , authorization"})
        def reply(data,status=200):
            return route.fulfill(status=status,json=data,headers={"access-control-allow-origin":origin})
        if path=="/auth/v1/token":
            if mode=="busy":return reply({"code":"over_request_rate_limit","message":"Rate limited"},429)
            if req.post_data_json.get("password")!="isolated-owner" or req.post_data_json.get("email")!=user["email"]:
                events.append("rejected")
                return reply({"message":"Invalid login credentials","code":"invalid_credentials"},400)
            events.append("login"); valid=True
            return reply(dict(access_token=token,refresh_token="synthetic",token_type="bearer",expires_in=3600,user=user))
        if not valid or req.headers.get("authorization")!="Bearer "+token:
            return reply({},401)
        if path=="/auth/v1/user":
            events.append("restore")
            return reply(user)
        if path=="/auth/v1/logout":
            events.append("logout"); valid=False
            return reply({})
        if path=="/rest/v1/rpc/register_business_owner_profile":
            stamps.append("write")
            return reply(None)
        if path.startswith("/rest/v1/rpc/facebook_"):
            stamps.append(path)
            own=query("read")[0]
            linked=own["slug"]=="dinos" and req.post_data_json["p_business_id"]==own["id"]
            if mode=="denied":return reply({},403)
            if mode=="missing":linked=False
            if path.endswith("facebook_oauth_connection_status"):
                return reply([dict(is_authorized=linked,authorized_at="2026-01-01T12:00:00Z")])
            return reply([dict(is_authorized=linked,selected_page_id='1420850784453881' if linked else None,selected_page_name='StoreNest' if linked else None)])
        if path=="/rest/v1/businesses":
            if parse_qs(url.query).get("owner_id")==["eq."+uid]:
                events.append("owned")
                return reply(query('read')[0] if 'vnd.pgrst.object' in req.headers.get('accept','') else query('read'))
            return reply([])
        return reply([])
    if url.hostname=="storenest-test.netlify.app":
        file=(root/path.lstrip("/")).resolve()
        if file.is_relative_to(root) and file.is_file():
            if path=="/business-owner.html":
                return route.fulfill(body=file.read_text(),content_type="text/html",headers={"Content-Security-Policy":(root/"_headers").read_text().split("Content-Security-Policy: ")[1].splitlines()[0]})
            return route.fulfill(path=file)
    route.abort()

try:
    with sync_playwright() as pw:
        b=pw.chromium.launch(args=["--host-resolver-rules=MAP * ~NOTFOUND","--no-proxy-server"],executable_path=os.environ.get("CHROMIUM"))
        p=b.new_page(service_workers="block")
        p.set_default_timeout(10000)
        p.route("**/*",intercept)
        p.route_web_socket("**/*", lambda ws: None)  # Mock without connecting to the realtime server.)
        errors=[]
        p.on("pageerror",lambda e: errors.append(type(e).__name__))
        p.goto(origin+"/business-owner.html")
        def wait(expr):
            for i in range(100):
                if p.evaluate(expr):return
                p.wait_for_timeout(100)
            raise AssertionError(expr)
        def login():
            p.fill("#loginEmail",user["email"])
            p.fill("#loginPassword","isolated-owner")
            p.click("#loginForm [type=submit]")
        def verify():
            wait("currentBusiness?.name==='DINOS' && fbStatus.textContent==='Connection saved' && fbSelected.textContent.includes('1420850784453881') && fbSelected.textContent.includes('StoreNest') && fpList.children.length===7")
            assert p.locator('#fpList button[data-kind]:disabled').count()==7
            assert p.locator('#fbDisconnect').is_hidden()
            assert p.locator('#fpPublished').inner_text()=="—"
            print("PASS DINOS, seven products, StoreNest Page, locked controls")
        assert p.locator("#storeNestTopBar .logo").is_visible()
        p.fill("#loginEmail",user["email"])
        p.fill("#loginPassword","wrong")
        p.click("#loginForm [type=submit]")
        wait("authStatus.textContent.includes('did not match')")
        mode="busy"
        login()
        wait("authStatus.textContent.includes('Too many attempts')")
        mode="connected"
        login()
        verify()
        assert p.locator("#signIn").is_hidden() and p.locator("#businessTitle").inner_text()=="DINOS"
        print("PASS invalid credentials, rate limit and retry")
        mode="missing"
        p.click("#facebookRefresh")
        wait("fbStatus.textContent==='Not connected' && fbSelected.hidden")
        mode="denied"
        p.click("#facebookRefresh")
        wait("fbStatus.textContent==='Status unavailable' && fbSelected.hidden")
        mode="connected"
        p.click("#facebookRefresh")
        verify()
        print("PASS no connection, RPC denial, stale Page cleared and restored")
        p.set_viewport_size({"width":390,"height":844})
        p.reload()
        verify()
        assert p.evaluate("document.documentElement.scrollWidth<=innerWidth")
        p.click("#logoutButton")
        wait("!currentUser && !currentBusiness && !loginForm.hidden")
        assert p.locator("#loginEmail").is_visible()
        assert p.evaluate("document.documentElement.scrollWidth<=innerWidth")
        print("PASS logout")
        login()
        verify()
        valid=False
        p.reload()
        p.wait_for_load_state("networkidle")
        assert p.evaluate("!currentUser && !currentBusiness && !loginForm.hidden && socialMediaPlatformsDashboard.hidden")
        business['owner_id']="wrong"
        login()
        wait("authStatus.textContent.includes('Could not verify')")
        assert p.evaluate("!currentUser && !currentBusiness && socialMediaPlatformsDashboard.hidden")
        print("PASS revoked session and foreign owner blocked")
        assert not errors and set(stamps)=={"/rest/v1/rpc/facebook_oauth_connection_status","/rest/v1/rpc/facebook_page_selection_status"}
        b.close()
finally:
    shutil.rmtree(root)
