"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const vm=require("node:vm");
const page=require("node:fs").readFileSync("business-owner.html","utf8");
const source=page.slice(page.indexOf("function ownerPriceAdjustmentPreview("),page.indexOf("const DASHBOARD_HEAD_STORAGE_KEY"));
const inline=page.match(/<script>\s*("use strict";[\s\S]*?)<\/script>/)[1];

function fixture(){
 class Element{
  constructor(tag){this.tagName=tag;this.children=[];this.attributes={};this.listeners={};this.textContent="";}
  append(...nodes){this.children.push(...nodes)}
  setAttribute(key,value){this.attributes[key]=value}
 }
 const inputs={};
 for(const id of ["itemPrice","itemPriceRangeMin","itemPriceRangeMax","fashionSharedBasePrice"]){
  const field=new Element("div"),input=new Element("input");
  input.value="";input.validity={};input.closest=()=>field;
  input.addEventListener=(event,fn)=>(input.listeners[event]??=[]).push(fn);
  input.emit=event=>input.listeners[event]?.forEach(fn=>fn());
  input.field=field;inputs[id]=input;
 }
 const ctx=vm.createContext({document:{createElement:tag=>new Element(tag)},$:id=>inputs[id]});
 vm.runInContext(source,ctx);
 const values=input=>input.field.children[0].children.map(row=>row.children[1].textContent);
 return {ctx,inputs,values,refresh:()=>vm.runInContext("ownerFixedPricePreviews.forEach(refresh=>refresh())",ctx)};
}

for(const [raw,adjustment,total] of [
 ["25","+ R 1.25","R 26.25"],["100","+ R 5.00","R 105.00"],
 ["0","+ R 0.00","R 0.00"],["0.10","+ R 0.01","R 0.11"],["19.99","+ R 1.00","R 20.99"],
 ["100000","+ R 5000.00","R 105000.00"],["0.01","+ R 0.00","R 0.01"]
])test("Preview "+raw+" gives "+total,()=>{
 const {ctx}=fixture(),preview=ctx.ownerPriceAdjustmentPreview(raw);
 assert.equal(preview.adjustment,adjustment);assert.equal(preview.total,total);
});
test("Blank, negative, non-finite and unsafe amounts have no preview",()=>{
 const {ctx}=fixture();
 for(const raw of ["","  ","-1","NaN","Infinity","1e100",null])assert.equal(ctx.ownerPriceAdjustmentPreview(raw),null);
});
test("Fixed price updates instantly, clearing removes stale values, normal amount is not changed",()=>{
 const {inputs,values}=fixture(),input=inputs.itemPrice;
 input.value="25";input.emit("input");assert.deepEqual(values(input),["+ R 1.25","R 26.25"]);assert.equal(input.value,"25");
 input.value="";input.emit("input");assert.deepEqual(values(input),["—","—"]);
});
test("Existing item opening refreshes all separate price previews without changing source inputs",()=>{
 const {inputs,values,refresh}=fixture();
 inputs.itemPrice.value="100";inputs.itemPriceRangeMin.value="200";inputs.itemPriceRangeMax.value="500";inputs.fashionSharedBasePrice.value="60";refresh();
 for(const [id,amount] of [["itemPrice","105.00"],["itemPriceRangeMin","210.00"],["itemPriceRangeMax","525.00"],["fashionSharedBasePrice","63.00"]])assert.equal(values(inputs[id])[1],"R "+amount);
 assert.match(page,/ownerFixedPricePreviews\.forEach\(refresh=>refresh\(\)\);openModal\("itemModal"\)/);
});
test("Existing HTML input constraints prevent displaying an invalid amount",()=>{
 const {inputs,values}=fixture(),input=inputs.itemPrice;
 for(const state of ["badInput","rangeUnderflow","rangeOverflow","stepMismatch"]){
  input.value="25";input.validity={[state]:true};input.emit("input");assert.deepEqual(values(input),["—","—"]);
 }
});
test("Calculated prices are non-editable outputs, not named form inputs",()=>{
 const {inputs}=fixture(),rows=inputs.itemPrice.field.children[0].children;
 assert.equal(rows[0].children[1].tagName,"output");assert.equal(rows[1].children[1].tagName,"output");
 assert.equal(rows[0].children[1].attributes["aria-label"],"StoreNest adjustment (5%)");
 assert.equal(rows[1].children[1].attributes["aria-label"],"Actual storefront price");
 assert.equal(rows[0].children[1].attributes.name,undefined);assert.equal(rows[1].children[1].attributes.name,undefined);
});
test("Both dynamic size editors and variant price attach the same preview",()=>{
 assert.equal((page.match(/attachOwnerPricePreview\(price,chip\)/g)||[]).length,2);
 assert.match(page,/attachOwnerPricePreview\(priceInput,priceWrapper\)/);
});
test("Preview never participates in original persistence logic",()=>{
 const save=page.slice(page.indexOf('$("itemForm").addEventListener("submit"'),page.indexOf('$("itemGrid").addEventListener("click"'));
 assert.match(save,/price:bookingPricing\?\(priceRangeMin\?\?priceRangeMax\?\?0\):isFashionItem\?minimumFashionPrice:Number\(\$\("itemPrice"\)\.value\)/);
 assert.doesNotMatch(save,/ownerPriceAdjustmentPreview|ownerFixedPricePreviews|owner-price-preview|attachOwnerPricePreview/);
});
test("Owner inline JavaScript parses without errors",()=>assert.doesNotThrow(()=>new vm.Script(inline)));
