"use strict";
const fs=require("node:fs");
if(process.env.VERCEL_ENV!=="preview" || process.env.VERCEL_GIT_COMMIT_REF!=="fb246")throw Error("DEMO S preview only");
fs.mkdirSync("dist",{recursive:true});
let html=fs.readFileSync("business-owner.html","utf8")
 .replace(/let STORE_AUTH=\{[^\n]+/,'let STORE_AUTH={};')
 .replace(/\|\|\(config\?\.environment==="production".*?\)\)/,')')
 .replace(/<script src="\/facebook-products.js[^"]*"><\/script>/,'')
 .replace('if("serviceWorker" in navigator)','if(false)')
 .replace('</head>','<style>#fbProducts,#fbDisconnect,#facebookPageContinue,#fbChange{display:none!important}</style></head>');
if(html.includes('cypbjzbagezdelmemuhb')||html.includes('src="/facebook-products.js'))throw Error("Unexpected dashboard");
fs.writeFileSync("dist/business-owner.html",html);
for(const [,file] of html.matchAll(/(?:src|href)="\/([\w./-]+\.(?:js|css))(?:\?[^"]*)?"/g)){
 if(file.includes(".."))throw Error("Invalid asset");
 let content=fs.readFileSync(file,"utf8").replaceAll("cypbjzbagezdelmemuhb","dkslrhxristaoenngegx");
 if(file==="facebook-oauth.js"){
 content=content.replace('["https://storenest-eight.vercel.app","https://www.storenest.co.za"]','["https://storenest-git-fb246-emmanuelmatome528-3754.vercel.app"]');
 if(!content.includes("https://storenest-git-fb246-emmanuelmatome528-3754.vercel.app"))throw Error("Missing host");
 }
 fs.mkdirSync(require("path").dirname("dist/"+file),{recursive:true});
 fs.writeFileSync("dist/"+file,content);
}
fs.cpSync("icons","dist/icons",{recursive:true});
