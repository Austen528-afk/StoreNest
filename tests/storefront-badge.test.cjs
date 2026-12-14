"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");
const {pathToFileURL} = require("node:url");
const chrome = process.env.CHROME_BIN || "/usr/bin/google-chrome";

// Isolated layout fixture. No network, provider scripts, orders or checkout requests.
function verify(document, innerWidth) {
  const byId = id => document.getElementById(id);
  const dialog = byId("galleryDialog");
  const panel = dialog.querySelector(".gallery-panel");
  for (const id of ["galleryDialog","galleryTotalBar","galleryProductMessage","galleryCustomization"])
    byId(id).hidden = false;
  byId("galleryTitle").textContent = "King Kota";
  byId("galleryTotal").textContent = "R25.00";
  byId("galleryServiceActionRow").hidden = true;
  byId("galleryChoiceGroups").style.height = "1050px";
  const rect = id => byId(id).getBoundingClientRect();
  const before = rect("galleryProductAdd").bottom;
  const badge = document.createElement("iframe");
  badge.id = "nl-badge-frame";
  badge.style.cssText = "position:fixed;bottom:0;right:0;width:192px;height:64px;border:0;z-index:2147483647";
  document.body.append(badge);
  function accessible(...ids) {
    for (const id of ids) {
      const r = rect(id);
      if (!r.width || !r.height || r.left < 0 || r.right > innerWidth+0.1 || r.top < 0 ||
          r.bottom > badge.getBoundingClientRect().top ||
          !byId(id).contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)))
        throw Error(id+" "+JSON.stringify(r));
    }
  }
  const actions = ["galleryProductMessage","galleryProductAdd"];
  accessible("galleryClose", ...actions);
  dialog.scrollTop = panel.scrollTop = 5000;
  accessible("galleryNotes", ...actions);
  badge.remove();
  if (Math.abs(rect("galleryProductAdd").bottom-before)>1) throw Error("Space persisted after dismissal");
  document.body.append(badge);
  dialog.hidden = true;
  byId("cartBackdrop").hidden = false;
  accessible("closeCart","checkoutStart","clearCart");
  return "OK";
}

test("Storefront controls clear the Free badge at phone, landscape, tablet and desktop widths", {
  skip: !fs.existsSync(chrome) && !process.env.GITHUB_ACTIONS ? "Set CHROME_BIN to run browser checks" : false
}, t => {
  const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(),"sn-badge-"));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const html = fs.readFileSync("storefront.html","utf8")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,"")
    .replace(/<link[^>]*>/gi,"")
    .replace("</head>", "<style>"+["theme.css","service-bookings.css","payment-selection.css"]
      .map(f=>fs.readFileSync(f,"utf8")).join("\n")+"</style></head>");
  const sizes = [[375,667],[320,568],[360,740],[390,844],[430,932],[667,375],[820,1024],[1024,768],[1363,936],[1440,900]];
  // Same-origin frames ensure the exact requested CSS viewport even on headless Chrome.
  const fixture=('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; frame-src about:">'+html);
  const index = path.join(tmp,"index.html");
  fs.writeFileSync(index, '<body><script>const sizes='+JSON.stringify(sizes)+';'+
    'const verify='+verify.toString()+';'+
    'for (const [w,h] of sizes) {const f=document.createElement("iframe");f.width=w;f.height=h;'+
    'f.srcdoc= '+JSON.stringify(fixture).replaceAll("<","\\u003c")+';document.body.append(f);}'+
    'window.onload=()=>{const results=Array.from(document.querySelectorAll("iframe"),f=>{'+
    'try{return verify(f.contentDocument,Number(f.width))}catch(e){return f.width+" "+e.message}});'+
    'document.body.textContent=JSON.stringify(results)};</script>');
  const out=execFileSync(chrome,["--headless","--no-sandbox","--disable-gpu",
    "--user-data-dir="+tmp+"/profile","--dump-dom",pathToFileURL(index).href],{encoding:"utf8",timeout:30000,stdio:["ignore","pipe","pipe"]});
  assert.equal(out.match(/<body>(.*?)<\/body>/s)?.[1]?.slice(0,1200),JSON.stringify(sizes.map(()=>"OK")));
});
