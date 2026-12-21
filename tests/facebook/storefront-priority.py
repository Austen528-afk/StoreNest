"""Run from the repository root. All catalogue, authentication and Graph data are local."""
import json
import os
import shutil
import subprocess
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright, expect

# Run with TEST_R2_MEDIA=1 to exercise production routing with intercepted traffic.
test_media = os.getenv("TEST_R2_MEDIA") == "1"
origin = "https://www.storenest.co.za" if test_media else "https://fixture.invalid"


def product(n, category=None, **values):
    return dict(id=f"30000000-0000-4000-8000-{n:012}", name=f"Product {n}",
                category_id=category, category=category, **values)


rows = [product(i, "Drinks" if i < 5 else "Kotas") for i in range(1, 8)]
shops = {"dinos": rows, "second-shop": [product(10), product(11)]}
hidden = product(8, rows[-1]["category_id"], is_available=False)
service = product(9, rows[-1]["category_id"], item_type="service")

# Use the actual share handler for both formats, with separate ownership and media.
cards = json.loads(subprocess.check_output(["node", "-e", """
const {fixture,business,image}=require('./tests/facebook/share-fixture.cjs');
(async()=>{
 const f=fixture({mock:require('node:test').mock}), cards={};
 for(const [slug,rows] of Object.entries(JSON.parse(process.argv[1]))){
   const id=slug==='dinos'?business:business.replace(/^1/,'4');
   Object.assign(f.store,{slug,id});
   for(const row of rows){
     Object.assign(f.product,{id:row.id,name:row.name,item_type:row.item_type||"product",business_id:id,media_urls:[image.replace(business,id)]});
     for(const format of ['standard',undefined]){
       const r=await f.request('GET',{slug,item:row.id,format});
       require('node:assert/strict').equal(r.statusCode,200);
       cards['/shop/'+slug+'/'+row.id+(format?'?format=standard':'')]=r.html;
     }
   }
 }
 console.log(JSON.stringify(cards));
})();
""", json.dumps({**shops,"dinos":rows+[service]})], env={**os.environ, "STORENEST_PUBLIC_ORIGIN": origin}))


def catalogue(slug, products):
    sections = {p["category_id"]: p["category"] for p in products if p["category_id"]}
    items = products + ([hidden, service] if slug == "dinos" else [])
    return dict(id=slug, slug=slug, name=slug, is_published=True, category="food",
                sections=[dict(id=k, name=v, display_order=i) for i, (k, v) in enumerate(sections.items())],
                items=[dict(dict(price=25, item_type="product", is_available=True,
                                 display_order=i), **p) for i, p in enumerate(items)])


stores = {slug: catalogue(slug, products) for slug, products in shops.items()}


media_requests=[]
for store in (stores.values() if test_media else []):
    key="20000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000001/"
    prefix="https://cypbjzbagezdelmemuhb.supabase.co/storage/v1/object/public/"
    store['logo_url']=prefix+'storenest-brand-media/'+key+'logo.png'
    for row in store['items']:
        row['image_url']=prefix+'storenest-product-media/'+key+row['id']+'.jpg'
        row['media_urls']=[row['image_url']]

def route(request):
    url = urlsplit(request.request.url)
    if test_media and url.path.startswith(('/storage/', '/api/r2-media-url')):
        media_requests.append(url.path)
        return request.fulfill(content_type='image/svg+xml',body='<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"/>')
    if url.hostname != urlsplit(origin).hostname:
        return request.abort()
    if url.path.startswith("/shop/"):
        return request.fulfill(content_type="text/html", body=cards[request.request.url[len(origin):]])
    if url.path == "/customer-auth.js":
        return request.fulfill(content_type="application/javascript", body="""
          window.supabase={};
          window.StoreNestCustomerAuth={
            getProfile:async()=>({profile_name:'Test Customer'}),
            getClient:async()=>({
              auth:{getUser:async()=>({data:{user:{id:'tester'}}})},
              from(){return {select(){return this},eq(k,v){if(k==='slug')this.slug=v;return this},
                maybeSingle(){return {data:catalogue[this.slug]}}}}
            })
          };
          const catalogue=""" + json.dumps(stores))
    if url.path in ["/chat-launcher.js", "/storefront-analytics.js"]:
        return request.fulfill(content_type="application/javascript", body="")
    path = Path(url.path.lstrip("/"))
    if path.suffix in (".html", ".js", ".css") and path.is_file() and ".." not in path.parts:
        return request.fulfill(path=path)
    return request.abort()


def check(page, slug="dinos", target=None, selected=None):
    page.wait_for_url("**/storefront.html?**")
    page.wait_for_selector("#catalog [data-add-item]:visible")
    store = stores[slug]
    assert page.evaluate("activePublicBusiness.slug") == slug
    assert page.locator("#galleryDialog").is_hidden()
    items = [p for p in store["items"] if p["is_available"]]
    assert page.evaluate("availableItems.map(p=>p.id)") == [p["id"] for p in items]
    sections = [s["id"] for s in store["sections"]]
    assert page.locator("[data-category-tab]").evaluate_all("tabs=>tabs.map(t=>t.dataset.categoryTab)") == sections
    for category in sections or [None]:
        group = [p["id"] for p in items if p["category_id"] == category]
        if target in group:
            group.insert(0, group.pop(group.index(target)))
            selected = selected or category
        scope = f'[data-category-panel="{category}"]' if category else "#catalog"
        assert page.locator(scope+" [data-add-item]").evaluate_all("rows=>rows.map(r=>r.dataset.addItem)") == group
    if sections:
        expect(page.locator('[aria-selected=true][data-category-tab]')).to_have_attribute("data-category-tab", selected or sections[0])
    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium"))
    for width in [390, 1440]:
        a, b = [browser.new_page(service_workers="block", viewport={"width": width, "height": 850},
                                 is_mobile=width == 390, has_touch=width == 390) for _ in range(2)]
        for page in (a, b):
            page.set_default_timeout(4000)
            page.route("**/*", route)
        for path in cards:
            _, _, slug, target = urlsplit(path).path.split("/")
            a.goto(origin+path, wait_until="commit")
            check(a, slug, target)
        base = origin+"/storefront.html?slug=dinos"
        a.goto(base+"&adItem="+service["id"])
        check(a, target=service["id"])
        for value in ["", "bad", product(99)["id"], hidden["id"], shops["second-shop"][1]["id"],
                      rows[-1]["id"]+"&adItem="+rows[-2]["id"]]:
            a.goto(base+("&adItem="+value if value else ""))
            check(a)
        first, second = rows[-1]["id"], rows[-2]["id"]
        a.goto(origin+"/shop/dinos/"+first, wait_until="commit")
        b.goto(origin+"/shop/dinos/"+second+"?format=standard", wait_until="commit")
        check(a, target=first)
        check(b, target=second)
        a.reload()
        check(a, target=first)
        a.locator("[data-category-tab]").first.click()
        a.reload()
        check(a, target=first, selected=rows[0]["category_id"])
        a.goto(base)
        check(a)
        check(b, target=second)
        b.locator('[data-add-item="'+second+'"]').click()
        b.evaluate("openCart()")
        expect(b.locator("#cartItems")).to_contain_text(rows[-2]["name"])
        b.locator("#checkoutStart").click()
        expect(b.locator("#checkoutSummary")).to_contain_text(rows[-2]["name"])
        expect(b.locator("#checkoutTotal")).to_have_text("R25.00")
        form = b.locator("#checkoutForm")
        expect(form.locator('[value="pay_on_collection"]')).to_be_checked()
        form.locator('[value="online"]').check()
        for method in ["eft", "payshap", "ozow"]:
            expect(form.locator(".payment-"+method+"-button")).to_be_visible()
        form.locator('[value="pay_on_collection"]').check()
        a.goto(base+"&item="+first)
        expect(a.locator("#galleryDialog")).to_be_visible()
        a.close()
        b.close()
        print(width, "PASS", len(cards), "ad arrivals, isolation, refresh, defaults, basket and payment selection")

if test_media:
    print("Media requests", len(media_requests), "direct Storage reads",
          sum(path.startswith("/storage/") for path in media_requests))
    assert media_requests and all(path == "/api/r2-media-url" for path in media_requests)
