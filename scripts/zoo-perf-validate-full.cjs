'use strict';
// Run only OUTSIDE the measured cgroup, after the controller has exited.
// Arguments: report.json approval.json exact-commit actual-controller-exit-code
const {readFileSync}=require('node:fs');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {join}=require('node:path');
const {fullAcceptance}=require('./test-support/zoo-full-acceptance.cjs');
try{
  const [reportPath,approvalPath,expectedCommit,exit]=process.argv.slice(2);
  const root=join(__dirname,'..');
  const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
  if(git('rev-parse','HEAD')!==expectedCommit||git('status','--porcelain')!=='')throw Error('Validator checkout must be clean and pinned');
  if(!/^\d+$/.test(exit??''))throw Error('Actual controller exit code required');
  const approvalBytes=readFileSync(approvalPath);
  const result=fullAcceptance(JSON.parse(readFileSync(reportPath,'utf8')),{approval:JSON.parse(approvalBytes),
    approvalDigest:createHash('sha256').update(approvalBytes).digest('hex'),expectedCommit,exitCode:Number(exit)});
  console.log(JSON.stringify(result,null,2));
  process.exitCode=result.decision==='PASSED'?0:1;
}catch(error){
  console.error(JSON.stringify({decision:'NOT ACCEPTED',failed:['external-validation-error']}));
  process.exitCode=2;
}
