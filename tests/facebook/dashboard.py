"""Run from repo root with Playwright and Chromium. Intercept every request.
Only the Facebook panel is mounted. Session, backend and provider responses are fixtures.
"""
from pathlib import Path
from playwright.sync_api import sync_playwright
import re
import os
from tempfile import mkdtemp
output=Path(os.environ.get("FB_SCREENSHOTS") or mkdtemp(prefix="facebook-ui-"))
output.mkdir(parents=True,exist_ok=True)
print(output)
s=Path('business-owner.html').read_text()
css=''.join(re.findall('<style.*?>(.*?)</style>',s,re.S))
section=s[s.index('<section class="dashboard-section" data-section-view="social-media-platforms"'):s.index('<section class="dashboard-section" data-section-view="orders"')].replace('Dashboard" hidden','Dashboard"')
html='<meta charset=utf-8><style>'+css+'''#socialMediaPlatformsDashboard{min-height:0}#test{padding:18px;background:#f4f7f6;color:#142920}#test>header{font-size:12px;color:#963f19;display:flex;align-items:center;justify-content:space-between;gap:14px;margin-bottom:18px}#test select{width:45%;min-width:0}</style><div id="test"><header><b>StoreNest · TEST DATA ONLY</b><select id="businessSelect"><option value="A">Test Bakery</option><option value="B">Test Florist</option></select></header>'''+section+'''</div><script>
let mode=new URL(location).searchParams.get("mode"),auth=true;
let active=b=>JSON.parse(localStorage.getItem(b)||'{"connected":false}');
let set=(b,x)=>localStorage.setItem(b,JSON.stringify(x));
let session={user:{id:"tester"},access_token:"test"};
window.StoreNestBusinessClient={auth:{getSession:async()=>({data:{session:auth?session:null}}),
onAuthStateChange:f=>{window.authEvent=f;return {data:{subscription:{unsubscribe(){}}}}}},
rpc:async(n,{p_business_id:b})=>({data:[{is_authorized:active(b).connected,selected_page_name:active(b).page?"Bakery Test Page":null,selected_page_id:active(b).page}]})};
let trigger=()=>dispatchEvent(new Event('storenest:facebook-refresh'));
let picture='https://example.fbcdn.net/test.jpg';
window.fetch=async(url,o)=>{
if(!o.body)return Response.json({available:true});
let {action,pageId,businessId:b}=JSON.parse(o.body);
if(url.endsWith("start"))return new Promise(resolve=>window.openLogin=()=>resolve(Response.json({authorization_url:"https://www.facebook.com/mock"})));
if(action==="disconnect"){set(b,{connected:false});return Response.json({disconnected:true})}
if(!active(b).connected)throw Error();
if(mode==="wait")await new Promise(resolve=>setTimeout(resolve,1300));
if(mode==="expired")return Response.json({error:"authorization_expired"},{status:403});
if(mode==="pages-error"&&action==="list")return Response.json({error:"facebook_pages_unavailable"},{status:502});
let pages=[{name:"Bakery Test Page",id:"111111101",picture},{name:"Weekend Market",id:"111111102"}];
if(action==="select"){set(b,{connected:true,page:pageId});return Response.json({selectedPage:pages.find(x=>x.id===pageId)})}
return Response.json(action==="profile"?{name:"Alex Example",picture}:{pages,selectedPageId:active(b).page});
};
</script>'''+''.join('<script>'+Path(f).read_text()+'</script>' for f in ['facebook-pages.js','facebook-oauth.js'])
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM'))
 p=b.new_page(viewport={'width':760,'height':1700});p.set_default_timeout(3500)
 errors=[]
 p.on('pageerror',lambda e:errors.append(str(e)))
 p.on('dialog',lambda d:d.accept())
 def handler(r):
  if r.request.resource_type=='document':r.fulfill(content_type='text/html',body=html)
  elif 'example.fbcdn.net' in r.request.url:r.fulfill(content_type='image/svg+xml',body='<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><rect width="60" height="60" fill="#cce3ff"/><circle cx="30" cy="22" r="11" fill="#245086"/><circle cx="30" cy="55" r="20" fill="#245086"/></svg>')
  else:r.abort()
 p.route('**/*',handler)
 url='https://storenest-eight.vercel.app/business-owner.html'
 def go(q=''):p.goto(url+q+'#facebook')
 def check(t):p.wait_for_function("t=>document.getElementById('test').innerText.includes(t)",arg=t)
 def shot(name,t):
  check(t)
  assert p.locator('#fbCard input[role=switch]').is_disabled()
  p.locator('#test').screenshot(path=output/(name+'.png'))
  print(name)
 go("?mode=normal")
 shot('01-Not-connected','Not connected')
 p.click('#facebookConnectButton')
 shot('02-Connecting','Connecting')
 p.evaluate('set("A",{connected:true})')
 go('?mode=wait')
 shot('03-Authorized-and-saved','Authorization successful')
 shot('04-Choose-a-Page','Bakery Test Page')
 p.locator('#facebookPageOptions input').first.check()
 p.click('#facebookPageContinue')
 shot('05-Page-saved','Page verified')
 p.reload()
 check('Page verified')
 assert p.locator('#fbSelected').inner_text().startswith('Bakery Test Page')
 p.evaluate('socialMediaPlatformsDashboard.hidden=true;socialMediaPlatformsDashboard.hidden=false;trigger()')
 check('Account verified')
 p.click('#fbChange')
 shot('06-Change-Page','Cancel change')
 p.locator('#facebookPageOptions input').last.check()
 p.click('#facebookPageContinue')
 check('Page verified')
 assert 'Weekend Market' in p.inner_text('#fbSelected')
 p.evaluate('auth=false;authEvent("SIGNED_OUT")')
 assert 'Alex Example' not in p.inner_text('#test')
 p.evaluate('auth=true;authEvent("SIGNED_IN",session)')
 check('Weekend Market')
 p.select_option('#businessSelect','B')
 check('Not connected')
 assert 'Alex Example' not in p.inner_text('#test')
 p.select_option('#businessSelect','A')
 check('Weekend Market')
 p.click('#facebookRefresh')
 check('Page verified')
 p.click('#fbDisconnect')
 shot('07-Disconnected','Facebook disconnected')
 p.click('#facebookConnectButton')
 check('Connecting')
 p.evaluate('set("A",{connected:true});trigger()')
 check('Account verified')
 assert p.is_hidden('#fbSelected')
 go('?mode=expired')
 shot('08-Expired','Access expired')
 go('?mode=pages-error')
 shot('09-Pages-unavailable','Pages unavailable')
 p.evaluate('set("A",{connected:false})')
 go('?fb_error=authorization')
 shot('10-Authorization-failed','Authorization failed')
 go('?fb_error=persistence')
 shot('11-Save-failed','Connection save failed')
 p.evaluate('set("A",{connected:true,page:"111111101"})')
 p.set_viewport_size({'width':390,'height':1600})
 go("?mode=normal")
 shot('12-Mobile-connected','Page verified')
 assert p.evaluate('fbCard.scrollWidth<=fbCard.clientWidth')
 assert not errors,errors
 print('PASS')
