"""Exercise the original management panel with isolated catalogue and Graph responses."""
import shutil
from playwright.sync_api import sync_playwright,expect
from pathlib import Path
owner=Path("business-owner.html").read_text()
start=owner.index('<article id="fbProducts"')
panel=owner[start:owner.index('</article>',start)+10]
html="""<section id="socialMediaPlatformsDashboard"><select id="businessSelect"><option value="b">DINOS</option></select><div id="fbSelected"><strong>StoreNest</strong> · 1420850784453881</div>"""+panel+"""</section><script>
const currentUser={id:'o'},currentBusiness={id:'b'};
const catalogMediaEntries=x=>[{url:'https://fixture.invalid/photo.jpg'}], isProductVideo=()=>false,isPrivateR2Uri=()=>false,ownerItemPriceLabel=x=>'R25.00';
window.StoreNestBusinessClient={auth:{getSession:async()=>({data:{session:{access_token:'fixture'}}}),onAuthStateChange:()=>({data:{subscription:{}}})},from(){return {select(){return this},eq(){return this},order(){return this},single(){return {data:{id:'b',slug:'dinos',is_published:true}}},range(){return {data:Array.from({length:7},(_,i)=>({id:i?'other'+i:'8921b7dc-fa38-4a76-a2a9-ce12e2531bb9',name:i?'Other':'King Kota',description:'Chips',item_type:'product',business_id:'b',is_available:true}))}}}}};
</script><script>"""+Path('facebook-products.js').read_text()+"</script>"
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=shutil.which('google-chrome') or shutil.which('chromium'))
 for width in [375,1363]:
  p=b.new_page(viewport={'width':width,'height':800})
  p.set_default_timeout(3500)
  p.on('pageerror',lambda e:print('error',e))
  hist=[]
  def route(r):
   if r.request.url=='https://fixture.invalid/':return r.fulfill(content_type='text/html',body=html)
   if r.request.url!='https://fixture.invalid/api/facebook/pages':return r.abort()
   x=r.request.post_data_json
   if x['action']!='publications':
    assert x['action']==('remove' if len(hist)%2 else 'publish') and x['version']==str(len(hist))
    hist.append(x)
   active=len(hist)%2==1
   r.fulfill(json=dict(itemId='8921b7dc-fa38-4a76-a2a9-ce12e2531bb9',pageId='1420850784453881',version=str(len(hist)),published=active,phase='published' if active else 'unpublished'))
  p.route('**/*',route)
  p.goto('https://fixture.invalid/')
  def check(k):
   for id,value in [('Total',7),('Published',k),('Unpublished',7-k)]:expect(p.locator('#fp'+id)).to_have_text(str(value))
  check(0)
  for action,k in [('publish',1),('remove',0),('publish',1)]:
   p.locator('#fpList article').filter(has_text='King Kota').locator('[data-kind="'+action+'"]').click()
   p.locator('#fpApprove').click()
   check(k)
   p.reload()
   check(k)
  assert len(hist)==3 and hist[0]['digest']==hist[2]['digest']
  assert p.locator('#fpList article').first.locator('a').first.get_attribute('href').endswith('/storefront.html?slug=dinos&item=8921b7dc-fa38-4a76-a2a9-ce12e2531bb9')
  print(width,'PASS identical approval digest, one publish/remove/republish sequence, destination and refreshed counters')
  p.close()
