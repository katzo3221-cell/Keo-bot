"""Fail-closed private cgroup v2 qualification evidence."""
import os
import re
import time
from pathlib import Path

ROOT = Path("/sys/fs/cgroup")
MEMORY = 512 * 1024**2

def number(value):
    if not re.fullmatch(r"\d+", value):
        raise ValueError("invalid kernel counter")
    n = int(value)
    if n > 2**53-1:
        raise ValueError("kernel counter outside exact range")
    return n

def readonly_private_scope():
    status = Path("/proc/self/status").read_text()
    mount = [line for line in Path("/proc/self/mountinfo").read_text().splitlines()
             if line.split()[4] == str(ROOT) and " - cgroup2 " in line]
    return (Path("/proc/self/cgroup").read_text().strip() == "0::/" and len(mount)==1
            and "ro" in mount[0].split()[5].split(",")
            and re.search(r"^CapEff:\s+0+$",status,re.M) is not None
            and re.search(r"^NoNewPrivs:\s+1$",status,re.M) is not None)

class Scope:
    def __init__(self, reader=None, pid=None, clock=time.monotonic, protected=None):
        self.read = reader or (lambda k: (ROOT/k).read_text().strip())
        self.pid = pid or os.getpid()
        self.clock = clock
        self.last = None
        self.active = set()
        self.evidence = {"version":2,"dedicatedAtStart":False,"controllerIncluded":True,
                         "childrenVerified":False,"complete":False,"scopeChecks":0,
                         "maxScopeGapMs":0,"finalScopeVerified":False,
                         "isolationProtected":False,"registeredChildren":0,"reapedChildren":0,"childLifecycle":[]}
        if not (readonly_private_scope() if protected is None else protected):
            raise ValueError("private read-only cgroup, no capabilities and no-new-privileges required")
        cpu = self.read("cpu.max")
        q,p = map(number,cpu.split())
        if p<=0 or q*100!=15*p or number(self.read("memory.max"))!=MEMORY:
            raise ValueError("exact kernel limits required")
        if self.members()!={self.pid}:
            raise ValueError("scope must start with controller only")
        self.evidence.update(cpuMax=cpu,memoryMax=str(MEMORY),dedicatedAtStart=True,
                             isolationProtected=True,initialPeakBytes=number(self.read("memory.peak")))
        _,_,_=self.sample()
        self.evidence["initialCpuUsec"]=self.evidence["cpuUsec"]
        self.evidence["complete"]=True

    def members(self):
        return {number(x) for x in self.read("cgroup.procs").split()}

    def register(self,pid,role="bot"):
        if self.active or pid==self.pid or pid not in self.members():
            self.evidence["complete"]=False
            raise ValueError("unexpected or escaped child")
        self.active.add(pid)
        self.evidence["registeredChildren"]+=1
        self.evidence["childLifecycle"].append({"sequence":self.evidence["registeredChildren"],"pid":pid,"role":role,"reaped":False,"exitCode":None,"signal":None})
        self.evidence["childrenVerified"]=True
        self.sample()

    def unregister(self,pid,returncode=0):
        if pid not in self.active or pid in self.members():
            self.evidence["complete"]=False
            raise ValueError("child not reaped")
        self.active.remove(pid)
        row=self.evidence["childLifecycle"][-1]
        if row["pid"]!=pid or row["reaped"] or type(returncode) is not int:
            self.evidence["complete"]=False
            raise ValueError("invalid child lifecycle")
        row.update(reaped=True,exitCode=returncode if returncode>=0 else None,signal=None if returncode>=0 else -returncode)
        self.evidence["reapedChildren"]+=1
        if returncode!=0:
            self.evidence["complete"]=False
        self.sample()

    def sample(self):
        e=self.evidence
        try:
            stat=self.read("cgroup.stat")
            if self.read("cgroup.type")!="domain" or not re.search(r"^nr_descendants\s+0$",stat,re.M):
                raise ValueError("nested or invalid cgroup")
            if re.search(r"^nr_dying_descendants\s+[1-9]\d*$",stat,re.M):
                raise ValueError("dying nested cgroup")
            if self.read("cpu.max")!=e["cpuMax"] or self.read("memory.max")!=e["memoryMax"]:
                raise ValueError("resource limit changed")
            members=self.members()
            if self.pid not in members or not members<={self.pid}|self.active:
                raise ValueError("unexpected scope membership")
            for pid in self.active-members:
                try:
                    state=Path(f"/proc/{pid}/stat").read_text().rsplit(") ",1)[1].split()[0]
                    if state!="Z":
                        raise ValueError("live child escaped cgroup")
                except FileNotFoundError:
                    pass
            current=number(self.read("memory.current"))
            peak=number(self.read("memory.peak"))
            match=re.search(r"^usage_usec\s+(\d+)$",self.read("cpu.stat"),re.M)
            cpu=number(match[1] if match else "")
            if peak<=0 or peak<current or peak<e.get("peakBytes",e["initialPeakBytes"]) or cpu<e.get("cpuUsec",0):
                raise ValueError("kernel counter reset or inconsistent")
            now=self.clock()
            if self.last is not None:
                gap=(now-self.last)*1000
                e["maxScopeGapMs"]=max(e["maxScopeGapMs"],gap)
                if gap>2000:
                    raise ValueError("scope sampling gap")
            self.last=now
            e.update(peakBytes=peak,cpuUsec=cpu,scopeChecks=e["scopeChecks"]+1)
            return current,peak,cpu/1_000_000
        except Exception:
            e["complete"]=False
            raise

    def finish(self):
        if self.active or self.members()!={self.pid} or self.evidence["registeredChildren"]!=self.evidence["reapedChildren"]:
            self.evidence["complete"]=False
            raise ValueError("scope not drained")
        self.sample()
        self.evidence["finalScopeVerified"]=True
