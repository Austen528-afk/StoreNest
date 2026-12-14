"""Run from repo root: python tests/facebook/products.py /path/to/items.json
Use a trusted snapshot [business, products] of at least two public fixed-price
products, with primary images saved next to the JSON under their item UUIDs.
Every request is intercepted. No auth, publication, mutation or external traffic.
"""
import json,os,subprocess,base64
from pathlib import Path
from urllib.parse import urlsplit,parse_qs
from playwright.sync_api import sync_playwright
import sys
from tempfile import mkdtemp
source=Path(sys.argv[1])
output=Path(os.environ.get('FB_SCREENSHOTS') or mkdtemp(prefix="fb-catalogue-"))
output.mkdir(parents=True,exist_ok=True)
print(output)
d,a=json.loads(source.read_text())
assert len(a)>=2 and all(x['business_id']==d['id'] and x['item_type']=='product' for x in a)
images={x['image_url']:x['id'] for x in a}
a.sort(key=lambda x:x['display_order'])
url='https://storenest-eight.vercel.app/'
errors=[];calls=[]
check_state='unverified'
post_number=87
pilot=dict(phase='unpublished',version='0',pageId='123456',itemId=a[0]['id'])
ad_results={}
ad_requests=[]
fail_ad=False
def route(r):
 global post_number
 u=r.request.url; path=urlsplit(u).path.lstrip('/')
 if path.startswith("advert/"):
  _,slug,item_id,art=path.split("/")
  business=parse_qs(urlsplit(u).query)["business"][0]
  assert business==d["id"] and art=="preview" and slug==d["slug"]
  assert "authorization" not in r.request.headers
  if fail_ad:return r.fulfill(status=503,body="failed")
  item=next(i for i in a if i["id"]==item_id)
  tag=r.request.headers.get("if-none-match")
  payload=json.dumps(dict(store=d,item=item,photo=str(source.parent/item_id),
    query=dict(slug=slug,item=item_id,business=business,art=art),tag=tag))
  if payload not in ad_results:
   ad_results[payload]=json.loads(subprocess.check_output(["node","tests/facebook/preview-fixture.cjs"],input=payload.encode()))
  result=ad_results[payload]
  ad_requests.append((item_id,result["status"]))
  return r.fulfill(status=result["status"],headers=result["headers"],body=base64.b64decode(result["body"]))
 if u in images:return r.fulfill(path=source.parent/images[u],content_type='image/jpeg')
 if u.startswith(url) and '..' not in path and Path(path).is_file():return r.fulfill(path=path)
 if path=='api/facebook/oauth/start':
  assert r.request.method=='GET'
  return r.fulfill(json={'available':True})
 if path=='api/facebook/pages':
  action=r.request.post_data_json['action'];calls.append(action)
  if action in ('publications','publish','remove','verifyPost'):
   body=r.request.post_data_json
   if body['businessId']!=d['id']:
    assert action=='publications'
    return r.fulfill(json={'eligible':False})
   if action=='publications' and (pilot['phase']=='deleted' or (body.get('reconcile') and pilot.pop('confirmed_missing',False))):
    pilot.update(phase='unpublished',version=str(int(pilot['version'])+1))
    return r.fulfill(json=dict(**pilot,published=False,url=None,removal='confirmed'))
   if action!='publications':
    assert body['version']==pilot['version'] and body['itemId']==a[0]['id'] and body['pageId']=='123456'
    if action=='remove' and pilot.pop('refused',False):
     return r.fulfill(status=409,json=dict(error='meta_rejected'))
    if action=='publish':
     post_number+=1
     import hashlib
     details=['feed','/shop/'+d['slug']+'/'+a[0]['id'],a[0]['name'],'R%.2f'%a[0]['price'],a[0]['description'].strip(),a[0]['image_url']]
     assert body['digest']==hashlib.sha256(json.dumps(details,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()
     assert not {'link','message','caption','url'}.intersection(body)
    pilot.update(phase='unpublished' if action=='remove' else 'published',version=str(int(pilot['version'])+1))
   published=pilot['phase'] in ('published','deleted')
   return r.fulfill(json=dict(**pilot,published=published,url=f'https://www.facebook.com/123456/posts/{post_number}' if published else None))
  if action=='permissions':
   assert r.request.post_data_json=={'businessId':d['id'],'action':'permissions'}
   if check_state=='unverified':return r.fulfill(status=502,json={'error':'unavailable'})
   result=dict(account='valid',page='granted',pageToken='valid',task='granted',read='verified',
               permissions=dict.fromkeys(['pages_show_list','pages_read_engagement','pages_manage_posts'],'granted'),
               ready=check_state=='granted')
   if check_state=='missing':result['permissions']['pages_manage_posts']='missing'
   if check_state=='task':result['task']='missing'
   if check_state=='lost':result.update(page='missing',pageToken='unverified',task='unverified',read='unverified')
   if check_state in ('expired','revoked'):
    result=dict(account='expired' if check_state=='expired' else 'invalid',
                permissions=dict.fromkeys(result['permissions'],'expired' if check_state=='expired' else 'unverified'))
   return r.fulfill(json=result)
  assert action in ['profile','list']
  return r.fulfill(json=({'name':'Test owner'} if action=='profile' else {'pages':[{'id':'123456','name':'StoreNest'}],'selectedPageId':'123456'}))
 return r.abort()
with sync_playwright() as w:
 b=w.chromium.launch(executable_path=os.environ.get('CHROMIUM'))
 p=b.new_page(viewport={'width':1420,'height':1050},service_workers='block')
 p.set_default_timeout(3000)
 p.on("pageerror",lambda e:errors.append(str(e)))
 p.route('**/*',route)
 p.add_init_script('window.supabase={}; window.fixture='+json.dumps([d,a])+';')
 def load():
  p.goto('about:blank');p.goto(url+'business-owner.html#facebook')
  p.evaluate("""()=>{
   window.rows=fixture[1];window.biz=fixture[0];window.mode="ok";window.handlers=[];
   window.testClient={
    auth:{onAuthStateChange(fn){handlers.push(fn);return {data:{subscription:{unsubscribe(){}}}}},getSession:async()=>({data:{session:{user:{id:'owner'},access_token:'test'}}})},
    rpc:async()=>({data:[{is_authorized:true,selected_page_name:'StoreNest',selected_page_id:'123456'}]}),
    from(t){const f={};return {select(){return this},eq(k,v){f[k]=v;return this},order(){return this},
      async single(){return {data:f.owner_id==='owner'?{...biz,id:f.id}:null}},
      async range(x,y){if(mode==='err')throw Error();if(mode==='slow')await new Promise(r=>setTimeout(r,800));return {data:rows.filter(v=>v.business_id===f.business_id&&v.item_type===f.item_type).slice(x,y+1)}}}}
   };
   currentUser={id:'owner'};currentBusiness=biz;ownerBusinesses=[biz,{name:'Other',id:'B'}];
   showView('account');renderBusinessSelector();document.getElementById('businessTitle').textContent=biz.name;
   window.dispatchEvent(new CustomEvent('storenest:business-client-ready',{detail:{client:testClient}}));setDashboardSection('social-media-platforms')
  }""")
  print(p.locator('#fpState').text_content(),p.locator('#fbStatus').text_content())
  p.wait_for_function("Number(fpTotal.textContent)===fixture[1].length && Number(fpPublished.textContent)+Number(fpUnpublished.textContent)===fixture[1].length && fbSelected.textContent.includes('StoreNest')")
 load()
 # Exercise the real panel with isolated API fixtures, never live grants.
 def run_check(state,expected):
  global check_state
  check_state=state
  p.click('#fbCheck')
  p.wait_for_function("!fbCheck.disabled && fbChecks.children.length===8")
  assert expected in p.inner_text('#fbPermissions'),(state,p.inner_text('#fbPermissions'))
  assert p.is_visible('#fbRequest')==(state in ['missing','expired','revoked','lost'])
  assert p.evaluate("fbPermissions.scrollWidth<=fbPermissions.clientWidth && fbPermissions.offsetTop<fbProducts.offsetTop")
 for width,theme,state,expected in [
    (1440,'light','granted','prerequisites met'),(1280,'dark','missing','Missing'),
    (390,'light','expired','Expired'),(390,'dark','unverified','Unverified'),
    (768,'light','lost','Missing'),(320,'dark','revoked','Invalid or revoked'),
    (1366,'light','task','administrator'),(390,'dark','granted','prerequisites met')]:
  p.set_viewport_size({'width':width,'height':1300})
  p.evaluate('theme=>document.documentElement.dataset.theme=theme',theme)
  run_check(state,expected)
  p.locator('#fbPermissions').screenshot(path=output/f'check-{width}-{theme}-{state}.png')
  if width==1440:
   p.evaluate('fbCard.scrollIntoView({block:"start"})')
   p.wait_for_timeout(400)
   p.screenshot(path=output/'context.png')
 p.click('#facebookRefresh')
 p.wait_for_function('!fbCheck.disabled && fbChecks.children.length===0')
 run_check('missing','Missing')
 p.once('dialog',lambda dialog:dialog.dismiss())
 p.click('#fbRequest')
 p.wait_for_function('!fbCheck.disabled && !fbRequest.hidden')
 p.evaluate("currentBusiness={id:'B'};businessSelect.value='B';dispatchEvent(new Event('storenest:business-selection-ready'))")
 p.wait_for_function('fbChecks.children.length===0 && fbRequest.hidden && !fbCheck.disabled')
 load()
 print('PASS permissions')
 def snap(name):
  p.evaluate('window.scrollTo(0,0);document.getElementById("fbProducts").scrollIntoView({block:"start"})')
  p.wait_for_timeout(360)
  p.screenshot(path=output/(name+'.png'))
 p.evaluate("document.documentElement.dataset.theme='light'")
 p.evaluate("document.querySelectorAll('#fpList img').forEach(img=>img.loading='eager')")
 p.wait_for_function("Array.from(fpList.querySelectorAll('img')).every(i=>i.naturalWidth>0)")
 # Exercise the actual owner dashboard with its sidebar and mobile navigation.
 for width,columns in [(1600,4),(1440,4),(1366,3),(1280,3),(1050,3),(1024,2),(768,2),(390,2),(360,2),(320,1)]:
  p.set_viewport_size({'width':width,'height':1100})
  for theme in ('light','dark'):
   p.evaluate('theme=>document.documentElement.dataset.theme=theme',theme)
   placement=p.evaluate("""()=>{
    const [account,page]=fbCard.querySelectorAll('.fb-column');
    const a=account.getBoundingClientRect(), b=page.getBoundingClientRect();
    return [Math.abs(a.top-b.top)<1 && a.right<=b.left+1,b.top>=a.bottom-1,
      fbProducts.getBoundingClientRect().top>=Math.max(a.bottom,b.bottom) && fbCard.scrollWidth<=fbCard.clientWidth];
   }""")
   assert placement==[width>=1024,width<1024,True],(width,theme,placement)
   layout=p.evaluate('''()=>{
    const cards=[...fpList.children];
    return {
      columns:getComputedStyle(fpList).gridTemplateColumns.split(" ").length,
      heights:new Set(cards.map(c=>c.offsetHeight)).size,
      fits:fpList.scrollWidth<=fpList.clientWidth && cards.every(c=>{
        const img=c.querySelector("img").getBoundingClientRect();
        return c.scrollWidth<=c.clientWidth && Math.abs(img.width/img.height-4/3)<0.01 &&
          img.bottom<=c.querySelector("h5").getBoundingClientRect().top;
      })
    }
   }''')
   assert layout==dict(columns=columns,heights=1,fits=True),(width,theme,layout)
   if width in (1600,1280,768,390,320):
    p.set_viewport_size({'width':width,'height':4200})
    p.locator('#fbProducts').screenshot(path=output/f'Grid-{width}-{theme}.png')
    p.set_viewport_size({'width':width,'height':1100})
 print('PASS responsive grid at 10 widths in light and dark modes')
 p.set_viewport_size({'width':1420,'height':1050})
 p.evaluate("document.documentElement.dataset.theme='light'")
 snap('Desktop')
 p.evaluate("document.documentElement.dataset.theme='dark'")
 snap('Desktop-dark')
 p.evaluate("document.documentElement.dataset.theme='light'")
 print('cards',p.locator('#fpList article').count(),p.locator('#fpList img').count())
 for i,item in enumerate(a):
  c=p.locator('#fpList article').nth(i)
  assert c.locator('h5').inner_text()==item['name']
  assert c.locator('img').get_attribute('src')==item['image_url']
  assert c.locator('strong').inner_text()=='R%.2f'%item['price']
  assert c.locator('button').last.is_disabled()==(i!=0)
  c.locator('button').first.click()
  p.wait_for_selector('#fpDialog[open]')
  p.wait_for_selector('#fpPost .fp-ad')
  assert item['name'] in p.get_attribute('#fpPost .fp-ad','alt')
  assert not p.locator('#fpPost p').count()
  link=p.get_attribute('#fpPost a','href')
  assert 'slug='+d['slug']+'&item='+item['id'] in link
  if i==0:
   p.wait_for_timeout(200);p.screenshot(path=output/'Preview.png')
  p.click('#fpClose')
 p.click('#fbProducts [data-filter=published]');assert p.locator('#fpList article').count()==0
 p.click('#fbProducts [data-filter=unpublished]');assert p.locator('#fpList article').count()==len(a)
 p.set_viewport_size({'width':390,'height':844})
 snap('Mobile-light')
 p.evaluate("document.documentElement.dataset.theme='dark'")
 snap('Mobile-dark')
 p.locator('#fpList button').first.click()
 p.wait_for_selector('#fpPost .fp-ad')
 p.screenshot(path=output/'Mobile-preview.png')
 p.click('#fpClose')
 assert p.evaluate('fbProducts.scrollWidth<=fbProducts.clientWidth')
 def open_ad(i):
  p.locator('#fpList article').nth(i).locator('button').first.click()
  p.wait_for_selector('#fpPost .fp-ad')
  assert ad_requests[-1][0]==a[i]['id']
  assert p.evaluate("""()=>{
    const img=fpPost.querySelector('.fp-ad'), rect=img.getBoundingClientRect();
    return img.naturalWidth===1200 && img.naturalHeight===1200 &&
      Math.abs(rect.width-rect.height)<1 && rect.bottom<=innerHeight && rect.top>=0 &&
      fpDialog.scrollWidth<=fpDialog.clientWidth && !fpPost.querySelector('button');
  }"""),(i,p.viewport_size)
 for width,height in [(1440,960),(390,844),(320,640)]:
  p.set_viewport_size(dict(width=width,height=height))
  for theme in ['light','dark']:
   p.evaluate('theme=>document.documentElement.dataset.theme=theme',theme)
   for i,item in enumerate(a):
    open_ad(i)
    p.screenshot(path=output/f'Ad-{i}-{width}-{theme}.png',animations="disabled")
    p.click('#fpClose')
   print("PASS ads",len(a),width,theme,flush=True)
 open_ad(len(a)-1)
 assert ad_requests[-1][1]==304,ad_requests[-1]
 p.click('#fpClose')
 fail_ad=True
 p.locator('#fpList button').first.click()
 p.wait_for_selector('#fpPost .fp-image')
 assert p.locator('#fpPost .fp-image').get_attribute('src')==a[0]['image_url']
 assert 'Advertisement unavailable' in p.inner_text('#fpPost')
 p.click('#fpClose')
 fail_ad=False
 open_ad(0)
 def bitmap():
  return p.evaluate("""()=>{const c=document.createElement('canvas'); c.getContext('2d').drawImage(fpPost.querySelector('.fp-ad'),0,0,300,150);return c.toDataURL()}""")
 original=bitmap()
 p.click('#fpClose')
 for k,v in [('price',a[0]['price']+1),('description','Updated description')]:
  old=a[0][k]
  a[0][k]=v
  open_ad(0)
  assert ad_requests[-1][1]==200 and bitmap()!=original
  p.click('#fpClose')
  a[0][k]=old
 open_ad(0)
 assert bitmap()==original
 print('PASS reuse, failure recovery, price and description invalidation')
 p.evaluate("""()=>{mode='slow';fpRefresh.click();currentBusiness={id:'B'};businessSelect.value='B';dispatchEvent(new Event('storenest:business-selection-ready'))}""")
 p.wait_for_function("fpTotal.textContent==='0'")
 p.wait_for_timeout(900)
 assert p.inner_text('#fpTotal')=='0'
 assert not p.locator('#fpDialog[open], #fpPost img').count()
 assert not p.locator('#fpList article').count()
 p.evaluate("currentBusiness=biz;businessSelect.value=biz.id; mode='err';fpRefresh.click()")
 p.wait_for_function("fpState.textContent.includes('Could not')")
 p.evaluate("mode='ok';window.fixtureCopy=rows.pop();rows[0].name='Edited'; dispatchEvent(new Event('storenest:catalogue-updated'))")
 p.wait_for_function("Number(fpTotal.textContent)===rows.length && fpList.textContent.includes('Edited')")
 p.evaluate("rows.push(fixtureCopy);dispatchEvent(new Event('storenest:catalogue-updated'))")
 p.wait_for_function("Number(fpTotal.textContent)===fixture[1].length && Number(fpPublished.textContent)+Number(fpUnpublished.textContent)===fixture[1].length")
 p.evaluate("handlers.forEach(f=>f('SIGNED_OUT'))")
 assert not p.locator('#fpList article').count()
 load()
 # The route fixture owns the record across browser reloads. No Meta traffic.
 p.set_viewport_size({'width':1440,'height':1080})
 def card():
  return p.locator('#fpList article').filter(has_text=a[0]['name']).first
 def counts(n):
  p.wait_for_function(f"fpPublished.textContent==='{n}' && Number(fpUnpublished.textContent)===fixture[1].length-{n}")
 def capture(name,width=1440,theme='light'):
  p.set_viewport_size({'width':width,'height':1150})
  p.evaluate('theme=>document.documentElement.dataset.theme=theme',theme)
  snap('Manual-'+name)
 capture('before')
 card().get_by_text("Publish to Facebook").click()
 p.wait_for_selector('#fpConfirm[open]')
 assert 'StoreNest shopping link' in p.inner_text('#fpDecision')
 p.screenshot(path=output/'Manual-confirm.png')
 p.click('#fpCancel')
 assert 'publish' not in calls
 card().get_by_text("Publish to Facebook").click()
 p.click('#fpApprove')
 counts(1)
 assert 'verified' in p.inner_text('#fpNotice')
 assert card().locator('a').last.get_attribute('href')=='https://www.facebook.com/123456/posts/88'
 capture('after')
 capture('mobile',390,'dark')
 load()
 counts(1)
 p.click('#fbProducts [data-filter=unpublished]')
 assert p.locator('#fpList article').count()==len(a)-1
 p.click('#fbProducts [data-filter=published]')
 assert p.locator('#fpList article').count()==1
 card().get_by_text('Remove from Facebook').click()
 p.wait_for_selector('#fpConfirm[open]')
 p.screenshot(path=output/'Manual-remove.png')
 p.click('#fpCancel')
 assert 'remove' not in calls
 card().get_by_text('Remove from Facebook').click()
 p.click('#fpApprove')
 counts(0)
 assert p.locator('#fpList article').count()==0
 p.click('#fbProducts [data-filter=unpublished]')
 assert p.locator('#fpList article').count()==len(a)
 assert not card().get_by_text('View Facebook post').count()
 assert not card().get_by_text('Remove from Facebook').count()
 capture('removed')
 load()
 counts(0)
 card().get_by_text('Publish to Facebook').click()
 p.click('#fpApprove')
 counts(1)
 assert card().locator('a').last.get_attribute('href').endswith('/posts/89')
 pilot['refused']=True
 card().get_by_text('Remove from Facebook').click()
 p.click('#fpApprove')
 p.wait_for_selector('text=Facebook rejected the request')
 counts(1)
 assert card().locator('a').last.get_attribute('href').endswith('/posts/89')
 card().get_by_text('Remove from Facebook').click()
 p.click('#fpApprove')
 counts(0)
 p.evaluate("handlers.forEach(f=>f('SIGNED_OUT'))")
 p.evaluate("handlers.forEach(f=>f('SIGNED_IN',{user:{id:'owner'},access_token:'test'}))")
 p.wait_for_function("fbSelected.textContent.includes('StoreNest')")
 counts(0)
 assert card().get_by_text('Publish to Facebook').is_enabled()
 print('PASS removal, filtered counts, new post ID, refusal, second removal, sign-in')
 p.click('#fbProducts [data-filter=all]')
 assert p.locator('#fpList article').count()==len(a)
 assert card().get_by_text('Publish to Facebook').is_enabled()
 capture('removed',1280)
 pilot['phase']='checking'
 p.click('#fpRefresh')
 card().get_by_text('Verify status').click()
 counts(1)
 card().get_by_text('Remove from Facebook').click()
 p.click('#fpApprove')
 counts(0)
 # A saved acknowledgement completes on load, even after closing the dashboard.
 pilot.update(phase='deleted')
 n=len(calls)
 load()
 counts(0)
 p.wait_for_selector('text=Facebook removal verified')
 assert not set(calls[n:]).intersection({'remove','publish','verifyPost'})
 for label in ('Verify status','View Facebook post','Remove from Facebook','Removal pending verification'):
  assert not card().get_by_text(label).count()
 for label in ('Preview','Publish to Facebook'):
  assert card().get_by_text(label).is_enabled()
 assert card().get_by_text('Not published',exact=True).count()==1
 load()
 counts(0)
 print('PASS automatic completion of saved acknowledgement and restored controls')
 pilot.update(phase='published',confirmed_missing=True)
 n=calls.count('remove')
 p.click('#fpRefresh')
 p.wait_for_selector('text=Facebook removal verified')
 counts(0)
 assert calls.count('remove')==n and card().get_by_text('Publish to Facebook').is_enabled()
 pilot['phase']='publishing'
 p.click('#fpRefresh')
 p.wait_for_selector('text=Outcome unconfirmed')
 assert card().get_by_text('Action locked').is_disabled()
 pilot['phase']='unpublished'
 load()
 print('PASS manual lifecycle, persistence, verification, cancellation and ambiguous lock')
 print('PASS owner',calls)
 p.add_init_script("""Object.defineProperty(window,'StoreNestCustomerAuth',{configurable:true,set(v){},get(){return {getClient:async()=>({from(){return {select(){return this},eq(){return this},maybeSingle:async()=>({data:{...fixture[0],items:fixture[1],sections:[],storefront_config:{}}})}},channel(){return {on(){return this},subscribe(){}}}})}}})""")
 p.on('console',lambda m:print(m.text[:150]) if 'Storefront load error' in m.text else None)
 p.goto(link)
 p.wait_for_selector('#galleryDialog')
 print('gallery',p.inner_text('#galleryTitle'),p.locator('#galleryDialog').is_visible())
 assert p.inner_text('#galleryTitle')==a[-1]['name'] and p.locator('#galleryDialog').is_visible()
 assert not errors,errors
 print('PASS direct product link')
