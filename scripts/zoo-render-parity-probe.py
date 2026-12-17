#!/usr/bin/env python3
"""Separate short rendering diagnostic; not a benchmark or acceptance mode."""
import asyncio
import importlib.util
import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace
sys.dont_write_bytecode=True
ROOT=Path(__file__).resolve().parent.parent
spec=importlib.util.spec_from_file_location("lean",ROOT/"scripts/zoo-perf-lean-probe.py")
lean=importlib.util.module_from_spec(spec)
spec.loader.exec_module(lean)

class CaptureProbe(lean.Probe):
    async def spawn(self,file,args,env,flags,role):
        if role=="bot":
            self.boot_count+=1
            env={**env,"HOME":"/tmp","KEO_RENDER_CAPTURE":str(self.args.out/("initial" if self.boot_count==1 else "restart")),
                 "KEO_RENDER_REVISION":self.report["commit"]}
            flags=[*flags,"--require",str(lean.SUPPORT/"zoo-render-parity-capture.cjs")]
        return await super().spawn(file,args,env,flags,role)

async def run(out,commit):
    args=SimpleNamespace(seed="keo-zoo-perf-v1",players=64,rate=4.5,normal_rate=1,idle=12,normal=20,sustained=30,drain=125,
                         expected_commit=commit,kernel_qualification=False,faults=False,out=out)
    p=CaptureProbe(args)
    p.boot_count=0
    out.mkdir(parents=True,exist_ok=True)
    evidence={"commit":commit,"decision":"DIAGNOSTIC ONLY","commands":[]}
    try:
        marker=(await p.fixture("seed",{"players":64}))["cutoverId"]
        await p.boot(marker)
        jobs=[p.schedule.request("battle") for _ in range(3)]
        for job in jobs:
            row=await p.dispatch(job)
            assert row.get("status")=="accepted" and row.get("pngBytes",0)>0,row
            evidence["commands"].append({"job":job,"result":row})
        p.bot_ready=False
        assert await p.reap(p.bot,stop=True)
        await p.boot(marker)
        for job in jobs:
            row=await p.dispatch(job)
            assert row.get("status")=="accepted" and row.get("pngBytes",0)>0,row
            evidence["commands"].append({"job":job,"result":row})
        p.bot_ready=False
        assert await p.reap(p.bot,stop=True)
        evidence["audit"]=await p.fixture("audit",{"schedule":list(p.scheduled.values()),"drop":True})
        assert evidence["audit"]["violations"]=={} and evidence["audit"]["receipts"]==3,evidence
        evidence["gracefulShutdown"]=True
    finally:
        if p.child and p.child.proc.returncode is None:
            await p.child.kill()
        (out/"replay.json").write_text(json.dumps(evidence,indent=2)+"\n")

if __name__=="__main__":
    asyncio.run(asyncio.wait_for(run(Path(sys.argv[1]).resolve(),sys.argv[2]),120))
