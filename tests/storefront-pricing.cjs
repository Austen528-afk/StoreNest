// Consume only synthetic rows from the disposable PostgreSQL migration test.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const items=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const source=fs.readFileSync('storefront.html','utf8');
const ctx=vm.createContext({window:{},activeGalleryItem:null,FASHION_COLOR_GROUP_ID:'fashion-color',FASHION_SIZE_GROUP_ID:'fashion-size',
 galleryMediaEntries:()=>[{url:'blue'},{url:'black'}],storefrontVariantGroupLabel:()=>'Colour',storefrontSizeGroupLabel:()=>'Size',
 isStorefrontFashionProduct:item=>item.fashion_color_sets.length>0,money:n=>Number(n)});
vm.runInContext(fs.readFileSync('product-customization.js','utf8'),ctx);
for(const name of ['storefrontFashionColorSets','storefrontFashionSizeGroup','storefrontProductPriceLabel','storefrontSelectedFashionPrice','quoteItemForFashionSelection','quoteProduct','storefrontBookingOptionGroups','quoteBookingOptions']){
 const start=source.indexOf('function '+name+'(');
 assert.ok(start>=0,name);
 vm.runInContext(source.slice(start,source.indexOf('\n}',start)+2),ctx);
}
const fixed=items.find(i=>i.name==='SYNTHETIC TEST ITEM');
const variant=items.find(i=>i.name==='Synthetic variants');
const service=items.find(i=>i.name==='Synthetic service');
assert.equal(ctx.storefrontProductPriceLabel(fixed),26.25);
assert.equal(ctx.quoteProduct(fixed,{}).total,26.25);
assert.equal(ctx.quoteProduct(fixed,{extras:['cheese']}).total,31.25);
assert.equal(ctx.quoteBookingOptions(service,{}).total,105);
assert.equal(ctx.storefrontProductPriceLabel(variant),52.50);
for(const [id,size,total] of [['a','s',105],['a','m',52.5],['b','l',126],['b','xl',157.5]]){
 const quote=ctx.quoteProduct(variant,{'fashion-color':[id],'fashion-size':[size]});
 assert.equal(quote.valid,true);
 assert.equal(quote.total,total);
 assert.equal(ctx.storefrontSelectedFashionPrice(variant,id,size),total);
}
assert.equal(ctx.quoteProduct({...fixed,price:105000},{}).total,105000);
console.log('PASS storefront labels, service estimate, product quotes, extras and variant selections');
