"""Independent, audit-only socketpair qualification; never a benchmark approval."""
import argparse
import asyncio
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("probe", ROOT / "scripts/zoo-perf-lean-probe.py")
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


async def qualify(out, protected):
    kinds = ["hunt"] * 2873 + ["battle-pve"] * 1691 + ["equip"] * 438 + ["battle-team"] * 137 + ["hunt"] * 2
    log = {"profile": "synthetic audit transport only", "registered": [], "legacy": [], "cases": {}}
    env = {"PATH": os.environ["PATH"]}
    for mode in ["legacy"] * 5 + ["truncated", "exit", "incomplete", "bad-ack", "full", "maximum"]:
        folder = out / (mode + str(len(log["registered"])))
        schedule = [{"id": f"zoo:perf-{i:07d}", "actor": probe.roster(i % 192), "kind": kind, "accepted": True}
                    for i, kind in enumerate(kinds if mode != "maximum" else ["battle-team"] * 8425 + ["hunt"] * 2)]
        packet = {"mode": mode, "evidencePath": str(folder / "audit-integrity.json"), "schedule": schedule,
                  "normalOperationIds": [r["id"] for r in schedule[:-2]],
                  "proofOperationIds": [schedule[2873]["id"], schedule[-1]["id"]]}
        path = Path(packet["evidencePath"])
        runner = object.__new__(probe.Probe)
        runner.args = SimpleNamespace(players=192, out=folder)
        runner.env, runner.report = env, {}
        # Each protected case gets its own lifecycle; expected failure cases may exit nonzero.
        scope = probe.SCOPE_MODULE.Scope() if protected else None
        runner.scope = scope
        async def spawn(_file, args, env, flags, role):
            child = await probe.Child.start(ROOT / "scripts/test-support/zoo-audit-ipc-peer.cjs", [], env, flags,
                                            (lambda pid: scope.register(pid, role)) if scope else None,
                                            runner.unregister)
            runner.child = child
            return child
        runner.spawn = spawn
        if mode in ("legacy", "bad-ack"):
            child = await spawn(None, [], env, [], "audit")
            assert (await child.receive())["ready"]
            # Pause the receiving transport to force the large sender into backpressure.
            child.writer.transport.pause_reading()
            child.send(packet)
            await child.writer.drain()
            await asyncio.sleep(.3)
            child.writer.transport.resume_reading()
            reply = await child.receive()
            if mode == "legacy":
                log["legacy"].append("complete" if reply.get("result", {}).get("receiptIdentities") ==
                                     [[r["id"], r["actor"], r["kind"]] for r in schedule] else reply["error"])
            else:
                probe.verify_audit(packet, reply, 192)
                child.send({"auditStored": "incorrect"})
                await child.writer.drain()
            await runner.reap(child)
            if mode == "bad-ack":
                assert child.proc.returncode != 0 and path.exists() and not Path(str(path)+".cleaned").exists()
                log["cases"][mode] = "retained"
        else:
            try:
                result = await runner.fixture("audit", packet)
            except probe.AuditFailure as exc:
                expected = {"truncated": "ipc-truncated-frame", "exit": "child-exit",
                            "incomplete": "audit-identities-incomplete"}
                assert str(exc) == runner.report["failure"] == expected[mode]
                assert not Path(str(path)+".cleaned").exists()
                log["cases"][mode] = str(exc)
            else:
                assert mode in ("full", "maximum") and Path(str(path)+".cleaned").exists()
                assert result == json.loads(path.read_bytes())
                log["cases"][mode] = {"identities": len(result["receiptIdentities"]), "bytes": path.stat().st_size,
                                      "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
        assert runner.child.proc.returncode is not None
        if scope:
            scope.finish()
            assert scope.evidence["registeredChildren"] == scope.evidence["reapedChildren"] == 1
            if mode in ("full","maximum"):
                assert scope.evidence["complete"] and scope.evidence["peakBytes"] < probe.LIMIT
        log["registered"].append(scope.evidence if scope else {"exit": runner.child.proc.returncode})
    out.mkdir(parents=True, exist_ok=True)
    (out / "qualification.json").write_text(json.dumps(log, indent=2))
    print(json.dumps({"legacy":log["legacy"], "cases":log["cases"], "protected": protected}))


async def audit_database(out, plan):
    packet = json.loads(plan.read_text())
    assert len(packet["schedule"]) == 5141
    runner = object.__new__(probe.Probe)
    runner.args = SimpleNamespace(players=192, out=out)
    runner.scope = probe.SCOPE_MODULE.Scope()
    runner.env = {key: os.environ[key] for key in ("PATH", "KEO_PERF_APP", "KEO_PERF_DATABASE", "KEO_PERF_MODE")}
    runner.report = {"peakBytes": 0, "peakControllerRssBytes": 0, "peakBotRssBytes": 0}
    runner.phase = runner.child = None
    runner.closed_cpu = runner.last_child_cpu = 0
    runner.spawning = runner.aborted = False
    monitor = asyncio.create_task(runner.monitor())
    try:
        result = await runner.fixture("audit", packet)
        runner.scope.finish()
        assert not runner.aborted and runner.scope.evidence["complete"]
        assert runner.scope.evidence["peakBytes"] < probe.LIMIT
        assert result == json.loads((out / "audit-integrity.json").read_bytes())
        assert result["normalReceipts"] == 5139 and result["receipts"] == 5141
        (out / "database-qualification.json").write_text(json.dumps(runner.scope.evidence, indent=2))
    finally:
        monitor.cancel()
        await asyncio.gather(monitor, return_exceptions=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("out", type=Path)
    parser.add_argument("--protected", action="store_true")
    parser.add_argument("--database-plan", type=Path)
    opts = parser.parse_args()
    if opts.database_plan:
        asyncio.run(audit_database(opts.out.resolve(), opts.database_plan))
    else:
        asyncio.run(qualify(opts.out.resolve(), opts.protected))
