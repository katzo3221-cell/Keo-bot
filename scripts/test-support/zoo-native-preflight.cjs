'use strict';
const assert=require('node:assert/strict');
const {existsSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {join}=require('node:path');
const root=join(__dirname,'../..');
const fonts=['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf','/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf','/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf'];
async function main(){
  console.log('NATIVE_ENV',JSON.stringify({node:process.version,platform:process.platform,arch:process.arch,glibc:process.report.getReport().header.glibcVersionRuntime,home:process.env.HOME??null,fonts:fonts.map(p=>({path:p,exists:existsSync(p)}))}));
  if(process.env.HOME){assert.equal(require('node:os').homedir(),'/tmp');assert.ok(fonts.every(existsSync),'Required battle fonts missing');}
  let binary;
  try {
    binary=require.resolve('@napi-rs/canvas-linux-x64-gnu');
    const ldd=spawnSync('ldd',[binary],{encoding:'utf8'});
    console.log('NATIVE_LDD',ldd.stdout,ldd.stderr);
  } catch(e){console.error('NATIVE_RESOLUTION',e);}
  // Same targeted font-loading route as the application; do not load this in the benchmark process.
  if(fonts.every(existsSync))process.env.DISABLE_SYSTEM_FONTS_LOAD='1';
  let native;
  try{native=require('@napi-rs/canvas');}finally{delete process.env.DISABLE_SYSTEM_FONTS_LOAD;}
  if(fonts.every(existsSync))for(const font of fonts)assert.ok(native.GlobalFonts.registerFromPath(font),font);
  const canvas=native.createCanvas(720,480),ctx=canvas.getContext('2d');
  ctx.fillStyle='#111930';ctx.fillRect(0,0,720,480);
  ctx.font='bold 28px sans-serif';ctx.fillStyle='#ffffff';ctx.fillText('Battle 🐜',28,52);
  const sprite=await native.loadImage(join(root,'assets/zoo/battle/ant.png'));ctx.drawImage(sprite,28,100,32,32);
  const png=await canvas.encode('png',{compressionLevel:1,filters:native.PngFilter.Sub});
  assert.equal(png.readBigUInt64BE(0),0x89504e470d0a1a0an);
  assert.equal(png.readUInt32BE(16),720);assert.equal(png.readUInt32BE(20),480);
  console.log('NATIVE_PNG',JSON.stringify({bytes:png.length,digest:createHash('sha256').update(png).digest('hex')}));
}
main().catch(e=>{console.error('NATIVE_EXCEPTION',require('node:util').inspect(e,{depth:8}));process.exitCode=1;});
