"use strict";

const sharp = require("sharp");
const opentype = require("opentype.js");
const bold = opentype.loadSync(require.resolve("@fontsource/manrope/files/manrope-latin-800-normal.woff"));
const medium = opentype.loadSync(require.resolve("@fontsource/manrope/files/manrope-latin-500-normal.woff"));
const width = 1200, height = 1200;
const ink = "#122f28", green = "#06644d";
const clean = s => Array.from(String(s || "").slice(0,1200).normalize("NFC")
  .replace(/[\u202a-\u202e\u2066-\u2069]/g,"").replace(/\s+/g," ").trim()).slice(0,600).join("");
const measure = (font,s,size) => font.getAdvanceWidth(s,size);

// Only numeric glyph outlines go into the SVG. No markup, URLs or system fonts.
function label(font,s,size,x,y,color) {
  const d = font.getPath(s,x,y,size).toPathData(2);
  return '<path fill="'+color+'" d="'+d+'"/>';
}

function wrap(font,text,size,maxWidth,count) {
  const lines = [];
  let line = "";
  for (const char of text) {
    if (measure(font,line+char,size) > maxWidth) {
      const space = line.lastIndexOf(" ");
      if (space > 0 && char !== " ") {
        lines.push(line.slice(0,space));
        line = line.slice(space+1);
      } else {
        lines.push(line.trimEnd());
        line = "";
      }
      if (lines.length === count) {
        const tail = Array.from(lines.pop());
        while (tail.length && measure(font,tail.join("")+"…",size)>maxWidth) tail.pop();
        return [...lines,tail.join("").trimEnd()+"…"];
      }
    }
    if (line || char !== " ") line += char;
  }
  if (line) lines.push(line);
  return lines;
}

function layout(product,h) {
  const compact = h < 900;
  const name = clean(product.name);
  const price = require("./listing-price.cjs")(product);
  const description = clean(product.description) || "View product details on StoreNest.";
  let amountSize = compact ? 46 : 58;
  while (amountSize>22 && measure(bold,price,amountSize)>410) amountSize-=2;
  const priceX = width-60-measure(bold,price,amountSize);
  let size = compact ? 48 : 66;
  while (size>44 && measure(bold,name,size)>priceX-100) size-=2;
  const title = wrap(bold,name,size,priceX-100,2);
  let y = compact ? 65 : 99;
  let svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="'+h+'">';
  svg += label(bold,price,amountSize,priceX,y,green);
  for (const line of title) {
    svg += label(bold,line,size,60,y,ink);
    y+=size+8;
  }
  const bodySize = compact ? 31 : 40;
  y+=bodySize-size+(compact ? 6 : 16);
  const lines = wrap(medium,description,bodySize,1080,compact ? 2 : 5);
  for (const line of lines) {
    svg += label(medium,line,bodySize,60,y,"#40544e");
    y+=bodySize+10;
  }
  const top = y-(compact ? 12 : 3);
  const bottom = h-(compact ? 154 : 238);
  const button = "Shop on StoreNest", buttonSize = compact ? 48 : 64;
  const x = (width-measure(bold,button,buttonSize)-80)/2;
  const center = bottom+(compact ? 45 : 70);
  svg += '<rect y="'+bottom+'" width="1200" height="'+(center-bottom)*2+'" fill="'+green+'"/>';
  svg += label(bold,button,buttonSize,x,center+buttonSize*.35,"white");
  svg += '<path transform="translate('+(width-x-45)+' '+center+')" d="M0 0h44m-19 -19 19 19 -19 19" fill="none" stroke="white" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>';
  const brandSize = compact ? 36 : 48;
  const left = (width-measure(bold,"StoreNest",brandSize))/2;
  const base = h-(compact ? 20 : 33);
  svg += label(bold,"Store",brandSize,left,base,ink);
  svg += label(bold,"Nest",brandSize,left+measure(bold,"Store",brandSize),base,"#089675");
  return {top,photoHeight:bottom-top,overlay:Buffer.from(svg+"</svg>")};
}

async function render(product,photo,h=height) {
  if (![630,height].includes(h)) throw Error("Unsupported format");
  if (!Buffer.isBuffer(photo) || photo.length>6*1024*1024 ||
      !["ffd8ff","89504e"].includes(photo.toString("hex",0,3))) throw Error("Invalid photo");
  const source = sharp(photo,{limitInputPixels:12000000,failOn:"warning"});
  const info = await source.metadata();
  if (!["png","jpeg"].includes(info.format) || (info.pages || 1)!==1 ||
      Math.max(info.width,info.height)>8192) throw Error("Unsupported photo");
  const {top,photoHeight,overlay} = layout(product,h);
  const {width:w,height:p} = info.autoOrient;
  const scale = Math.min(width/w,photoHeight/p,2.5);
  const fw = Math.max(1,Math.round(w*scale)), fh = Math.max(1,Math.round(p*scale));
  const layers = [];
  // Extend the same photograph softly behind the fully visible original.
  if (fw<width || fh<photoHeight) {
    const backdrop = await source.clone().autoOrient().resize(240,Math.ceil(photoHeight/5))
      .blur(10).modulate({saturation:0.75}).png().toBuffer();
    layers.push({input:await sharp(backdrop).resize(width,photoHeight,{fit:"fill"}).png().toBuffer(),top,left:0});
  }
  const foreground = source.clone().autoOrient().resize(fw,fh,{fit:"inside"});
  if (scale<1) foreground.sharpen({sigma:0.6});
  const {data,info:actual} = await foreground.png().toBuffer({resolveWithObject:true});
  layers.push({input:data,top:top+Math.floor((photoHeight-actual.height)/2),left:Math.floor((width-actual.width)/2)});
  layers.push({input:overlay});
  return sharp({create:{width,height:h,channels:3,background:"white"}}).composite(layers)
    .jpeg({quality:88,chromaSubsampling:"4:4:4"}).toBuffer();
}

module.exports = {width,height,render};
