'use strict';
const assert=require('node:assert/strict');
const {join}=require('node:path');
const {existsSync}=require('node:fs');
const {species}=require('../../data/zoo/catalog');
const {render}=require('../../utils/zoo/render');
const {capture,metadata}=require('./zoo-render-parity-capture.cjs');
const root=join(__dirname,'../..');
const out=process.argv[2];
assert.ok(out && !process.env.KEO_RENDER_CAPTURE);
const withSprite=species.filter(s=>existsSync(join(root,'assets/zoo/battle',s.id+'.png')));
const longest=[...withSprite].sort((a,b)=>b.name.length-a.name.length||a.id.localeCompare(b.id)).slice(0,6);
const unit=(id,hp,maxHp=1000)=>({id,hp,maxHp});
const fixtures=[
 ['six-sprites',{winner:0,rounds:12,teams:[[unit('ant',1000),unit('bee',517),unit('snail',1)],[unit('grasshopper',0),unit('caterpillar',0),unit('butterfly',0)]]}],
 ['long-names-draw',{winner:null,rounds:100,teams:[longest.slice(0,3).map((s,i)=>unit(s.id,[0,333,999][i])),longest.slice(3).map((s,i)=>unit(s.id,[1000,667,12][i]))]}],
 ['boss-glyph',{winner:1,rounds:9,teams:[[unit('ant',0)],[unit('zoo-boss',765,1000)]]}]
];
(async()=>{
  for(const [name,input] of fixtures)capture(input,await render(input),out,name);
  metadata(out);
})().catch(e=>{console.error(e);process.exitCode=1;});
