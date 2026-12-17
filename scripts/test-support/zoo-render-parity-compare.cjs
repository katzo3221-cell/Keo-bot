'use strict';
// Decodes both PNGs with one independent, common decoder; never alters the renderer.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {createCanvas,loadImage}=require('@napi-rs/canvas');
const base=process.argv[2];
const sha=b=>createHash('sha256').update(b).digest('hex');
async function decoded(file){
  const img=await loadImage(file);
  assert.equal(img.width,720);assert.equal(img.height,480);
  const c=createCanvas(720,480),ctx=c.getContext('2d');ctx.drawImage(img,0,0);
  return ctx.getImageData(0,0,720,480).data;
}
const background=[17,25,48,255];
function stats(a,b,[x,y,w,h]){
  let changed=0,absolute=0,max=0;let ax=720,ay=480,bx=-1,by=-1;
  const bounds=[null,null];
  const add=(i,px,py)=>{const r=bounds[i]??[px,py,px,py];bounds[i]=[Math.min(r[0],px),Math.min(r[1],py),Math.max(r[2],px),Math.max(r[3],py)];};
  for(let py=y;py<y+h;py++)for(let px=x;px<x+w;px++){
    const off=(py*720+px)*4;
    let d=0;
    for(let k=0;k<4;k++){const v=Math.abs(a[off+k]-b[off+k]);d+=v;absolute+=v;max=Math.max(max,v);}
    if(d){changed++;ax=Math.min(ax,px);ay=Math.min(ay,py);bx=Math.max(bx,px);by=Math.max(by,py);}
    if(background.some((v,k)=>a[off+k]!==v))add(0,px,py);
    if(background.some((v,k)=>b[off+k]!==v))add(1,px,py);
  }
  return {changed,pixels:w*h,meanAbsoluteChannelDelta:absolute/(w*h*4),maxChannelDelta:max,
    diffBounds:changed?[ax,ay,bx,by]:null,foregroundBounds:bounds};
}
async function compare(left,right,name){
  const l=JSON.parse(fs.readFileSync(left+'.json')),r=JSON.parse(fs.readFileSync(right+'.json'));
  const lb=fs.readFileSync(left+'.png'),rb=fs.readFileSync(right+'.png');
  assert.equal(sha(lb),l.sha256);assert.equal(sha(rb),r.sha256);
  const a=await decoded(left+'.png'),b=await decoded(right+'.png');
  const sameInput=JSON.stringify(l.input)===JSON.stringify(r.input);
  const regions={title:stats(a,b,[20,20,680,42]),rounds:stats(a,b,[20,65,680,30])};
  for(const [side,team] of l.input.teams.entries())for(const [i,u] of team.entries()){
    const x=28+side*350,y=140+105*i,key=side+'-'+i;
    if(x+275>720||y+63>480)continue;
    regions[key+'-sprite']=stats(a,b,[x,y-25,32,32]);
    regions[key+'-name']=stats(a,b,[x+38,y-25,265,32]);
    regions[key+'-hp-bar']=stats(a,b,[x,y+14,275,12]);
    regions[key+'-hp-text']=stats(a,b,[x,y+35,275,28]);
  }
  const all=stats(a,b,[0,0,720,480]);
  const c=createCanvas(720,480),ctx=c.getContext('2d'),im=ctx.createImageData(720,480);
  for(let i=0;i<a.length;i+=4){const d=Math.max(...[0,1,2].map(k=>Math.abs(a[i+k]-b[i+k])));im.data[i]=d?255:0;im.data[i+1]=d?Math.min(255,d*3):0;im.data[i+2]=0;im.data[i+3]=255;}
  ctx.putImageData(im,0,0);
  fs.mkdirSync(join(base,'diff'),{recursive:true});fs.writeFileSync(join(base,'diff',name+'.png'),await c.encode('png'));
  return {name,sameInput,left:l,right:r,decoded:all,regions};
}
(async()=>{
  const results=[];
  for(const name of ['six-sprites','long-names-draw','boss-glyph']){
    results.push(await compare(join(base,'host','fixed',name),join(base,'container','fixed',name),'fixed-'+name));
  }
  for(const phase of ['initial','restart'])for(let i=1;i<=3;i++){
    const name='battle-0'+i;
    results.push(await compare(join(base,'host',phase,name),join(base,'container',phase,name),phase+'-'+name));
  }
  for(const env of ['host','container'])for(let i=1;i<=3;i++){
    const name='battle-0'+i;
    results.push(await compare(join(base,env,'initial',name),join(base,env,'restart',name),env+'-replay-'+name));
  }
  fs.writeFileSync(join(base,'comparison.json'),JSON.stringify(results,null,2));
  for(const r of results)console.log('PIXEL_COMPARISON',JSON.stringify({name:r.name,sameInput:r.sameInput,leftBytes:r.left.bytes,rightBytes:r.right.bytes,changed:r.decoded.changed,diffBounds:r.decoded.diffBounds,
    regions:Object.fromEntries(Object.entries(r.regions).map(([k,v])=>[k,{changed:v.changed,bounds:v.foregroundBounds}]))}));
  assert.ok(results.every(r=>r.sameInput),'Different renderer input requires separate investigation');
})().catch(e=>{console.error(e);process.exitCode=1;});
