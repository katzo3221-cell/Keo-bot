#!/usr/bin/env python3
"""Trusted host observer; run on disposable Linux Docker host, outside measured scope.
The dedicated parent is retained until AFTER the controller/container exits.
No approval is created and default mode only runs a short non-acceptance probe.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import secrets
import subprocess
import time
from types import SimpleNamespace

ROOT=Path(__file__).resolve().parent.parent
CG=Path("/sys/fs/cgroup")
def run(*args):
    return subprocess.check_output(args,text=True).strip()
def read(path,name):
    return (path/name).read_text().strip()
def fields(path,name):
    return {k:int(v) for k,v in (line.split() for line in read(path,name).splitlines())}
def counter(path,name):
    return int(read(path,name))
def git(*args):
    return run("git","-C",str(ROOT),*args)
def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image",required=True)
    parser.add_argument("--out",type=Path,required=True)
    parser.add_argument("--expected-commit",required=True)
    parser.add_argument("--uid",type=int,required=True)
    parser.add_argument("--gid",type=int,required=True)
    parser.add_argument("--full-acceptance",action="store_true")
    parser.add_argument("--approval-file",type=Path)
    parser.add_argument("--rate",type=float,default=4.5)
    args=parser.parse_args()
    if os.geteuid()!=0 or args.uid<=0 or args.gid<=0:
        parser.error("root observer and non-root measured user required")
    # Run git as the repository owner (sudo otherwise triggers dubious ownership).
    os.environ["GIT_CONFIG_COUNT"]="1"
    os.environ["GIT_CONFIG_KEY_0"]="safe.directory"
    os.environ["GIT_CONFIG_VALUE_0"]=str(ROOT)
    if git("rev-parse","HEAD")!=args.expected_commit or git("status","--porcelain"):
        parser.error("clean pinned checkout required")
    out=args.out.resolve()
    if out.is_relative_to(ROOT) or out.exists():
        parser.error("fresh external output directory required")
    if args.full_acceptance:
        spec=importlib.util.spec_from_file_location("profile",ROOT/"scripts/test-support/zoo-full-profile.py")
        profile=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(profile)
        profile.read_approval(SimpleNamespace(**profile.PHASES,players=192,normal_rate=.5,rate=args.rate,
            seed=profile.SEED,faults=True,expected_commit=args.expected_commit,approval_file=args.approval_file),ROOT)
        workload=["--full-acceptance","--approval-file","/approval.json","--idle","300","--normal","600","--sustained","1800","--drain","600","--players","192","--normal-rate",".5"]
    else:
        if args.approval_file: parser.error("approval only for full mode")
        if args.rate!=4.5: parser.error("fixed short qualification profile")
        workload=["--kernel-qualification","--replay-evidence","--idle","12","--normal","20","--sustained","30","--drain","125","--players","64","--normal-rate","1"]
    out.mkdir(parents=True)
    os.chown(out,args.uid,args.gid)
    nonce=secrets.token_hex(32)
    name="keoobserve"+nonce[:16]
    driver=run("docker","info","--format","{{.CgroupDriver}}")
    parent=None
    unit=None
    unit_file=None
    container=None
    wait=None
    e={"schema":1,"complete":False,"nonce":nonce,"commit":args.expected_commit,
       "bootId":Path("/proc/sys/kernel/random/boot_id").read_text().strip(),"scopeChecks":0,"maxGapMs":0}
    try:
        if driver=="systemd":
            unit=name+".slice"
            unit_file=Path("/run/systemd/system")/unit
            unit_file.write_text("[Unit]\nDescription=Keo isolated qualification scope\n[Slice]\nCPUAccounting=yes\nMemoryAccounting=yes\n")
            run("systemctl","daemon-reload")
            run("systemctl","start",unit)
            parent=CG/run("systemctl","show","--property=ControlGroup","--value",unit).lstrip("/")
            parent_arg=unit
        elif driver=="cgroupfs":
            parent=CG/name
            parent.mkdir()
            (parent/"cgroup.subtree_control").write_text("+cpu +memory")
            parent_arg="/"+name
        else:
            raise RuntimeError("unsupported Docker cgroup driver")
        relative="/"+str(parent.relative_to(CG))
        own=Path("/proc/self/cgroup").read_text().strip().removeprefix("0::")
        if own==relative or own.startswith(relative+"/"): raise RuntimeError("observer inside measured scope")
        if read(parent,"cgroup.procs") or fields(parent,"cgroup.events")["populated"]!=0 or fields(parent,"cgroup.stat")["nr_descendants"]!=0:
            raise RuntimeError("parent is not empty")
        if fields(parent,"cgroup.stat")["nr_dying_descendants"]!=0: raise RuntimeError("dying parent descendants")
        parent_inode=parent.stat().st_ino
        initial_peak=counter(parent,"memory.peak")
        initial_cpu=fields(parent,"cpu.stat")["usage_usec"]
        parent_limits=(read(parent,"cpu.max"),read(parent,"memory.max"))
        e.update(observerOutside=True,parentInode=parent_inode,initialPeakBytes=initial_peak,initialCpuUsec=initial_cpu,
                 observedPeakBytes=initial_peak,observedCpuUsec=initial_cpu)
        if initial_peak!=0: raise RuntimeError("fresh parent peak must start at zero")
        options=["docker","create","--name",name,"--network","host","--cgroupns","private","--cgroup-parent",parent_arg,
            "--cpus=.15","--memory=512m","--memory-swap=512m","--cap-drop","ALL","--security-opt","no-new-privileges",
            "--user",f"{args.uid}:{args.gid}","-e","HOME=/tmp","-e","GIT_OPTIONAL_LOCKS=0","-e","KEO_PERF_OBSERVER_NONCE="+nonce,
            "-v",f"{ROOT}:/app:ro","-v",f"{out}:/results","-w","/app"]
        if args.full_acceptance: options+=["-v",f"{args.approval_file.resolve()}:/approval.json:ro"]
        container=run(*options,args.image,"python3","-B","scripts/zoo-perf-lean-probe.py",*workload,
                      "--expected-commit",args.expected_commit,"--rate",str(args.rate),"--faults","--out","/results")
        child=parent/("docker-"+container+".scope" if driver=="systemd" else container)
        e.update(containerId=container,cgroupDriver=driver,parentPath=relative,childPath="/"+str(child.relative_to(CG)))
        e["observerStartMonotonic"]=time.monotonic()
        run("docker","start",container)
        controller_pid=int(run("docker","inspect","--format","{{.State.Pid}}",container))
        if controller_pid<=0 or Path(f"/proc/{controller_pid}/cgroup").read_text().strip()!="0::/"+str(child.relative_to(CG)):
            raise RuntimeError("controller PID not in exact observed child scope")
        e.update(controllerHostPid=controller_pid,controllerMembershipVerified=True)
        wait=subprocess.Popen(["docker","wait",container],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        last=None
        child_inode=None
        deadline=time.monotonic()+(4200 if args.full_acceptance else 650)
        def sample():
            nonlocal last,child_inode
            now=time.monotonic()
            if last is not None:
                e["maxGapMs"]=max(e["maxGapMs"],(now-last)*1000)
                if e["maxGapMs"]>2000: raise RuntimeError("outer observer sampling gap")
            last=now
            if parent.stat().st_ino!=parent_inode or read(parent,"cgroup.procs") or (read(parent,"cpu.max"),read(parent,"memory.max"))!=parent_limits:
                raise RuntimeError("parent identity/membership/limits changed")
            dirs=[q for q in parent.iterdir() if q.is_dir()]
            if any(q!=child for q in dirs): raise RuntimeError("foreign child cgroup")
            stat=fields(parent,"cgroup.stat")
            populated=fields(parent,"cgroup.events")["populated"]
            e.update(lastPopulated=populated,lastMembers=len(read(parent,"cgroup.procs").split()),
                     lastDescendants=stat["nr_descendants"],lastDyingDescendants=stat["nr_dying_descendants"])
            if stat["nr_descendants"]>1 or stat["nr_dying_descendants"]>1 or (stat["nr_dying_descendants"] and (populated or dirs or child_inode is None)):
                raise RuntimeError("unexpected live or retired scope")
            if child in dirs:
                try:
                    inode=child.stat().st_ino
                    limits=(read(child,"cpu.max"),read(child,"memory.max"))
                    if limits!=("15000 100000","536870912") or fields(child,"cgroup.stat")["nr_descendants"]!=0:
                        raise RuntimeError("child limits or descendants invalid")
                    if child_inode is not None and inode!=child_inode: raise RuntimeError("child identity changed")
                    child_inode=inode
                    e.update(childInode=inode,childVerified=True,cpuMax=limits[0],memoryMax=limits[1])
                except FileNotFoundError:
                    if fields(parent,"cgroup.events")["populated"]!=0: raise
            elif fields(parent,"cgroup.events")["populated"]!=0:
                raise RuntimeError("unexpected populated parent")
            peak=counter(parent,"memory.peak")
            cpu=fields(parent,"cpu.stat")["usage_usec"]
            if peak<e["observedPeakBytes"] or cpu<e["observedCpuUsec"]:
                raise RuntimeError("outer counters reset")
            e.update(observedPeakBytes=peak,observedCpuUsec=cpu,scopeChecks=e["scopeChecks"]+1)
        while wait.poll() is None:
            sample()
            if time.monotonic()>deadline: raise RuntimeError("controller timed out")
            time.sleep(.1)
        stdout,stderr=wait.communicate()
        if wait.returncode!=0 or not stdout.strip().isdigit(): raise RuntimeError("docker wait failed")
        exit_code=int(stdout.strip())
        state=json.loads(run("docker","inspect","--format","{{json .State}}",container))
        if state["Running"] or state["Pid"]!=0 or state["ExitCode"]!=exit_code: raise RuntimeError("exit status inconsistent")
        e.update(controllerExited=True,exitCode=exit_code)
        # Keep parent alive while Docker removes the exited child's cgroup.
        sample()
        logs=subprocess.run(["docker","logs",container],capture_output=True,text=True)
        (out/"controller.log").write_text(logs.stdout+logs.stderr)
        run("docker","rm",container)
        container=None
        # Docker commands above are external; no process may remain in scope.
        cleanup_deadline=time.monotonic()+30
        while True:
            sample()
            stat=fields(parent,"cgroup.stat")
            # Linux may retain the removed cgroup object while its charged pages
            # or RCU references drain. A dying descendant is not a live group.
            # Require no live directory, no processes, no populated subtree and
            # at most the one previously observed, now-removed child object.
            if fields(parent,"cgroup.events")["populated"]==0 and not read(parent,"cgroup.procs") and stat["nr_descendants"]==0 and not child.exists() and not any(q.is_dir() for q in parent.iterdir()) and stat["nr_dying_descendants"] in (0,1):
                break
            if time.monotonic()>cleanup_deadline: raise RuntimeError("scope not empty after controller exit")
            time.sleep(.1)
        report_bytes=(out/"report.json").read_bytes()
        r=json.loads(report_bytes)
        scope=r.get("exitScope",{})
        if (scope.get("nonce")!=nonce or scope.get("inode")!=child_inode or scope.get("bootId")!=e["bootId"] or
            child_inode is None or r.get("commit")!=args.expected_commit):
            raise RuntimeError("report not bound to observed scope")
        e.update(finalParentInode=parent.stat().st_ino,finalPeakBytes=counter(parent,"memory.peak"),
            finalCpuUsec=fields(parent,"cpu.stat")["usage_usec"],finalPopulated=fields(parent,"cgroup.events")["populated"],
            finalMembers=len(read(parent,"cgroup.procs").split()),finalDescendants=stat["nr_descendants"],
            finalDyingDescendants=stat["nr_dying_descendants"],finalChildAbsent=True,finalLiveDirectories=0,
            retiredChildOnly=True,reportSha256=hashlib.sha256(report_bytes).hexdigest(),
            observerEndMonotonic=time.monotonic(),complete=True)
        print("EXIT_EVIDENCE",json.dumps(e),flush=True)
        return 0 if exit_code==(0 if args.full_acceptance else 1) else 2
    except Exception as error:
        e.update(complete=False,error=str(error))
        print("EXIT_OBSERVER_FAILED",str(error),flush=True)
        return 2
    finally:
        (out/"observer.json").write_text(json.dumps(e,indent=2)+"\n")
        if container: subprocess.run(["docker","rm","-f",container],check=False)
        if wait and wait.poll() is None: wait.terminate()
        if unit:
            subprocess.run(["systemctl","stop",unit],check=False)
            unit_file.unlink(missing_ok=True)
            subprocess.run(["systemctl","daemon-reload"],check=False)
        elif parent:
            try: parent.rmdir()
            except OSError: pass

if __name__=="__main__":
    raise SystemExit(main())
