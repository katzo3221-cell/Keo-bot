#!/usr/bin/env python3
"""Local-only lightweight measurement controller. Full mode requires a separate
exact-revision approval; all reports remain NOT ACCEPTED until external review.
No production or hosted database options are exposed.
"""
import argparse
import importlib.util
import sys
sys.dont_write_bytecode = True
import asyncio
import hashlib
import json
import math
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import time

ROOT = Path(__file__).resolve().parent.parent
SUPPORT = ROOT / "scripts/test-support"
COMMANDS = {
    "hunt": (35, ["khunt"], "hunt"),
    "zoo": (15, ["kzoo", "kcollection"], None),
    "gear": (10, ["kinv", "kequip 011"], None),
    "account": (10, ["kbal", "kprofile"], None),
    "battle": (20, ["kbattle solo easy"], "battle-pve"),
    "animal": (5, ["kanimal ant"], None),
    "team": (5, ["kteam", "kformation", "kteam set ant bee snail"], None),
}
PAGE = os.sysconf("SC_PAGE_SIZE")
TICK = os.sysconf("SC_CLK_TCK")
LIMIT = 300_000_000
SCOPE_SPEC = importlib.util.spec_from_file_location("zoo_kernel_qualification", SUPPORT / "zoo-kernel-qualification.py")
SCOPE_MODULE = importlib.util.module_from_spec(SCOPE_SPEC)
SCOPE_SPEC.loader.exec_module(SCOPE_MODULE)
RESULT_SPEC=importlib.util.spec_from_file_location("zoo_qualification_result",SUPPORT/"zoo-qualification-result.py")
RESULT_MODULE=importlib.util.module_from_spec(RESULT_SPEC)
RESULT_SPEC.loader.exec_module(RESULT_MODULE)
FULL_SPEC=importlib.util.spec_from_file_location('zoo_full_profile',SUPPORT/'zoo-full-profile.py')
FULL_MODULE=importlib.util.module_from_spec(FULL_SPEC)
FULL_SPEC.loader.exec_module(FULL_MODULE)


def encode(packet):
    return (json.dumps(packet, ensure_ascii=False, separators=(",", ":")) + "\n").encode()


def roster(index):
    return f"910000000000{index:07d}"


class Schedule:
    def __init__(self, seed, players):
        self.state = int.from_bytes(hashlib.sha256(seed.encode()).digest()[:4], "little")
        self.players = players
        self.sequence = 0
        self.digest = hashlib.sha256()

    def rand(self):
        self.state = (1664525 * self.state + 1013904223) & 0xffffffff
        return self.state / 2**32

    def kind(self):
        roll = self.rand() * 100
        for key, (weight, _, _) in COMMANDS.items():
            roll -= weight
            if roll < 0:
                return key
        return "hunt"

    def request(self, kind, actor=None):
        _, variants, operation = COMMANDS[kind]
        self.sequence += 1
        ident = f"perf-{self.sequence:07d}"
        content = variants[int(self.rand() * len(variants))]
        operation = operation or ("equip" if content.startswith("kequip ") else
                                  "battle-team" if content.startswith("kteam set ") else None)
        actor = actor or roster(self.sequence % max(self.players - 24, 1))
        self.digest.update(encode([ident, actor, kind, content, operation]))
        return {"id": ident, "actor": actor, "kind": kind, "content": content,
                "operation": operation}


def process_group(pid, descendants=True):
    try:
        row = Path(f"/proc/{pid}/stat").read_text()
        fields = row[row.rfind(") ") + 2:].split()
        cpu = (int(fields[11]) + int(fields[12])) / TICK
        rss = max(0, int(fields[21])) * PAGE
        if descendants:
            children = Path(f"/proc/{pid}/task/{pid}/children").read_text().split()
            for child in children:
                extra_cpu, extra_rss = process_group(int(child))
                cpu += extra_cpu
                rss += extra_rss
        return cpu, rss
    except (FileNotFoundError, ProcessLookupError):
        return 0, 0


class AuditFailure(RuntimeError):
    """Messages are fixed diagnostic codes, never server or player data."""


def fixture_error(response):
    code = response.get("error")
    stage = response.get("stage")
    allowed = {"ipc-truncated-frame", "ipc-invalid-frame", "ipc-connection-lost", "child-exit",
               "fixture-check-failed", "audit-ack-invalid", "audit-ack-lost", "EACCES", "ENOENT",
               "ENOSPC", "EROFS", "EPIPE", "ERR_IPC_CHANNEL_CLOSED", "ERR_ASSERTION"}
    label = code if isinstance(code, str) and code in allowed else (
        f"mongo-{code}" if type(code) is int else "fixture-response")
    return AuditFailure(f"{stage}-{label}" if stage in ("connect","ready","seed","audit","evidence","cleanup") else label)


def verify_audit(packet, response, players):
    result = response.get("result")
    raw = Path(packet["evidencePath"]).read_bytes()
    if hashlib.sha256(raw).hexdigest() != response.get("digest") or json.loads(raw) != result:
        raise AuditFailure("audit-storage-mismatch")
    schedule = packet["schedule"]
    accepted = sorted([row["id"], row["actor"], row["kind"]] for row in schedule if row["accepted"])
    normal = set(packet["normalOperationIds"])
    counts = {"scheduledOperations": len(schedule), "expectedReceipts": len(accepted),
              "matchedReceipts": len(accepted), "receipts": len(accepted), "missingExpectedReceipts": 0,
              "checkedPlayers": players, "fences": 32, "battles": sum(r[2] == "battle-pve" for r in accepted),
              "normalReceipts": sum(r[0] in normal for r in accepted)}
    if len({r[0] for r in accepted}) != len(accepted) or not isinstance(result, dict) or result.get("violations") != {} or any(
        type(result.get(k)) is not int or result[k] != v for k, v in counts.items()
    ) or not all(re.fullmatch("[0-9a-f]{64}", str(result.get(k))) for k in ("ledgerDigest", "normalLedgerDigest")):
        raise AuditFailure("audit-integrity-incomplete")
    if "proofOperationIds" in packet:
        rows = result.get("receiptIdentities")
        proofs = result.get("proofReceipts")
        if not isinstance(rows, list) or sorted(rows) != accepted or not isinstance(proofs, list) or sorted(
            p["id"] for p in proofs) != sorted(packet["proofOperationIds"]):
            raise AuditFailure("audit-identities-incomplete")
        for proof in proofs:
            if [proof["id"], proof.get("actor"), proof.get("kind")] not in accepted or not re.fullmatch(
                "[0-9a-f]{64}", str(proof.get("resultDigest"))):
                raise AuditFailure("audit-proof-incomplete")
            if proof["kind"] == "battle-pve" and (not proof.get("input") or
                hashlib.sha256(encode(proof["input"])[:-1]).hexdigest() != proof.get("inputDigest") or
                not re.fullmatch("[0-9a-f]{64}", str(proof.get("outcomeDigest")))):
                raise AuditFailure("audit-replay-incomplete")


class Child:
    def __init__(self, proc, reader, writer):
        self.proc, self.reader, self.writer = proc, reader, writer
        self.inbox = asyncio.Queue()
        self.pending = {}
        self.serial = 0
        self.pump = asyncio.create_task(self.read())

    @classmethod
    async def start(cls, file, args, env, flags, register=None, unregister=None):
        parent, child = socket.socketpair()
        try:
            proc = await asyncio.create_subprocess_exec(
                "node", *flags, str(file), *args, cwd=ROOT,
                env={**env, "NODE_CHANNEL_FD": str(child.fileno()),
                     "NODE_CHANNEL_SERIALIZATION_MODE": "json"},
                pass_fds=(child.fileno(),), stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            reader, writer = await asyncio.open_connection(sock=parent, limit=1_048_576)
            if register:
                register(proc.pid)
            return cls(proc, reader, writer)
        except BaseException:
            parent.close()
            if "proc" in locals() and proc.returncode is None:
                proc.kill()
                await proc.wait()
            if unregister and "proc" in locals():
                unregister(proc.pid, proc.returncode)
            raise
        finally:
            child.close()

    async def read(self):
        terminal = "child-exit"
        try:
            while line := await self.reader.readline():
                if not line.endswith(b"\n"):
                    terminal = "ipc-truncated-frame"
                    break
                packet = json.loads(line)
                if not isinstance(packet, dict):
                    raise ValueError()
                future = self.pending.get(packet.get("request"))
                if future is not None and not future.done():
                    future.set_result(packet.get("result", {"error": packet.get("error", "ipc-error")}))
                elif "request" not in packet:
                    await self.inbox.put(packet)
        except (ValueError, UnicodeError):
            terminal = "ipc-invalid-frame"
        except OSError:
            terminal = "ipc-connection-lost"
        finally:
            for future in self.pending.values():
                if not future.done():
                    future.set_result({"error": "bot-exit"})
            await self.inbox.put({"error": terminal})

    def send(self, packet):
        self.writer.write(encode(packet))

    async def receive(self, timeout=20):
        return await asyncio.wait_for(self.inbox.get(), timeout)

    async def call(self, kind, data=None):
        self.serial += 1
        serial = self.serial
        future = asyncio.get_running_loop().create_future()
        self.pending[serial] = future
        try:
            self.send({"request": serial, "type": kind, **(data or {})})
            await self.writer.drain()
            return await asyncio.wait_for(future, 20)
        except (TimeoutError, ConnectionError, BrokenPipeError):
            return {"error": "ipc-timeout-or-send"}
        finally:
            self.pending.pop(serial, None)

    async def close(self, stop=False):
        if self.proc.returncode is None:
            try:
                if stop:
                    self.send({"type": "stop"})
                    await self.writer.drain()
                await asyncio.wait_for(self.proc.wait(), 18 if stop else 60)
            except (TimeoutError, ConnectionError, BrokenPipeError):
                if self.proc.returncode is None:
                    self.proc.kill()
                await self.proc.wait()
        self.writer.close()
        try:
            await self.writer.wait_closed()
        except (ConnectionError, BrokenPipeError):
            pass
        await asyncio.gather(self.pump, return_exceptions=True)
        return self.proc.returncode == 0

    async def kill(self):
        if self.proc.returncode is None:
            self.proc.kill()
        await self.close()


def summary(rows):
    latencies = sorted(row["wallMs"] for row in rows)
    def percentile(p):
        return round(latencies[math.ceil(len(latencies) * p) - 1], 2) if latencies else None
    def count(predicate):
        return sum(bool(predicate(row)) for row in rows)
    return {
        "attempted": len(rows),
        "accepted": count(lambda r: r.get("status") == "accepted"),
        "rejected": count(lambda r: r.get("status") and r["status"] not in ("accepted", "failed")),
        "cooldowns": count(lambda r: "cooldown" in (r.get("status") or "")),
        "playerBusy": count(lambda r: r.get("status") == "player-busy"),
        "completed": count(lambda r: r["completed"]),
        "responded": count(lambda r: r.get("firstMs") is not None),
        "unrespondedCooldowns": count(lambda r: r.get("firstMs") is None and r.get("status") == "cooldown"),
        "missing": count(lambda r: not r["completed"] or (
            r.get("firstMs") is None and r.get("status") not in ("cooldown", "generator-overload"))),
        "generatorOverload": count(lambda r: r.get("status") == "generator-overload"),
        "failed": count(lambda r: r.get("error") or r.get("status") == "failed"),
        "battlePngs": count(lambda r: r.get("pngBytes")),
        "battleTextFallbacks": count(lambda r: r["kind"] == "battle" and
            r.get("firstMs") is not None and r.get("status") == "accepted" and not r.get("pngBytes")),
        "p50Ms": percentile(.5), "p95Ms": percentile(.95), "p99Ms": percentile(.99),
    }


class Probe:
    def __init__(self, args):
        self.args = args
        self.full = getattr(args,"full_acceptance",False)
        self.replay_proof = self.full or getattr(args,"replay_evidence",False)
        self.approval = FULL_MODULE.read_approval(args,ROOT) if self.full else None
        self.cold_job = None
        self.proof_ids = []
        self.command_evidence = {}
        self.observed_exit = self.full or (args.kernel_qualification and self.replay_proof)
        self.observer_nonce = os.environ.get("KEO_PERF_OBSERVER_NONCE")
        if self.observed_exit and (not self.observer_nonce or len(self.observer_nonce)!=64 or any(c not in "0123456789abcdef" for c in self.observer_nonce)):
            raise ValueError("external retained-scope observer required")
        self.schedule = Schedule(args.seed, args.players)
        self.scheduled = {}
        self.child = None
        self.bot = None
        self.bot_ready = False
        self.phase = None
        self.aborted = False
        self.closed_cpu = 0
        self.last_child_cpu = 0
        self.last_class = None
        self.inflight = set()
        self.scope = None
        self.spawning = False
        self.last_battle = None
        self.pngs = {}
        self.normal_operation_ids=[]
        database = "zoo_perf_" + secrets.token_hex(6)
        self.uri = f"mongodb://127.0.0.1:27029/{database}?replicaSet=rsZooPerfLoad&directConnection=true"
        self.env = {"PATH": os.environ["PATH"], "LANG": "C.UTF-8", "KEO_PERF_MODE": "kernel" if args.kernel_qualification else "local",
                    "KEO_PERF_DATABASE": database, "KEO_PERF_PROFILE": "0",
                    "KEO_PERF_SEED": args.seed, "KEO_PERF_APP": str(ROOT)}
        if self.replay_proof:
            self.env["KEO_PERF_REPLAY_EVIDENCE"]="1"
        if args.kernel_qualification:
            # Numeric UID has no passwd entry. Keep a real home for native font discovery.
            self.env["HOME"]="/tmp"
        git = lambda *argv: subprocess.check_output(["git", "-C", str(ROOT), *argv], text=True).strip()
        self.report = {
            "commit": git("rev-parse", "HEAD"), "worktreeModified": bool(git("status", "--porcelain")),
            "mode": "kernel" if args.kernel_qualification else "local",
            "controller": "python-stdlib-full-acceptance" if self.full else "python-stdlib-qualification" if args.kernel_qualification else "python-stdlib-diagnostic",
            "kernelEnforced": args.kernel_qualification, "unexpectedExits": 0, "controlledRestarts": 0,
            "faults": {},
            "seed": args.seed, "players": args.players,
            "targetRates": {"normal": args.normal_rate, "sustained": args.rate},
            "weights": {k: v[0] for k, v in COMMANDS.items()},
            "phasesRequested": {k: getattr(args, k) for k in ("idle", "normal", "sustained", "drain")},
            "botRuntime": {"env": {"MALLOC_ARENA_MAX": "2"},
                           "args": ["--max-old-space-size=128", "--max-semi-space-size=2"]},
            "phases": {}, "peakBytes": 0, "peakControllerRssBytes": 0, "peakBotRssBytes": 0,
            "manualAcceptance": {"trading": "SKIPPED", "quiz": "SKIPPED"},
            "acceptance": {"decision": "NOT ACCEPTED", "failed": [
                "exact-kernel-peak-required", "diagnostic-lean-controller", "short-or-nonstandard-run",
                "sustained-workload-count"]},
        }
        self.report.update(harnessCommit=self.report["commit"], harnessWorktreeModified=self.report["worktreeModified"])
        if self.full:
            if not args.kernel_qualification: raise ValueError("protected kernel scope required")
            if args.out.resolve().is_relative_to(ROOT) or (args.out/"report.json").exists():
                raise ValueError("fresh report directory outside the checkout required")
            self.report.update(approval=self.approval,measurementComplete=False)
        if self.report["worktreeModified"] or (args.expected_commit and self.report["commit"] != args.expected_commit):
            raise ValueError("clean pinned checkout required")
        if args.kernel_qualification:
            self.scope = SCOPE_MODULE.Scope()
            self.report.update(kernelEvidence=self.scope.evidence, kernelCpu=self.scope.evidence["cpuMax"],
                               kernelMemoryBytes=512*1024**2)
            if self.observed_exit:
                self.report["exitScope"]={"nonce":self.observer_nonce,"inode":os.stat("/sys/fs/cgroup").st_ino,
                                          "bootId":Path("/proc/sys/kernel/random/boot_id").read_text().strip()}

    def sample(self):
        bot_cpu, bot_rss = process_group(self.child.proc.pid) if self.child else (0, 0)
        controller_cpu, controller_rss = process_group(os.getpid(), False)
        self.last_child_cpu = max(self.last_child_cpu, bot_cpu)
        cpu = self.closed_cpu + self.last_child_cpu + controller_cpu
        total = bot_rss + controller_rss
        observed = total
        if self.scope:
            total, observed, cpu = self.scope.sample()
        r = self.report
        for key, value in (("peakBytes", observed), ("peakControllerRssBytes", controller_rss),
                           ("peakBotRssBytes", bot_rss)):
            r[key] = max(r[key], value)
        if observed >= LIMIT:
            self.aborted = True
            r["failure"] = "absolute-memory-limit"
        if self.phase:
            _, row, values = self.phase
            for key, value in (("peakBytes", total), ("peakControllerRssBytes", controller_rss),
                               ("peakBotRssBytes", bot_rss)):
                row[key] = max(row[key], value)
            values.append(total)
        if not self.scope and self.bot_ready and self.bot and self.bot is self.child and self.bot.proc.returncode is None:
            klass = 4 if total >= 280_000_000 else 3 if total >= 260_000_000 else 2 if total >= 250_000_000 else 1 if total >= 230_000_000 else 0
            if klass != self.last_class:
                self.last_class = klass
                try:
                    self.bot.send({"type": "memory", "bytes": total})
                except (ConnectionError, BrokenPipeError):
                    self.aborted = True
                    self.report["failure"] = "memory-pressure-ipc-failed"
        return cpu

    async def monitor(self):
        try:
            while True:
                if not self.spawning:
                    self.sample()
                await asyncio.sleep(.020)
        except Exception:
            self.aborted = True
            self.report["failure"] = "resource-accounting-failed"
            raise

    def begin(self, name):
        cpu = self.sample()
        row = {"peakBytes": 0, "peakBotRssBytes": 0, "peakControllerRssBytes": 0}
        self.phase = ((name, time.monotonic(), cpu), row, [])
        self.sample()

    def end(self, rows=None):
        cpu = self.sample()
        (name, started, initial_cpu), row, values = self.phase
        ended=time.monotonic()
        seconds = ended - started
        row.update(seconds=seconds, serviceVcpu=(cpu-initial_cpu)/max(seconds,.001),
                   averageBytes=round(sum(values)/len(values)), samples=len(values),
                   p95Bytes=sorted(values)[math.ceil(len(values)*.95)-1])
        if self.scope:
            row.update(cpuStartUsec=round(initial_cpu*1_000_000),cpuEndUsec=round(cpu*1_000_000))
        if self.observed_exit:
            row.update(startedMonotonic=started,endedMonotonic=ended)
        if rows is not None:
            row["commands"] = summary(rows)
            row["byKind"] = {key: summary([r for r in rows if r["kind"] == key])
                             for key in dict.fromkeys(r["kind"] for r in rows)}
        self.report["phases"][name] = row
        self.phase = None
        return row

    def watch(self, child):
        self.closed_cpu += self.last_child_cpu
        self.last_child_cpu = 0
        self.child = child
        self.last_class = None

    async def spawn(self, file, args, env, flags, role):
        self.spawning = True
        try:
            child = await Child.start(file, args, env, flags, (lambda pid:self.scope.register(pid,role)) if self.scope else None, self.unregister)
            self.watch(child)
            try:
                self.sample()
            except BaseException:
                await child.kill()
                self.unregister(child.proc.pid, child.proc.returncode)
                raise
            return child
        finally:
            self.spawning = False

    def unregister(self, pid, code):
        if self.scope and pid in self.scope.active:
            self.scope.unregister(pid, code)

    async def reap(self, child, stop=False):
        result = await child.close(stop=stop)
        self.unregister(child.proc.pid, child.proc.returncode)
        return result

    async def fixture(self, action, packet):
        child = await self.spawn(SUPPORT / "zoo-perf-fixture.cjs", [action], self.env,
                                  ["--max-old-space-size=128", "--max-semi-space-size=8"], action)
        try:
            ready = await child.receive()
            if not ready.get("ready"):
                raise fixture_error(ready)
            if action == "audit":
                packet["evidencePath"] = str((self.args.out / "audit-integrity.json").resolve())
            child.send(packet)
            await child.writer.drain()
            result = await child.receive(60)
            if "result" not in result:
                raise fixture_error(result)
            if action == "audit":
                verify_audit(packet, result, self.args.players)
                child.send({"auditStored": result["digest"]})
                await child.writer.drain()
            if not await self.reap(child):
                detail = await child.receive()
                raise fixture_error(detail) if detail.get("stage") else AuditFailure("fixture-nonzero-exit")
            return result["result"]
        except BaseException as error:
            self.report.setdefault("failure", str(error) if isinstance(error, AuditFailure) else
                                   f"fixture-{action}-{type(error).__name__}")
            raise
        finally:
            try:
                await child.kill()
            finally:
                self.unregister(child.proc.pid, child.proc.returncode)

    async def boot(self, marker):
        env = {**self.env, "PORT": "0", "DISCORD_TOKEN": "isolated-zoo-performance",
               "MONGO_URI": self.uri, "ZOO_V2_ENABLED": "1", "ZOO_V2_FINAL": "0",
               "ZOO_V2_RANKED": "0", "ZOO_V2_BOSS": "0", "ZOO_V2_TOURNAMENT": "0",
               "ZOO_CUTOVER_ID": marker, "MALLOC_ARENA_MAX": "2"}
        self.bot = await self.spawn(ROOT / "index.js", [], env,
                                    ["--require", str(SUPPORT / "zoo-perf-worker.cjs"),
                                     "--max-old-space-size=128", "--max-semi-space-size=2"], "bot")
        ready = await self.bot.receive()
        if ready.get("phase") != "ready":
            raise RuntimeError("bot-startup-failed")
        self.bot_ready = True
        return ready

    async def dispatch(self, job, overloaded=False):
        start = time.monotonic()
        row = {"status": "generator-overload"} if overloaded else await self.bot.call("command", job)
        row["completed"] = "latencyMs" in row or row.get("status") == "generator-overload"
        key = "zoo:" + job["id"]
        if job["operation"] and row.get("status") != "generator-overload":
            accepted = row.get("status") == "accepted" and row.get("firstMs") is not None
            self.scheduled[key] = {"id": key, "actor": job["actor"], "kind": job["operation"],
                "accepted": accepted or self.scheduled.get(key, {}).get("accepted", False)}
        if self.replay_proof and self.phase and self.phase[0][0] in ("cold","normal","sustained","burst"):
            if job["id"] in self.command_evidence: raise RuntimeError("duplicate normal dispatch")
            self.command_evidence[job["id"]]=[self.phase[0][0],job["id"],job["actor"],job["kind"],job["operation"],
                row.get("status"),row["completed"],row.get("firstMs") is not None,bool(row.get("pngBytes"))]
        if row.get("pngDigest") and not job.get("fault"):
            self.pngs[job["id"]]=row["pngDigest"]
        if job["kind"] == "battle" and row.get("status") == "accepted" and row.get("firstMs") is not None and not job.get("fault"):
            self.last_battle = job.copy()
        return {**row, "kind": job["kind"], "wallMs": (time.monotonic()-start)*1000}

    async def workload(self, seconds, rate):
        rows = []
        start = time.monotonic()
        async def collect(job):
            rows.append(await self.dispatch(job))
        for i in range(math.floor(seconds*rate)):
            if self.aborted:
                break
            due = start + (i + self.schedule.rand()*.75)/rate
            await asyncio.sleep(max(0, due-time.monotonic()))
            if self.aborted:
                break
            job = self.schedule.request(self.schedule.kind())
            if len(self.inflight) >= 24:
                rows.append(await self.dispatch(job, True))
            else:
                task = asyncio.create_task(collect(job))
                self.inflight.add(task)
                task.add_done_callback(self.inflight.discard)
        if self.inflight:
            await asyncio.gather(*list(self.inflight))
        await asyncio.sleep(max(0, start+seconds-time.monotonic()) if not self.aborted else 0)
        return rows

    async def rest(self, seconds):
        until = time.monotonic()+seconds
        samples = []
        while not self.aborted:
            snapshot = await self.bot.call("sample")
            if "heap" not in snapshot:
                raise RuntimeError("missing-sample")
            samples.append(snapshot["heap"])
            if time.monotonic() >= until:
                break
            await asyncio.sleep(max(0, min(5, until-time.monotonic())))
            if time.monotonic() >= until:
                break
        return samples

    async def faults(self, marker):
        if not self.last_battle:
            raise RuntimeError("missing battle replay fixture")
        self.begin("faults")
        r=self.report["faults"]
        prior=(self.cold_job if self.replay_proof else self.last_battle).copy()
        if self.replay_proof:
            r["replayJob"]=prior.copy()
            r["originalReplay"]=self.report["firstBattle"]
            self.proof_ids=["zoo:"+prior["id"]]
        before=await self.bot.call("sample")
        if self.replay_proof: r["beforeFaults"]=before
        for fault in ("attachment","canvas","disconnect"):
            await asyncio.sleep(3.1)
            r[fault]=await self.dispatch({**prior,"proveReplay":False,"fault":fault})
        for fault in ("timeout","retry"):
            armed=await self.bot.call("faultpoint",{"fault":fault})
            r[fault]=await self.dispatch(self.schedule.request("hunt")) if armed.get("armed") else {"skipped":"test commands unavailable"}
        uncertain=self.schedule.request("hunt")
        if self.replay_proof:
            uncertain["proveReplay"]=True
            r["uncertainJob"]=uncertain.copy()
            self.proof_ids.append("zoo:"+uncertain["id"])
        armed=await self.bot.call("faultpoint",{"fault":"uncertain"})
        r["uncertain"]=await self.dispatch(uncertain) if armed.get("armed") else {"skipped":"test commands unavailable"}
        await asyncio.sleep(6.2)
        r["uncertainReplay"]=await self.dispatch(uncertain)
        r["beforeRestart"]=await self.bot.call("sample")
        self.bot_ready=False
        r["shutdown"]=await self.reap(self.bot,stop=True)
        if not r["shutdown"]:
            raise RuntimeError("controlled shutdown failed")
        await self.boot(marker)
        self.report["controlledRestarts"]+=1
        r["repeatedAfterRestart"]=await self.dispatch(prior)
        r["afterRestart"]=await self.bot.call("sample")
        def fallback(row):
            return row.get("status")=="accepted" and row.get("firstMs") is not None and row.get("pngBytes")==0
        r["checks"]={"attachmentFallback":fallback(r["attachment"]),"canvasFallback":fallback(r["canvas"]),
                     "databaseUnavailableReply":r["disconnect"].get("status")=="database-unavailable" and r["disconnect"].get("firstMs") is not None,
                     "timeoutReply":r["timeout"].get("status")=="maintenance" and r["timeout"].get("firstMs") is not None,
                     "retriedTransaction":r["retry"].get("status")=="accepted" and r["beforeRestart"].get("transactions",{}).get("retries",0)>before.get("transactions",{}).get("retries",0),
                     "uncertainCommitReplay":r["uncertain"].get("status")=="accepted" and r["uncertain"].get("firstMs") is not None and r["uncertainReplay"].get("status")=="accepted" and r["uncertainReplay"].get("firstMs") is not None and r["beforeRestart"].get("pool",{}).get("uncertainCommitFailures",0)>before.get("pool",{}).get("uncertainCommitFailures",0),
                     "restartReplay":r["shutdown"] and r["repeatedAfterRestart"].get("status")=="accepted" and r["repeatedAfterRestart"].get("firstMs") is not None and r["afterRestart"].get("unhandled")==0}
        if self.observed_exit:
            # The original drain has already completed. Fault/replay work
            # must also naturally drain before final shutdown (not just forced stop).
            start_cpu=self.sample()
            drain_started=time.monotonic()
            await self.rest(125)
            r["postFaultDrain"]=await self.bot.call("sample")
            end_cpu=self.sample()
            drain_ended=time.monotonic()
            r["postFaultDrainSeconds"]=drain_ended-drain_started
            r["postFaultDrainTimeline"]={"startedMonotonic":drain_started,"endedMonotonic":drain_ended,
                "cpuStartUsec":round(start_cpu*1_000_000),"cpuEndUsec":round(end_cpu*1_000_000)}
        self.end()

    async def run(self):
        marker = None
        monitor = asyncio.create_task(self.monitor())
        r = self.report
        try:
            self.begin("fixture")
            marker = (await self.fixture("seed", {"players": self.args.players}))["cutoverId"]
            self.end()
            self.begin("cold")
            r["startup"] = await self.boot(marker)
            r["initial"] = await self.bot.call("sample")
            self.cold_job=self.schedule.request("battle")
            if self.replay_proof: self.cold_job["proveReplay"]=True
            cold = [await self.dispatch(self.cold_job)]
            r["firstBattle"] = cold[0]
            self.end(cold)
            r["coldApplication"] = await self.bot.call("sample")
            for name in ("idle", "normal", "sustained", "burst", "drain"):
                if self.aborted:
                    break
                self.begin(name)
                rows, samples = None, None
                if name in ("idle", "drain"):
                    samples = await self.rest(getattr(self.args,name))
                elif name == "burst":
                    kinds = ["hunt","battle","battle","zoo","gear","account"]
                    jobs = [self.schedule.request(kinds[i%len(kinds)], roster(self.args.players-24+i)) for i in range(24)]
                    rows = await asyncio.gather(*(self.dispatch(job) for job in jobs))
                else:
                    rows = await self.workload(getattr(self.args,name),
                                               self.args.normal_rate if name=="normal" else self.args.rate)
                record = self.end(rows)
                if samples is not None:
                    record["applicationSamples"] = samples
                current = await self.bot.call("sample")
                if "heap" not in current:
                    raise RuntimeError("missing-sample")
                record["application"] = current
                r["latest"] = current
            r["normalScheduleDigest"]=self.schedule.digest.copy().hexdigest()
            r["normalRenderDigest"]=hashlib.sha256(json.dumps(sorted(self.pngs.items()),separators=(",",":")).encode()).hexdigest()
            r["normalRenderDigestCount"]=len(self.pngs)
            self.normal_operation_ids=list(self.scheduled)
            if self.replay_proof:
                r["normalScheduledOperations"]=len(self.scheduled)
                r["normalExpectedReceipts"]=sum(row["accepted"] for row in self.scheduled.values())
            if self.args.faults and not self.aborted:
                await self.faults(marker)
        except Exception:
            r["failure"] = r.get("failure", "diagnostic-run-failed")
            raise
        finally:
            if self.phase:
                self.end()
            try:
                if self.bot:
                    self.bot_ready = False
                    self.begin("shutdown")
                    if self.bot.proc.returncode is not None:
                        await self.reap(self.bot)
                        r["unexpectedExits"] += 1
                        r["gracefulShutdown"] = False
                    else:
                        r["gracefulShutdown"] = await self.reap(self.bot, stop=True)
                    self.end()
                if marker and not self.aborted and not r.get("failure"):
                    self.begin("audit")
                    r["integrity"] = await self.fixture("audit", {"schedule": list(self.scheduled.values()), "normalOperationIds":self.normal_operation_ids, "drop": True,
                        **({"proofOperationIds":self.proof_ids} if self.replay_proof else {})})
                    self.end()
                self.sample()
            finally:
                monitor.cancel()
                await asyncio.gather(monitor, return_exceptions=True)
                if self.child:
                    await self.child.kill()
                    self.unregister(self.child.proc.pid, self.child.proc.returncode)
                r["scheduleDigest"] = self.schedule.digest.hexdigest()
                r["renderDigest"] = hashlib.sha256(json.dumps(sorted(self.pngs.items()),separators=(",",":")).encode()).hexdigest()
                r["renderDigestCount"] = len(self.pngs)
                if self.replay_proof:
                    r["pngEvidence"]=sorted(self.pngs.items())
                    r["commandEvidence"]=[self.command_evidence[k] for k in sorted(self.command_evidence)]
                r["scheduledOperations"] = len(self.scheduled)
                r["expectedReceipts"] = sum(row["accepted"] for row in self.scheduled.values())
                git = lambda *argv: subprocess.check_output(["git", "-C", str(ROOT), *argv], text=True).strip()
                final=git("rev-parse","HEAD")
                dirty=bool(git("status","--porcelain"))
                r.update(finalCommit=final,finalHarnessCommit=final,finalWorktreeModified=dirty,finalHarnessWorktreeModified=dirty)
                if self.scope:
                    try:
                        self.scope.finish()
                        if not SCOPE_MODULE.readonly_private_scope():
                            raise ValueError("scope protection changed")
                        r["peakBytes"]=max(r["peakBytes"],self.scope.evidence["peakBytes"])
                    except Exception:
                        self.scope.evidence["complete"]=False
                        r.setdefault("failure", "kernel-accounting-lost")
                r["qualification"]=RESULT_MODULE.assess(r,self.args)
                reasons=(["external-validation-required"] if self.full else ["qualification-not-approved" if self.scope else "diagnostic-lean-controller","short-or-nonstandard-run","sustained-workload-count"])
                if not self.scope: reasons.append("exact-kernel-peak-required")
                r["acceptance"]={"decision":"NOT ACCEPTED","failed":reasons+[row["code"] for row in r["qualification"]["failures"]]}
                self.args.out.mkdir(parents=True, exist_ok=True)
                output=self.args.out/"report.json"
                if self.observed_exit:
                    r["measurementComplete"]=False
                    # Account for serializing the evidence before the last kernel read.
                    # An incomplete draft can never be accepted by the external validator.
                    output.write_text(json.dumps(r,indent=2)+"\n")
                    try:
                        self.scope.finish()
                        r["peakBytes"]=self.scope.evidence["peakBytes"]
                        r["measurementComplete"]=self.scope.evidence["complete"] and not r.get("failure")
                        if r["peakBytes"]>=LIMIT:
                            r["failure"]="absolute-memory-limit"
                            r["measurementComplete"]=False
                    except Exception:
                        self.scope.evidence["complete"]=False
                        r.setdefault("failure", "kernel-accounting-lost")
                        r["measurementComplete"]=False
                output.write_text(json.dumps(r, indent=2)+"\n")
                if self.observed_exit and r.get("measurementComplete"):
                    # Verify report serialization did not raise the exact peak.
                    # If it did, include the new peak and recheck, failing closed
                    # rather than accepting incomplete peak evidence.
                    for _ in range(3):
                        try:
                            _,peak,_=self.scope.sample()
                            if peak==r["peakBytes"] and self.scope.evidence["complete"]:
                                break
                            if peak>=LIMIT: raise ValueError("absolute memory limit")
                            r["peakBytes"]=peak
                            output.write_text(json.dumps(r,indent=2)+"\n")
                        except Exception:
                            r.setdefault("failure", "kernel-accounting-lost")
                            r["measurementComplete"]=False
                            break
                    else:
                        r["failure"]="unstable-final-peak"
                        r["measurementComplete"]=False
                    if not r["measurementComplete"]:
                        output.write_text(json.dumps(r,indent=2)+"\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name, value in (("idle",12),("normal",20),("sustained",30),("drain",12)):
        parser.add_argument("--"+name, type=int, default=value)
    parser.add_argument("--rate",type=float,default=4.5)
    parser.add_argument("--normal-rate",type=float,default=1)
    parser.add_argument("--players",type=int,default=64)
    parser.add_argument("--seed",default="keo-zoo-perf-v1")
    parser.add_argument("--out",type=Path,required=True)
    mode=parser.add_mutually_exclusive_group()
    mode.add_argument("--kernel-qualification",action="store_true")
    mode.add_argument("--full-acceptance",action="store_true")
    parser.add_argument("--approval-file",type=Path)
    parser.add_argument("--replay-evidence",action="store_true",help="Short diagnostic proof only; never grants acceptance")
    parser.add_argument("--expected-commit")
    parser.add_argument("--faults",action="store_true")
    args = parser.parse_args()
    if args.full_acceptance:
        try: FULL_MODULE.read_approval(args,ROOT)
        except (OSError,ValueError,TypeError): parser.error("Full mode requires separate exact-revision approval and exact full profile")
        args.kernel_qualification=True
    else:
        if args.approval_file: parser.error("Approval file is for full mode only")
        if not all(1<=getattr(args,k)<=60 for k in ("idle","normal","sustained")) or not 1<=args.drain<=600 or not (
            4<=args.rate<=5 and .1<=args.normal_rate<=5 and 32<=args.players<=512):
            parser.error("Short disposable local diagnostics only")
    if args.kernel_qualification and not args.expected_commit:
        parser.error("Kernel qualification requires a pinned commit")
    if args.replay_evidence and not args.faults: parser.error("Replay evidence requires fault checks")
    try:
        probe = Probe(args)
        asyncio.run(asyncio.wait_for(probe.run(),sum(getattr(args,k) for k in ("idle","normal","sustained","drain"))+(480 if args.full_acceptance or (args.kernel_qualification and args.replay_evidence) else 180)))
    except Exception as error:
        print("Qualification failed:", str(error) if isinstance(error, AuditFailure) else type(error).__name__, file=sys.stderr)
        return 2
    r = probe.report
    if r.get("failure") or not r.get("gracefulShutdown") or r.get("integrity",{}).get("violations") != {} or r.get("unexpectedExits") != 0 or r.get("finalWorktreeModified") or r.get("finalCommit") != r.get("commit") or (args.faults and not all(r.get("faults",{}).get("checks",{}).get(k) is True for k in ("attachmentFallback","canvasFallback","databaseUnavailableReply","timeoutReply","retriedTransaction","uncertainCommitReplay","restartReplay"))) or (args.kernel_qualification and not (r["kernelEvidence"]["complete"] and r["kernelEvidence"]["finalScopeVerified"])):
        return 2
    if args.kernel_qualification and r.get("qualification",{}).get("decision")!="PASS":
        print(json.dumps(r.get("qualification",{})),file=sys.stderr)
        return 2
    print(json.dumps({"output":str(args.out),"decision":"NOT ACCEPTED","qualification":r["qualification"],"peakBytes":r["peakBytes"]}))
    # A completed full measurement is not an acceptance verdict. The external
    # validator must verify the report, actual exit status and approval manifest.
    return (0 if r.get("measurementComplete") else 2) if args.full_acceptance else 1


if __name__ == "__main__":
    raise SystemExit(main())
