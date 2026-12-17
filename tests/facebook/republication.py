"""Exercise the original management panel with isolated catalogue and Graph responses."""
import shutil, subprocess
from playwright.sync_api import sync_playwright,expect
from pathlib import Path
owner=Path("business-owner.html").read_text()
start=owner.index('<article id="fbProducts"')
panel=owner[start:owner.index('</article>',start)+10]
html="""<section id="socialMediaPlatformsDashboard"><select id="businessSelect"><option value="b">DINOS</option></select><div id="fbSelected"><strong>StoreNest</strong> · 1420850784453881</div>"""+panel+"""</section><script>
const currentUser={id:'o'},currentBusiness={id:'b'};
const catalogMediaEntries=x=>[{url:'https://fixture.invalid/photo.jpg'}], isProductVideo=()=>false,isPrivateR2Uri=()=>false,ownerItemPriceLabel=x=>'R25.00';
window.StoreNestBusinessClient={auth:{getSession:async()=>({data:{session:{access_token:'fixture'}}}),onAuthStateChange:()=>({data:{subscription:{}}})},from(){return {select(){return this},in(){return this},eq(){return this},order(){return this},single(){return {data:{id:'b',slug:'dinos',is_published:true}}},range(){return {data:Array.from({length:7},(_,i)=>({id:i?'other'+i:'8921b7dc-fa38-4a76-a2a9-ce12e2531bb9',name:i?'Other':'King Kota',description:'Chips',item_type:i===1?'service':'product',business_id:'b',is_available:true}))}}}}};
</script><script>"""+Path('facebook-products.js').read_text()+"</script>"
html='<!doctype html><meta charset="utf-8"><style>'+Path('facebook-products.css').read_text()+'</style>'+html
photo=subprocess.check_output(['node','-e',"""
require('sharp')({create:{width:480,height:640,channels:3,background:'#edb431'}})
  .jpeg().toBuffer().then(bytes=>process.stdout.write(bytes));
"""])
art=subprocess.check_output(['node','-e',"""
const sharp=require('sharp');
const {render}=require('./server/facebook/advertisement.cjs');
sharp({create:{width:480,height:640,channels:3,background:'#edb431'}}).jpeg().toBuffer()
  .then(bytes=>render({name:'King Kota',description:'Chips',price:25},bytes))
  .then(bytes=>process.stdout.write(bytes));
"""])
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=shutil.which('google-chrome') or shutil.which('chromium'))
 for width in [375,1363]:
  p=b.new_page(viewport={'width':width,'height':800})
  p.set_default_timeout(3500)
  p.on('pageerror',lambda e:print('error',e))
  history=[]
  reject=[]
  state=dict(format='standard',published=False)
  king='8921b7dc-fa38-4a76-a2a9-ce12e2531bb9'
  others={'other'+str(i):dict(format='premium',published=False) for i in range(1,7)}
  def entry(item):
   current=state if item==king else others[item]
   return dict(itemId=item,pageId='1420850784453881',version=str(len(history)) if item==king else str(current['published']),
       phase='published' if current['published'] else 'unpublished',**current)
  def route(r):
   if r.request.url=='https://fixture.invalid/':return r.fulfill(content_type='text/html',body=html)
   if r.request.url=='https://fixture.invalid/photo.jpg':return r.fulfill(content_type='image/jpeg',body=photo)
   if r.request.url.startswith('https://fixture.invalid/advert/dinos/8921b7dc-fa38-4a76-a2a9-ce12e2531bb9/preview?business=b'):
    return r.fulfill(content_type='image/jpeg',body=art)
   if r.request.url!='https://fixture.invalid/api/facebook/pages':return r.abort()
   x=r.request.post_data_json
   action=x['action']
   if x.get('catalogue'):
    return r.fulfill(json=dict(records=[entry(i) for i in [king,*others]]))
   if x['itemId']!=king:
    item=x['itemId']
    if action!='publications':
     assert x['version']==entry(item)['version'] and x['format']=='premium'
     assert action==('remove' if others[item]['published'] else 'publish')
     others[item]['published']=action=='publish'
    return r.fulfill(json=entry(item))
   if action=='checkRemoval':
    assert x['format']==state['format'] and x['version']==str(len(history))
    return r.fulfill(json=dict(itemId=x['itemId'],pageId=x['pageId'],version=x['version'],
        phase='published',removal='checked',**state))
   if action=='remove' and reject:
    reject.pop()
    return r.fulfill(status=409,json=dict(error='post_unverified'))
   if action!='publications':
    assert x['version']==str(len(history))
    if action=='setFormat':
     assert not state['published']
     state['format']=x['format']
    else:
     assert action==('remove' if state['published'] else 'publish')
     assert x['format']==state['format']
     state['published']=action=='publish'
    history.append(x)
   r.fulfill(json=dict(itemId='8921b7dc-fa38-4a76-a2a9-ce12e2531bb9',pageId='1420850784453881',
      version=str(len(history)),phase='published' if state['published'] else 'unpublished',**state))
  p.route('**/*',route)
  p.goto('https://fixture.invalid/')
  card=p.locator('#fpList article').filter(has_text='King Kota')
  selector=card.locator('select')
  def check(k):
   for id,value in [('Total',7),('Published',k),('Unpublished',7-k)]:
    expect(p.locator('#fp'+id)).to_have_text(str(value))
  check(0)
  destination='https://fixture.invalid/storefront.html?slug=dinos&adItem=8921b7dc-fa38-4a76-a2a9-ce12e2531bb9'
  expect(selector).to_have_value('standard')
  assert selector.evaluate('(s)=>s.getBoundingClientRect().right <= s.closest("article").getBoundingClientRect().right')
  card.get_by_text('Preview',exact=True).click()
  expect(p.locator('#fpPost a img')).to_have_attribute('src','https://fixture.invalid/photo.jpg')
  p.wait_for_function("document.querySelector('#fpPost a img')?.naturalWidth === 480")
  expect(p.locator('#fpPost p')).to_contain_text('King Kota · R25.00')
  expect(p.locator('#fpPost a')).to_have_attribute('href',destination)
  p.locator('#fpClose').click()
  for style in ['standard','premium']:
   if style=='premium':
    selector.select_option(style)
    expect(p.locator('#fpNotice')).to_contain_text('Premium selected')
    p.reload()
   expect(selector).to_have_value(style)
   if style=='premium':
    card.get_by_text('Preview',exact=True).click()
    expect(p.locator('#fpPost .fp-ad')).to_be_visible()
    expect(p.locator('#fpPost a')).to_have_attribute('href',destination)
    p.locator('#fpClose').click()
   for action,k in [('publish',1),('remove',0),('publish',1),('remove',0)]:
    card.locator('[data-kind="'+action+'"]').click()
    if k: expect(p.locator('#fpDecision')).to_contain_text(style.title())
    p.locator('#fpApprove').click()
    check(k)
    p.reload()
    check(k)
    expect(selector).to_have_value(style)
    if k: expect(selector).to_be_disabled()
    else: expect(selector).to_be_enabled()
   assert history[-4]['digest']==history[-2]['digest']
  assert len(history)==9 and history[0]['digest']!=history[-2]['digest']
  expect(card.locator('a').first).to_have_attribute('href',destination.replace('&adItem=', '&item='))
  # A legacy status cannot authorize a removal or imply a Premium post.
  state.update(format='standard',published=True)
  p.reload()
  p.locator('[data-filter="published"]').click()
  card.get_by_text('Check removal',exact=True).click()
  expect(card).to_contain_text('Nothing was removed')
  check(1)
  reject.append(True)
  card.locator('[data-kind="remove"]').click()
  p.locator('#fpApprove').click()
  expect(card).to_contain_text('Could not verify the saved Facebook post')
  expect(p.locator('#fpNotice')).to_be_in_viewport()
  check(1)
  assert not reject and len(history)==9
  p.locator('[data-filter="all"]').click()
  expect(p.locator('#fpList select')).to_have_count(7)
  other=p.locator('#fpList article').nth(1)
  for operation,count in [('publish',2),('remove',1)]:
   other.locator('[data-kind="'+operation+'"]').click()
   p.locator('#fpApprove').click()
   check(count)
   expect(card.locator('.fp-feedback')).to_have_count(0)
   p.reload()
   check(count)
   expect(selector).to_have_value('standard')
   expect(other.locator('select')).to_have_value('premium')
   expect(card.locator('[data-kind="remove"]')).to_be_enabled()
  state.update(format=None,published=True)
  p.reload()
  check(1)
  expect(card.locator('[data-kind="remove"]')).to_be_disabled()
  expect(card).to_contain_text('out of sync')
  assert len(history)==9
  print(width,'PASS both formats, confirmation, selection persistence, shopping link and refreshed counters')
  p.close()
