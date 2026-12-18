'use strict';
// Encrypt public-repository artifacts before upload. No passphrase arguments,
// no plaintext logging, no overwrite. Use only on a trusted runner/device.
const fs = require('node:fs');
const crypto = require('node:crypto');
const { scryptSync, randomBytes, createCipheriv, createDecipheriv } = crypto;
const magic = Buffer.from('KEOPF01');
function transform(mode, input, pass) {
  if (typeof pass !== 'string' || pass.length < 32) throw Error('report-key-policy');
  const keyFor = salt => scryptSync(pass,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
  if (mode === 'encrypt') {
    const salt=randomBytes(16), iv=randomBytes(12);
    const header=Buffer.concat([magic,salt,iv]);
    const cipher=createCipheriv('aes-256-gcm',keyFor(salt),iv);
    cipher.setAAD(header);
    const body=Buffer.concat([cipher.update(input),cipher.final()]);
    return Buffer.concat([header,cipher.getAuthTag(),body]);
  }
  if (mode !== 'decrypt' || input.length < 51 || !input.subarray(0,7).equals(magic)) throw Error('report-format');
  const header=input.subarray(0,35), salt=input.subarray(7,23), iv=input.subarray(23,35);
  const decipher=createDecipheriv('aes-256-gcm',keyFor(salt),iv);
  decipher.setAAD(header);
  decipher.setAuthTag(input.subarray(35,51));
  return Buffer.concat([decipher.update(input.subarray(51)),decipher.final()]);
}
module.exports={transform};
if (require.main === module) {
  try {
    const [mode,source,target,...extra]=process.argv.slice(2);
    if (!source || !target || extra.length || !['encrypt','decrypt'].includes(mode)) throw Error('usage');
    const result=transform(mode,fs.readFileSync(source),process.env.ZOO_PREFLIGHT_REPORT_PASSPHRASE);
    fs.writeFileSync(target,result,{mode:0o600,flag:'wx'});
    console.log('Report '+mode+' completed.');
  } catch {
    console.error('Report encryption/decryption failed.');
    process.exitCode=1;
  }
}
