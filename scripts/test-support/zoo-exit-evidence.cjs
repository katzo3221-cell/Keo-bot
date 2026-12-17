'use strict';
const count=x=>Number.isSafeInteger(x)&&x>=0;
const positive=x=>count(x)&&x>0;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const boot=x=>typeof x==='string'&&/^[a-f0-9-]{36}$/.test(x);
function validExitEvidence(r,e,{reportDigest,exitCode}={}){
  const scope=r?.exitScope,k=r?.kernelEvidence;
  return e?.schema===1&&e.complete===true&&e.observerOutside===true&&e.controllerExited===true&&
    e.exitCode===exitCode&&count(exitCode)&&e.reportSha256===reportDigest&&hash(reportDigest)&&
    e.commit===r?.commit&&hash(scope?.nonce)&&scope.nonce===e.nonce&&boot(scope.bootId)&&scope.bootId===e.bootId&&
    positive(scope.inode)&&scope.inode===e.childInode&&positive(e.parentInode)&&e.parentInode!==e.childInode&&
    e.parentInode===e.finalParentInode&&e.childVerified===true&&e.scopeChecks>=2&&count(e.scopeChecks)&&
    typeof e.maxGapMs==='number'&&Number.isFinite(e.maxGapMs)&&e.maxGapMs>=0&&e.maxGapMs<=2000&&
    e.cpuMax===k?.cpuMax&&e.memoryMax===k?.memoryMax&&
    count(e.initialPeakBytes)&&e.initialPeakBytes===0&&count(e.observedPeakBytes)&&
    positive(e.finalPeakBytes)&&e.finalPeakBytes>=e.observedPeakBytes&&e.finalPeakBytes>=r.peakBytes&&
    e.finalPeakBytes>=k?.peakBytes&&e.finalPeakBytes<300000000&&
    count(e.finalCpuUsec)&&e.finalCpuUsec>=k?.cpuUsec&&
    e.finalPopulated===0&&e.finalMembers===0&&e.finalDescendants===0&&e.finalDyingDescendants===0;
}
module.exports={validExitEvidence};
