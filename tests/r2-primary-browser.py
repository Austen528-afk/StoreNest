"""Isolated browser delivery tests. All requests intercepted before navigation."""
from pathlib import Path
from urllib.parse import urlsplit
import shutil
from playwright.sync_api import sync_playwright

base = 'https://www.storenest.co.za'
prefix = 'https://cypbjzbagezdelmemuhb.supabase.co/storage/v1/object/public/'
key = '20000000-0000-4000-8000-000000000001/10000000-0000-4000-8000-000000000001/'
photo = prefix + 'storenest-product-media/' + key + 'photo.jpg'
logo = prefix + 'storenest-brand-media/' + key + 'logo.png'
adapter = Path('r2-media-display.js').read_text()
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=shutil.which("chromium"), headless=True)
    page = browser.new_page(service_workers='block')
    requests, errors = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))

    def intercept(route):
        url = route.request.url
        if route.request.resource_type == 'document':
            return route.fulfill(content_type='text/html', body='<script src="/r2-media-display.js"></script><body>')
        if urlsplit(url).path == "/r2-media-display.js":
            return route.fulfill(content_type='text/javascript', body=adapter)
        requests.append(url)
        if 'broken.jpg' in url and url.startswith(base):
            return route.fulfill(status=503)
        route.fulfill(content_type='image/svg+xml', body='<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>')

    page.route('**/*', intercept)
    for name in ['index', 'basket', 'customer-account', 'storefront', 'business-owner', 'publisher']:
        assert '<script src="/r2-media-display.js">' in Path(name+'.html').read_text()
        page.goto(base + '/' + name + '.html')
        requests.clear()
        page.evaluate("""([photo,logo])=>{
          document.body.innerHTML='<img src="'+photo+'"><img src="'+logo+'">';
          document.body.insertAdjacentHTML('beforeend','<img src="'+photo+'?v=1" srcset="'+photo.replace('photo','variant')+' 1x, '+photo+' 2x">');
          const card=new Image();card.src=photo.replace('photo','card');document.body.append(card);
          const el=document.createElement('div');
          el.setAttribute('style','background-image:url('+logo.replace('logo','back')+')');
          document.body.append(el);
          const video=document.createElement('video');video.preload='none';
          video.src=photo.replace('photo.jpg','movie.mp4');video.poster=logo;
          document.body.append(video);
        }""", [photo, logo])
        page.wait_for_function("Array.from(document.images).every(i=>i.naturalWidth>0)")
        assert len(requests)>=4 and all(u.startswith(base+'/api/r2-media-url?') for u in requests), requests
        assert page.evaluate("document.querySelector('video').src.includes('/api/r2-media-url?') && document.querySelector('video').poster.includes('/api/r2-media-url?')")
        assert any('variant.jpg' in u for u in requests)
        print(name, 'R2 first')
    requests.clear()
    page.evaluate("url=>{const i=new Image();i.src=url;document.body.append(i)}", photo.replace('photo','broken'))
    page.wait_for_function("document.images[4].naturalWidth>0")
    assert len(requests)==2 and requests[1]==photo.replace('photo','broken'), requests
    for url in [photo.replace('storenest-product-media','other'), photo.replace('jpg','html'), 'https://outside.invalid/private.jpg']:
        assert page.evaluate("url=>{const i=new Image();i.src=url;return i.src}",url)==url
    page.goto(base+'/storefront.html?r2delivery=0')
    assert page.evaluate("url=>{const i=new Image();i.src=url;return i.src}",photo)==photo
    assert not errors, errors
    browser.close()
    print('Single fallback, exclusions and opt-out passed')
