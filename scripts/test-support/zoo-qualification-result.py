"""Structured qualification results; never authorizes release."""
import math
import re

FAULTS=("attachmentFallback","canvasFallback","databaseUnavailableReply","timeoutReply",
        "retriedTransaction","uncertainCommitReplay","restartReplay")
PHASES=("fixture","cold","idle","normal","sustained","burst","drain","shutdown","audit")
def num(x): return type(x) in (int,float) and math.isfinite(x) and x>=0
def integer(x): return type(x) is int and 0<=x<=2**53-1
def digest(x): return isinstance(x,str) and re.fullmatch(r"[a-f0-9]{64}",x) is not None
def assess(r, args):
    failures=[]
    def require(ok,code,detail=None):
        if not ok:
            failures.append({"code":code,**({"detail":detail} if detail is not None else {})})
    phases=r.get("phases",{})
    for name in PHASES+(("faults",) if args.faults else ()):
        phase=phases.get(name,{})
        require(num(phase.get("seconds")) and phase["seconds"]>0 and integer(phase.get("samples")) and phase["samples"]>0
                and integer(phase.get("peakBytes")) and 0<phase["peakBytes"]<=r.get("peakBytes",0)
                and num(phase.get("serviceVcpu")),"phase-evidence:"+name)
    for name in ("idle","normal","sustained","drain"):
        require(num(phases.get(name,{}).get("seconds")) and phases[name]["seconds"]>=getattr(args,name),"phase-duration:"+name)
    for name,limit in (("idle",160000000),("normal",200000000),("sustained",250000000)):
        value=phases.get(name,{}).get("peakBytes")
        require(integer(value) and 0<value<limit,name+"-memory",value)
    peak=r.get("peakBytes")
    require(integer(peak) and 0<peak<300000000,"absolute-memory-limit",peak)
    cpu=phases.get("sustained",{}).get("serviceVcpu")
    require(num(cpu) and cpu<.06,"sustained-cpu",cpu)
    pngs=0
    for name,expected in (("cold",1),("normal",math.floor(args.normal*args.normal_rate)),
                          ("sustained",math.floor(args.sustained*args.rate)),("burst",24)):
        c=phases.get(name,{}).get("commands",{})
        require(c.get("attempted")==expected and c.get("completed")==expected and
                integer(c.get("accepted")) and integer(c.get("rejected")) and c["accepted"]+c["rejected"]==expected and
                integer(c.get("responded")) and integer(c.get("unrespondedCooldowns")) and
                c["responded"]+c["unrespondedCooldowns"]==expected and c["accepted"]<=c["responded"] and
                c.get("missing")==0 and c.get("failed")==0 and c.get("generatorOverload")==0,
                "command-reliability:"+name)
        require(num(c.get("p95Ms")) and c["p95Ms"]<2000,"response-p95:"+name)
        require(c.get("battleTextFallbacks")==0,"unintended-render-fallback:"+name,c.get("battleTextFallbacks"))
        if integer(c.get("battlePngs")): pngs+=c["battlePngs"]
    require(phases.get("cold",{}).get("commands",{}).get("battlePngs")==1,"cold-png")
    render=r.get("latest",{}).get("renders",{})
    require(pngs>0 and render.get("requested")==pngs and render.get("png")==pngs and render.get("fallback")==0
            and render.get("maxActive")==1,"native-render-workload",render)
    require(r.get("normalRenderDigestCount")==pngs and digest(r.get("normalRenderDigest")),"png-digest-evidence")
    # Exact parity for the approved repeated short qualification profile.
    if (args.seed,args.players,args.idle,args.normal,args.sustained,args.normal_rate,args.rate)==("keo-zoo-perf-v1",64,12,20,30,1,4.5):
        require(pngs==32,"expected-32-pngs",pngs)
        require(r.get("normalScheduleDigest")=="75865c78f2358170165a95fd8e8f9c68f6aabc5aed0800383579c9a33e4fc766","schedule-parity")
        require(r.get("integrity",{}).get("normalReceipts")==102,"normal-receipt-parity")
        require(r.get("integrity",{}).get("normalLedgerDigest")=="624bf48e09a9aaf42ab21ac5222c0a71746ecd715613fe013d81e73db7c4c272","normal-ledger-parity")
    a=r.get("integrity",{})
    require(a.get("violations")=={} and a.get("checkedPlayers")==args.players and a.get("fences")==32 and
            integer(a.get("receipts")) and a["receipts"]>0 and a.get("matchedReceipts")==a["receipts"] and
            a.get("missingExpectedReceipts")==0 and a.get("scheduledOperations")==r.get("scheduledOperations") and
            a.get("expectedReceipts")==r.get("expectedReceipts") and integer(a.get("expectedReceipts")) and
            0<a["expectedReceipts"]<=a["receipts"]<=a["scheduledOperations"] and digest(a.get("ledgerDigest")),"ledger-integrity",a)
    require(r.get("gracefulShutdown") is True and r.get("unexpectedExits")==0,"shutdown")
    drain=phases.get("drain",{}).get("application",{})
    if args.kernel_qualification:
        require(drain.get("collectors")==0 and drain.get("activePlayers")==0 and drain.get("unhandled")==0,"drain-state")
    if args.faults:
        for key in FAULTS:
            require(r.get("faults",{}).get("checks",{}).get(key) is True,"fault:"+key)
        require(r.get("controlledRestarts")==1,"controlled-restart")
    require(r.get("worktreeModified") is False and r.get("finalWorktreeModified") is False and
            r.get("commit")==r.get("harnessCommit")==r.get("finalCommit")==r.get("finalHarnessCommit") and
            r.get("harnessWorktreeModified") is False and r.get("finalHarnessWorktreeModified") is False,"revision-evidence")
    if args.kernel_qualification:
        e=r.get("kernelEvidence",{})
        roles=["seed","bot"]+(["bot"] if args.faults else [])+["audit"]
        rows=e.get("childLifecycle")
        require(all(e.get(k) is True for k in ("complete","isolationProtected","dedicatedAtStart","controllerIncluded","childrenVerified","finalScopeVerified"))
                and e.get("peakBytes")==peak and integer(e.get("initialPeakBytes")) and 0<e["initialPeakBytes"]<=peak
                and e.get("cpuMax")=="15000 100000" and e.get("memoryMax")=="536870912" and
                integer(e.get("scopeChecks")) and e["scopeChecks"]>0 and num(e.get("maxScopeGapMs")) and e["maxScopeGapMs"]<=2000,
                "kernel-scope")
        valid_cpu=integer(e.get("initialCpuUsec")) and integer(e.get("cpuUsec")) and e["cpuUsec"]>e["initialCpuUsec"]
        require(valid_cpu,"kernel-cpu-counter")
        previous=e.get("initialCpuUsec")
        for name in ("fixture","cold","idle","normal","sustained","burst","drain")+(("faults",) if args.faults else ())+("shutdown","audit"):
            phase=phases.get(name,{})
            start,end=phase.get("cpuStartUsec"),phase.get("cpuEndUsec")
            ok=valid_cpu and integer(previous) and integer(start) and integer(end) and previous<=start<=end<=e["cpuUsec"] and num(phase.get("seconds")) and phase["seconds"]>0 and num(phase.get("serviceVcpu")) and abs(phase["serviceVcpu"]-(end-start)/(phase["seconds"]*1e6))<=1e-6
            require(ok,"kernel-phase-cpu:"+name)
            previous=end
        require(e.get("registeredChildren")==len(roles)==e.get("reapedChildren") and isinstance(rows,list) and len(rows)==len(roles) and
                all(isinstance(row,dict) and row.get("role")==role and row.get("sequence")==i+1 and integer(row.get("pid")) and row["pid"]>0
                    and row.get("reaped") is True and row.get("exitCode")==0 and row.get("signal") is None
                    for i,(row,role) in enumerate(zip(rows,roles))),"kernel-child-lifecycle")
    require(not r.get("failure"),"harness-failure",r.get("failure"))
    return {"decision":"FAIL" if failures else "PASS","failures":failures}
