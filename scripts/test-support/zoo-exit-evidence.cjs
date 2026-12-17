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
    e.parentInode===e.finalParentInode&&e.childVerified===true&&e.controllerMembershipVerified===true&&positive(e.controllerHostPid)&&
    hash(e.containerId)&&typeof e.parentPath==='string'&&/^\/keoobserve[a-f0-9]{16}(?:\.slice)?$/.test(e.parentPath)&&
    ((e.cgroupDriver==='systemd'&&e.parentPath.endsWith('.slice')&&e.childPath===e.parentPath+'/docker-'+e.containerId+'.scope')||
      (e.cgroupDriver==='cgroupfs'&&!e.parentPath.endsWith('.slice')&&e.childPath===e.parentPath+'/'+e.containerId))&&
    e.scopeChecks>=2&&count(e.scopeChecks)&&
    typeof e.observerStartMonotonic==='number'&&Number.isFinite(e.observerStartMonotonic)&&e.observerStartMonotonic<=r.phases?.fixture?.startedMonotonic&&
    typeof e.observerEndMonotonic==='number'&&Number.isFinite(e.observerEndMonotonic)&&e.observerEndMonotonic>=r.phases?.audit?.endedMonotonic&&
    e.scopeChecks>=Math.ceil((r.phases.audit.endedMonotonic-r.phases.fixture.startedMonotonic)/2)&&
    typeof e.maxGapMs==='number'&&Number.isFinite(e.maxGapMs)&&e.maxGapMs>=0&&e.maxGapMs<=2000&&
    e.cpuMax===k?.cpuMax&&e.memoryMax===k?.memoryMax&&
    count(e.initialPeakBytes)&&e.initialPeakBytes===0&&count(e.observedPeakBytes)&&
    positive(e.finalPeakBytes)&&e.finalPeakBytes>=e.observedPeakBytes&&e.finalPeakBytes>=r.peakBytes&&
    e.finalPeakBytes>=k?.peakBytes&&e.finalPeakBytes<300000000&&
    count(e.initialCpuUsec)&&count(e.observedCpuUsec)&&e.observedCpuUsec>=e.initialCpuUsec&&
    count(e.finalCpuUsec)&&e.finalCpuUsec>=e.observedCpuUsec&&e.finalCpuUsec>=k?.cpuUsec&&
    e.finalPopulated===0&&e.finalMembers===0&&e.finalDescendants===0&&e.finalLiveDirectories===0&&e.finalChildAbsent===true&&
    e.retiredChildOnly===true&&[0,1].includes(e.finalDyingDescendants);
}
module.exports={validExitEvidence};
