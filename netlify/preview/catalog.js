const params=new URLSearchParams(location.search), item=params.get("item");
const detail=location.pathname.startsWith("/storefront");
const list=document.querySelector("section");
list.replaceChildren();
if(detail) list.classList.add("single");
async function render(id,card){
  const path="/shop/dinos/"+id;
  try{
    const response=await fetch(path,{cache:"no-store",redirect:"error"});
    if(!response.ok) throw Error();
    const meta=new DOMParser().parseFromString(await response.text(),"text/html");
    const read=key=>meta.querySelector('meta[property="og:'+key+'"]').content;
    const photo=new URL(read("image"));
    if(read("url")!==location.origin+path||photo.origin!==location.origin||!photo.pathname.startsWith("/advert/dinos/"+id+"/")) throw Error();
    const image=new Image();
    image.alt=read("title")+" • "+read("description");
    image.src=photo.href;
    image.onerror=()=>card.replaceChildren("Image unavailable");
    if(detail){document.title=read("title")+" | StoreNest";card.append(image);}
    else{const link=document.createElement("a");link.href=path;link.append(image);card.append(link);}
  }catch{card.textContent="Product unavailable";}
}
if(detail && (!ids.includes(item)||params.get("slug")!=="dinos")) list.textContent="Product unavailable";
else for(const id of detail?[item]:ids){const card=document.createElement("article");list.append(card);render(id,card);}
if("serviceWorker" in navigator)navigator.serviceWorker.register("/sw.js");
