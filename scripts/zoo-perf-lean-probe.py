#!/usr/bin/env python3
"""Local-only prototype: measure a smaller controller with the exact existing
Node bot, fixture, command schedule and ledger audit. Never grants acceptance.
No production or hosted database options are exposed.
"""
import argparse
import asyncio
import hashlib
import json
import math
import os
from pathlib import Path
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


class Child:
    def __init__(self, proc, reader, writer):
        self.proc, self.reader, self.writer = proc, reader, writer
        self.inbox = asyncio.Queue()
        self.pending = {}
        self.serial = 0
        self.pump = asyncio.create_task(self.read())

    @classmethod
    async def start(cls, file, args, env, flags):
        parent, child = socket.socketpair()
        try:
            proc = await asyncio.create_subprocess_exec(
                "node", *flags, str(file), *args, cwd=ROOT,
                env={**env, "NODE_CHANNEL_FD": str(child.fileno()),
                     "NODE_CHANNEL_SERIALIZATION_MODE": "json"},
                pass_fds=(child.fileno(),), stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            reader, writer = await asyncio.open_connection(sock=parent, limit=1_048_576)
            return cls(proc, reader, writer)
        except BaseException:
            parent.close()
            if "proc" in locals() and proc.returncode is None:
                proc.kill()
                await proc.wait()
            raise
        finally:
            child.close()

    async def read(self):
        try:
            while line := await self.reader.readline():
                packet = json.loads(line)
                future = self.pending.get(packet.get("request"))
                if future is not None and not future.done():
                    future.set_result(packet.get("result", {"error": packet.get("error", "ipc-error")}))
                elif "request" not in packet:
                    await self.inbox.put(packet)
        finally:
            for future in self.pending.values():
                if not future.done():
                    future.set_result({"error": "bot-exit"})
            await self.inbox.put({"error": "child-exit"})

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
        database = "zoo_perf_" + secrets.token_hex(6)
        self.uri = f"mongodb://127.0.0.1:27029/{database}?replicaSet=rsZooPerfLoad&directConnection=true"
        self.env = {"PATH": os.environ["PATH"], "LANG": "C.UTF-8", "KEO_PERF_MODE": "local",
                    "KEO_PERF_DATABASE": database, "KEO_PERF_PROFILE": "0",
                    "KEO_PERF_SEED": args.seed, "KEO_PERF_APP": str(ROOT)}
        git = lambda *argv: subprocess.check_output(["git", "-C", str(ROOT), *argv], text=True).strip()
        self.report = {
            "commit": git("rev-parse", "HEAD"), "worktreeModified": bool(git("status", "--porcelain")),
            "mode": "local", "controller": "python-stdlib-diagnostic", "kernelEnforced": False,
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

    def sample(self):
        bot_cpu, bot_rss = process_group(self.child.proc.pid) if self.child else (0, 0)
        controller_cpu, controller_rss = process_group(os.getpid(), False)
        self.last_child_cpu = max(self.last_child_cpu, bot_cpu)
        cpu = self.closed_cpu + self.last_child_cpu + controller_cpu
        total = bot_rss + controller_rss
        r = self.report
        for key, value in (("peakBytes", total), ("peakControllerRssBytes", controller_rss),
                           ("peakBotRssBytes", bot_rss)):
            r[key] = max(r[key], value)
        if total >= LIMIT:
            self.aborted = True
            r["failure"] = "absolute-memory-limit"
        if self.phase:
            _, row, values = self.phase
            for key, value in (("peakBytes", total), ("peakControllerRssBytes", controller_rss),
                               ("peakBotRssBytes", bot_rss)):
                row[key] = max(row[key], value)
            values.append(total)
        if self.bot_ready and self.bot and self.bot is self.child and self.bot.proc.returncode is None:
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
        seconds = time.monotonic() - started
        row.update(seconds=seconds, serviceVcpu=(cpu-initial_cpu)/max(seconds,.001),
                   averageBytes=round(sum(values)/len(values)), samples=len(values),
                   p95Bytes=sorted(values)[math.ceil(len(values)*.95)-1])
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

    async def fixture(self, action, packet):
        child = await Child.start(SUPPORT / "zoo-perf-fixture.cjs", [action], self.env,
                                  ["--max-old-space-size=128", "--max-semi-space-size=8"])
        self.watch(child)
        try:
            if not (await child.receive()).get("ready"):
                raise RuntimeError("fixture-not-ready")
            child.send(packet)
            await child.writer.drain()
            result = await child.receive(60)
            if "result" not in result or not await child.close():
                raise RuntimeError("fixture-failure")
            return result["result"]
        finally:
            if child.proc.returncode is None:
                await child.kill()

    async def boot(self, marker):
        env = {**self.env, "PORT": "0", "DISCORD_TOKEN": "isolated-zoo-performance",
               "MONGO_URI": self.uri, "ZOO_V2_ENABLED": "1", "ZOO_V2_FINAL": "0",
               "ZOO_V2_RANKED": "0", "ZOO_V2_BOSS": "0", "ZOO_V2_TOURNAMENT": "0",
               "ZOO_CUTOVER_ID": marker, "MALLOC_ARENA_MAX": "2"}
        self.bot = await Child.start(ROOT / "index.js", [], env,
                                    ["--require", str(SUPPORT / "zoo-perf-worker.cjs"),
                                     "--max-old-space-size=128", "--max-semi-space-size=2"])
        self.watch(self.bot)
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
            cold = [await self.dispatch(self.schedule.request("battle"))]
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
        except Exception:
            r["failure"] = r.get("failure", "diagnostic-run-failed")
            raise
        finally:
            if self.phase:
                self.end()
            try:
                if self.bot:
                    self.bot_ready = False
                    r["gracefulShutdown"] = await self.bot.close(stop=True)
                if marker and not self.aborted and not r.get("failure"):
                    self.begin("audit")
                    r["integrity"] = await self.fixture("audit", {"schedule": list(self.scheduled.values()), "drop": True})
                    self.end()
                self.sample()
            finally:
                monitor.cancel()
                await asyncio.gather(monitor, return_exceptions=True)
                if self.child and self.child.proc.returncode is None:
                    await self.child.kill()
                r["scheduleDigest"] = self.schedule.digest.hexdigest()
                self.args.out.mkdir(parents=True, exist_ok=True)
                (self.args.out/"report.json").write_text(json.dumps(r, indent=2)+"\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name, value in (("idle",12),("normal",20),("sustained",30),("drain",12)):
        parser.add_argument("--"+name, type=int, default=value)
    parser.add_argument("--rate",type=float,default=4.5)
    parser.add_argument("--normal-rate",type=float,default=1)
    parser.add_argument("--players",type=int,default=64)
    parser.add_argument("--seed",default="keo-zoo-perf-v1")
    parser.add_argument("--out",type=Path,required=True)
    args = parser.parse_args()
    if not all(1<=getattr(args,k)<=60 for k in ("idle","normal","sustained","drain")) or not (
        4<=args.rate<=5 and .1<=args.normal_rate<=5 and 32<=args.players<=512):
        parser.error("Short disposable local diagnostics only")
    probe = Probe(args)
    try:
        asyncio.run(asyncio.wait_for(probe.run(),sum(getattr(args,k) for k in ("idle","normal","sustained","drain"))+180))
    except Exception:
        return 2
    r = probe.report
    if r.get("failure") or not r.get("gracefulShutdown") or r.get("integrity",{}).get("violations") != {}:
        return 2
    print(json.dumps({"output":str(args.out),"decision":"NOT ACCEPTED","peakBytes":r["peakBytes"]}))
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
