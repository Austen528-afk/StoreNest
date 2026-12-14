"""Run with local Supabase JS 2.118.0 UMD path and Chromium. All network calls intercepted."""
from pathlib import Path
import json, os, sys, subprocess, shutil, base64, time
from urllib.parse import urlsplit, parse_qs
from playwright.sync_api import sync_playwright

origin="https://storenest-test.netlify.app"
sdk=Path(sys.argv[1]).resolve()
root=Path(subprocess.check_output(["node","netlify/isolated/build.cjs","--test-output"],
    env=dict(os.environ,NODE_ENV="test",STORENEST_PUBLIC_ORIGIN=origin),text=True).strip())
uid="10000000-0000-4000-8000-000000000001"
user=dict(id=uid,email="owner@example.invalid",role="authenticated",user_metadata={"full_name":"Isolated owner"})
business=dict(id="ffb63b63-ecd0-4c34-8136-50af201c1f68",name="DINOS",owner_id=uid,slug="dinos",is_published=True)
def part(data):
    return base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=")
token=part({"alg":"HS256"})+"."+part({"sub":uid,"exp":int(time.time())+3600})+".ZmFrZQ"
events=[]
valid=True
def intercept(route):
    req=route.request
    url=urlsplit(req.url)
    path=url.path
    if url.hostname=="cdn.jsdelivr.net" and path=="/npm/@supabase/supabase-js@2.118.0":
        return route.fulfill(path=sdk,content_type="application/javascript")
    if url.hostname=="cypbjzbagezdelmemuhb.supabase.co":
        if req.method=="OPTIONS":
            return route.fulfill(status=204,headers={"access-control-allow-origin":origin,
              "access-control-allow-methods":"GET, POST, OPTIONS","access-control-allow-headers":"* , authorization"})
        def reply(data,status=200):
            return route.fulfill(status=status,json=data,headers={"access-control-allow-origin":origin})
        if path=="/auth/v1/token":
            if req.post_data_json["password"]!="isolated-owner":
                events.append("rejected")
                return reply({"message":"Invalid login credentials","code":"invalid_credentials"},400)
            events.append("login")
            return reply(dict(access_token=token,refresh_token="synthetic",token_type="bearer",expires_in=3600,user=user))
        if not valid:
            events.append("revoked")
            return reply({"code":"session_not_found","message":"Session not found"},401)
        if path=="/rest/v1/rpc/register_business_owner_profile":
            events.append("profile-write")
            return reply({})
        if req.headers.get("authorization")!="Bearer "+token:
            return reply({},401)
        if path=="/auth/v1/user":
            events.append("restore")
            return reply(user)
        if path=="/auth/v1/logout":
            events.append("logout")
            return reply({})
        if path=="/rest/v1/businesses":
            if parse_qs(url.query).get("owner_id")==["eq."+uid]:
                events.append("owned")
                return reply([business])
            return reply([])
        return reply([])
    if url.hostname=="storenest-test.netlify.app":
        if path=="/api/storefront-config":
            return route.fulfill(json=dict(environment="production",url="https://cypbjzbagezdelmemuhb.supabase.co",
                publishableKey="sb_publishable_synthetic_fixture",paystackEnabled=False))
        if path=="/api/facebook/oauth/start":
            return route.fulfill(json={"available":False})
        file=(root/path.lstrip("/")).resolve()
        if file.is_relative_to(root) and file.is_file():
            return route.fulfill(path=file)
    route.abort()

try:
    with sync_playwright() as pw:
        b=pw.chromium.launch(executable_path=os.environ.get("CHROMIUM"))
        p=b.new_page(service_workers="block")
        p.set_default_timeout(10000)
        p.route("**/*",intercept)
        p.route_web_socket("**/*", lambda ws: None)  # Mock without connecting to the realtime server.
        p.goto(origin+"/business-owner.html#login")
        if not p.locator("#loginForm").is_visible():
            p.locator('[data-switch="login"]:visible').first.click()
        p.fill("#loginEmail",user["email"])
        p.fill("#loginPassword","rejected-test")
        p.click("#loginForm [type=submit]")
        p.wait_for_selector("#loginForm [type=submit]:enabled")
        assert events==["rejected"] and p.evaluate("currentUser===null")
        p.fill("#loginPassword","isolated-owner")
        p.click("#loginForm [type=submit]")
        p.wait_for_function("currentBusiness?.name==='DINOS'")
        p.reload()
        p.wait_for_function("currentBusiness?.name==='DINOS'")
        assert events.count("login")==1 and "restore" in events and events.count("owned")>=2
        p.locator("#logoutButton").evaluate("el=>el.click()")
        p.wait_for_function("currentUser===null && currentBusiness===null && ownerBusinesses.length===0")
        assert "logout" in events
        p.reload()
        p.wait_for_function("authClient!==null")
        assert p.evaluate("async()=>!(await authClient.auth.getSession()).data.session && !currentBusiness")
        assert "profile-write" not in events
        p.goto(origin+"/business-owner.html#login")
        p.fill("#loginEmail",user["email"])
        p.fill("#loginPassword","isolated-owner")
        p.click("#loginForm [type=submit]")
        p.wait_for_function("currentBusiness?.name==='DINOS'")
        valid=False
        p.reload()
        p.wait_for_load_state("networkidle")
        assert "revoked" in events and "profile-write" not in events
        assert p.evaluate("!currentUser && !currentBusiness && !ownerBusinesses.length && activeView!=='account'")
        print("PASS ordinary login and reload without profile writes, revoked session denied")
        print("PASS rejected login, owner login, scoped DINOS, restore, logout, reload")
        b.close()
finally:
    shutil.rmtree(root)
