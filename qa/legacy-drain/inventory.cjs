'use strict';
// Read-only static inventory of the exact checked-out legacy source. Not a
// completeness proof: indirect calls, dynamic dispatch and driver internals
// require manual review. Never load application modules or credentials.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(process.argv[2]);
const git = args => execFileSync('git', ['-C', root, ...args], { encoding:'utf8' });
const base = 'edae20c97594b56671b1b0b0835e567246f64ac5';
if (git(['rev-parse','HEAD']).trim() !== base || git(['status','--porcelain']).trim())
  throw new Error('wrong-or-dirty-source');
const patterns = {
  event: /\.\s*(?:on|once|addListener|createMessageCollector|createMessageComponentCollector|awaitMessages|awaitMessageComponent)\s*\(/,
  timer: /\b(?:setTimeout|setInterval|setImmediate|queueMicrotask)\s*\(/,
  asyncBoundary: /\b(?:Promise\.race|Promise\.allSettled|Promise\.all)\s*\(|\.then\s*\(|\bvoid\s+/,
  database: /\.\s*(?:save|updateOne|updateMany|findOneAndUpdate|replaceOne|insertOne|insertMany|deleteOne|deleteMany|bulkWrite|create|withTransaction|startTransaction|commitTransaction|findOneAndDelete|dropIndex|createIndex)\s*\(/,
  runtime: /\b(?:SIGTERM|SIGINT|shutdown|drain|processingUsers|activeGambling|beginSettlement|handleRulesInteraction)\b/
};
const files = git(['ls-files','-z']).split('\0').filter(p => p==='index.js' || /^(commands|utils|models|events)\/.*\.(?:js|cjs|mjs)$/.test(p));
const output = {};
for(const file of files){
  const lines = fs.readFileSync(path.join(root,file),'utf8').split(/\r?\n/);
  const sites = {};
  for(const [kind,re] of Object.entries(patterns)){
    const hits = [];
    lines.forEach((line,i)=>{if(re.test(line))hits.push(i+1);});
    if(hits.length) sites[kind]=hits;
  }
  if(Object.keys(sites).length)output[file]=sites;
}
const totals = Object.fromEntries(Object.keys(patterns).map(k=>[k,Object.values(output).reduce((n,f)=>n+(f[k]?.length??0),0)]));
console.log(JSON.stringify({base,scanned:files.length,flagged:Object.keys(output).length,totals,sites:output,limitation:'lexical candidates, not confirmed live writers or complete call graph'},null,2));
