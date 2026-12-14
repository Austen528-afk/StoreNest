// Local preparation only. Nothing here links a project or deploys a site.
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {execFileSync}=require("node:child_process");
if(process.env.NETLIFY || process.env.VERCEL || process.env.STORENEST_PUBLIC_ORIGIN!=="https://storenest-aszl.netlify.app")
  throw Error("Local DINOS packaging only");
const root=fs.mkdtempSync(path.join(os.tmpdir(),"storenest-owner-"));
const out=execFileSync(process.execPath,["netlify/owner/build.cjs",process.argv[2]],{encoding:"utf8"}).trim();
fs.renameSync(out,path.join(root,"public"));
const files=["package.json","package-lock.json","netlify/preview/items.json",
  "netlify/functions/storenest.mjs","netlify/owner/functions/storenest.mjs",
  ...["advertisement","manual","origin","pages","permissions","product-share"].map(n=>"server/facebook/"+n+".cjs")];
for(const file of files){
  const target=path.join(root,file);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.copyFileSync(file,target);
}
// Static headers in public/_headers. The private function sets its own headers.
const toml=fs.readFileSync("netlify.toml","utf8").split("[[headers]]")[0]
  .replace(/^  command = .*$/m,"").replace('"netlify-public"','"public"').replace('"netlify/functions"','"netlify/owner/functions"');
fs.writeFileSync(path.join(root,"netlify.toml"),toml);
console.log(root);
