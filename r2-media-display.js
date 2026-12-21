(function () {
  'use strict';

  const branchPreview = location.hostname.endsWith('.vercel.app')
    && location.hostname.includes('git-feat-r2-storage-int-');
  const productionSite = ['storenest-eight.vercel.app', 'www.storenest.co.za', 'storenest.co.za']
    .includes(location.hostname);
  if (!branchPreview && !productionSite) return;

  const params = new URLSearchParams(location.search);
  const modeKey = branchPreview
    ? 'storenest.r2delivery.preview'
    : 'storenest.r2delivery.production';
  const requested = params.get('r2delivery');
  if (requested === '0') {
    try { sessionStorage.setItem(modeKey, '0'); } catch {}
    return;
  }
  if (requested === '1') {
    try { sessionStorage.setItem(modeKey, '1'); } catch {}
  }
  let sessionMode = null;
  try { sessionMode = sessionStorage.getItem(modeKey); } catch {}
  const previewOptIn = branchPreview && (requested === '1' || sessionMode === '1');
  const productionOptOut = productionSite && sessionMode === '0';

  const automatic = productionSite && requested !== '1' && sessionMode !== '1';
  function installAdapter() {
  const sourceOrigin = 'https://cypbjzbagezdelmemuhb.supabase.co';
  const sourcePrefix = '/storage/v1/object/public/';
  const buckets = new Set(['storenest-product-media', 'storenest-brand-media']);
  const extensions = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'mp4', 'webm']);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const resourceAttributes = ['src', 'srcset', 'poster', 'href', 'data-src', 'data-srcset', 'data-lazy-src', 'data-original', 'data-poster'];
  const failedImages = new WeakMap();

  function routeFor(value) {
    if (typeof value !== 'string' || !value || value.length > 8192) return null;
    let source;
    try { source = new URL(value, location.href); } catch { return null; }
    if (source.origin !== sourceOrigin || !source.pathname.startsWith(sourcePrefix)) return null;

    let segments;
    try {
      segments = source.pathname.slice(sourcePrefix.length).split('/').map(part => decodeURIComponent(part));
    } catch { return null; }
    const bucket = segments.shift();
    const key = segments.join('/');
    if (key.length > 1500 || !buckets.has(bucket) || segments.length < 3 || segments.length > 12
      || !uuid.test(segments[0] || '') || !uuid.test(segments[1] || '')
      || segments.some(part => !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part) || part.length > 255)) return null;
    const filename = segments[segments.length - 1];
    if (filename === '.' || filename === '..') return null;
    const extension = filename.split('.').pop().toLowerCase();
    if (!extensions.has(extension)) return null;

    const target = new URL('/api/r2-media-url', location.origin);
    target.searchParams.set('bucket', bucket);
    target.searchParams.set('key', key);
    if (automatic) target.searchParams.set('auto', '1');
    return target.toString();
  }

  function routeSrcset(value) {
    return String(value).split(',').map(candidate => {
      const trimmed = candidate.trim();
      if (!trimmed) return trimmed;
      const match = /^(\S+)([\s\S]*)$/.exec(trimmed);
      if (!match) return trimmed;
      const target = routeFor(match[1]);
      return target ? target + match[2] : trimmed;
    }).join(', ');
  }

  function routeCss(value) {
    return String(value).replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (whole, quote, url) => {
      const target = routeFor(url.trim());
      return target ? 'url(' + quote + target + quote + ')' : whole;
    });
  }

  function routeAttribute(element, name, value) {
    const attribute = String(name).toLowerCase();
    if (attribute === 'srcset' || attribute === 'data-srcset') return routeSrcset(value);
    if (attribute === 'style') return routeCss(value);
    if (attribute === 'href' && !/^(A|AREA)$/i.test(element.tagName || '')) return value;
    if (attribute === 'src' && failedImages.get(element) === value) return value;
    return routeFor(String(value)) || value;
  }

  // The HTML parser can start a request before a MutationObserver runs.
  // Change only known public URL tokens in quoted media attributes. Leave
  // catalogue data, form fields, private URLs and unrelated markup alone.
  function routeMarkup(html) {
    if (typeof html !== 'string' || !html.includes(sourceOrigin + sourcePrefix)) return html;
    return html.replace(/(\s(?:src|poster|srcset|data-src|data-srcset|data-poster|style)\s*=\s*)(["'])([^<>]*?)\2/gi,
      (match, prefix, quote, value) => {
        const updated = value.replace(/(^|[\s,(]|&quot;|&#39;|["'])(https:\/\/[^\s,)"'<>]+)/gi,
          (token, boundary, candidate) => {
            const url = candidate.replace(/(?:&quot;|&#39;)$/, '');
            const routed = routeFor(url);
            return routed ? boundary + routed.replaceAll('&', '&amp;') + candidate.slice(url.length) : token;
          });
        return prefix + quote + updated + quote;
      });
  }
  const html = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  if (html?.configurable && html.set) {
    Object.defineProperty(Element.prototype, 'innerHTML', {
      ...html, set(value) { html.set.call(this, routeMarkup(value)); }
    });
  }
  const insert = Element.prototype.insertAdjacentHTML;
  Element.prototype.insertAdjacentHTML = function(position, value) {
    return insert.call(this, position, routeMarkup(value));
  };

  const nativeSetAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    const updated = routeAttribute(this, name, String(value));
    return nativeSetAttribute.call(this, name, updated);
  };

  function patchProperty(constructorName, property) {
    const constructor = window[constructorName];
    const descriptor = constructor && Object.getOwnPropertyDescriptor(constructor.prototype, property);
    if (!descriptor || !descriptor.configurable || typeof descriptor.set !== 'function') return;
    Object.defineProperty(constructor.prototype, property, {
      configurable: descriptor.configurable,
      enumerable: descriptor.enumerable,
      get: descriptor.get,
      set(value) {
        const updated = routeAttribute(this, property, String(value));
        descriptor.set.call(this, updated);
      }
    });
  }

  patchProperty('HTMLImageElement', 'src');
  patchProperty('HTMLImageElement', 'srcset');
  patchProperty('HTMLSourceElement', 'src');
  patchProperty('HTMLSourceElement', 'srcset');
  patchProperty('HTMLVideoElement', 'src');
  patchProperty('HTMLVideoElement', 'poster');
  patchProperty('HTMLAudioElement', 'src');
  patchProperty('HTMLAnchorElement', 'href');

  document.addEventListener('error', event => {
    const image = event.target;
    if (!image || image.tagName !== 'IMG') return;
    let url;
    try { url = new URL(image.currentSrc || image.src, location.href); } catch { return; }
    if (url.origin !== location.origin || url.pathname !== '/api/r2-media-url') return;
    const original = sourceOrigin + sourcePrefix + url.searchParams.get('bucket') + '/' + url.searchParams.get('key');
    if (routeFor(original) !== url.href || failedImages.get(image) === original) return;
    event.stopImmediatePropagation();
    failedImages.set(image, original);
    image.removeAttribute('srcset');
    nativeSetAttribute.call(image, 'src', original);
  }, true);

  function rewriteElement(element) {
    if (!element || element.nodeType !== 1) return;
    for (const name of resourceAttributes) {
      if (element.hasAttribute(name)) {
        const current = element.getAttribute(name);
        const updated = routeAttribute(element, name, current);
        if (updated !== current) nativeSetAttribute.call(element, name, updated);
      }
    }
    if (element.hasAttribute('style')) {
      const current = element.getAttribute('style');
      const updated = routeCss(current);
      if (updated !== current) nativeSetAttribute.call(element, 'style', updated);
    }
  }

  function scan(node) {
    if (!node || node.nodeType !== 1) return;
    rewriteElement(node);
    if (node.querySelectorAll) {
      for (const element of node.querySelectorAll('*')) rewriteElement(element);
    }
  }

  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') rewriteElement(record.target);
      else for (const node of record.addedNodes) scan(node);
    }
  });
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['src', 'srcset', 'poster', 'href', 'style', 'data-src', 'data-srcset', 'data-lazy-src', 'data-original', 'data-poster']
  });
  scan(document.documentElement);
  }

  if (branchPreview && !previewOptIn) return;
  if (productionSite && productionOptOut) return;
  // Install before the first render. The media endpoint checks the production
  // switches, so a slow status response can never race the first image load.
  if (productionSite) return installAdapter();
  fetch('/api/r2-media-status', {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error'
  }).then(response => {
    if (!response.ok) throw new Error('R2 delivery status unavailable.');
    return response.json();
  }).then(status => {
    if (status?.deliveryEnabled === true) installAdapter();
  }).catch(() => {});
})();
