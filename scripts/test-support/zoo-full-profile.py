"""Explicit operator approval gate. No approved manifest is shipped or generated."""
import hashlib
import json
import math
import re
from pathlib import Path

PHASES={"idle":300,"normal":600,"sustained":1800,"drain":600}
SEED="keo-zoo-perf-v1"
def sha(value): return isinstance(value,str) and re.fullmatch(r"[a-f0-9]{40}",value) is not None
def valid_profile(args):
    return (all(getattr(args,k)==v for k,v in PHASES.items()) and args.players==192 and args.normal_rate==.5
            and math.isfinite(args.rate) and 4<=args.rate<=5 and args.seed==SEED and args.faults is True)
def read_approval(args,root):
    if not valid_profile(args) or not sha(args.expected_commit):
        raise ValueError("exact full profile, faults and pinned commit required")
    if not args.approval_file:
        raise ValueError("independent approval file required")
    path=Path(args.approval_file).resolve(strict=True)
    if path.is_relative_to(root.resolve()) or not path.is_file() or path.stat().st_size>8192:
        raise ValueError("approval must be a separate external file")
    raw=path.read_bytes()
    approval=json.loads(raw)
    if (not isinstance(approval,dict) or approval.get("schema")!=1 or approval.get("authorized") is not True
        or approval.get("purpose")!="zoo-v2-full-duration-local" or approval.get("commit")!=args.expected_commit
        or approval.get("harnessCommit")!=args.expected_commit or approval.get("phases")!=PHASES
        or approval.get("players")!=192 or approval.get("normalRate")!=.5 or approval.get("rate")!=args.rate
        or approval.get("seed")!=SEED or approval.get("faults") is not True
        or not isinstance(approval.get("approvalRef"),str) or not approval["approvalRef"].strip()):
        raise ValueError("approval does not authorize this exact revision and profile")
    return {"sha256":hashlib.sha256(raw).hexdigest(),"approvalRef":approval["approvalRef"]}
