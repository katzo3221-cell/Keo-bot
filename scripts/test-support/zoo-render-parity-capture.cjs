'use strict';
// Diagnostic-only preload. Never used by the qualification or production launcher.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const root=join(__dirname,'../..');
const sha=b=>createHash('sha256').update(b).digest('hex');
const fonts=['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf','/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf','/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf'];
function command(file,args){try{return execFileSync(file,args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();}catch(e){return {error:e.code??e.status};}}
function metadata(out){
  const native=require('@napi-rs/canvas');
  const binary=require.resolve('@napi-rs/canvas-linux-x64-gnu');
  const registry=native.GlobalFonts.families;
  const meta={node:process.version,arch:process.arch,platform:process.platform,glibc:process.report.getReport().header.glibcVersionRuntime,
    canvasVersion:require('@napi-rs/canvas/package.json').version,binaryHash:sha(fs.readFileSync(binary)),
    fonts:fonts.map(path=>({path,sha256:fs.existsSync(path)?sha(fs.readFileSync(path)):null})),
    fontPackages:command('dpkg-query',['-W','-f=${Package} ${Version}\\n','fontconfig','libfontconfig1','libfreetype6','fonts-dejavu-core','fonts-noto-color-emoji']),
    fontMatches:['sans-serif','sans-serif:style=Bold','emoji'].map(pattern=>({pattern,match:command('fc-match',['-f','%{family}|%{style}|%{file}\\n',pattern])})),
    registry:Buffer.isBuffer(registry)?JSON.parse(registry.toString()):registry,
    env:Object.fromEntries(['HOME','LANG','MALLOC_ARENA_MAX','DISABLE_SYSTEM_FONTS_LOAD','FONTCONFIG_FILE','FONTCONFIG_PATH'].map(k=>[k,process.env[k]??null])),
    execArgv:process.execArgv,revision:process.env.KEO_RENDER_REVISION,
    rendererHash:sha(fs.readFileSync(join(root,'utils/zoo/render.js')))};
  fs.writeFileSync(join(out,'environment.json'),JSON.stringify(meta,null,2));
}
function capture(outcome,png,out,name){
  assert.match(name,/^[a-z0-9-]+$/);
  assert.ok(Buffer.isBuffer(png),'Native renderer returned no PNG');
  assert.equal(png.readBigUInt64BE(0),0x89504e470d0a1a0an);
  assert.equal(png.readUInt32BE(16),720);assert.equal(png.readUInt32BE(20),480);
  fs.mkdirSync(out,{recursive:true});
  const input={winner:outcome.winner,rounds:outcome.rounds,teams:outcome.teams.map(team=>team.map(({id,hp,maxHp})=>({id,hp,maxHp})))};
  fs.writeFileSync(join(out,name+'.png'),png);
  fs.writeFileSync(join(out,name+'.json'),JSON.stringify({input,sha256:sha(png),bytes:png.length},null,2));
}
if(process.env.KEO_RENDER_CAPTURE){
  const {fromEnvironment}=require('./zoo-perf-target.cjs');
  assert.ok(process.send && process.env.DISCORD_TOKEN==='isolated-zoo-performance');
  assert.equal(fromEnvironment(process.env).mode,'local');
  const out=process.env.KEO_RENDER_CAPTURE;
  const renderer=require(join(root,'utils/zoo/render'));
  const original=renderer.render;
  let serial=0;
  renderer.render=async outcome=>{
    const png=await original(outcome);
    capture(outcome,png,out,'battle-'+String(++serial).padStart(2,'0'));
    if(serial===1)metadata(out);
    return png;
  };
}
module.exports={capture,metadata};
