import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import types
import unittest

ROOT=Path(__file__).resolve().parent.parent
spec=importlib.util.spec_from_file_location("profile",ROOT/"scripts/test-support/zoo-full-profile.py")
profile=importlib.util.module_from_spec(spec)
spec.loader.exec_module(profile)

class GateTests(unittest.TestCase):
    def test_approval_matches_exact_profile_and_revision(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/"approval.json"
            commit="a"*40
            args=types.SimpleNamespace(**profile.PHASES,players=192,normal_rate=.5,rate=4.5,seed=profile.SEED,
                faults=True,expected_commit=commit,approval_file=path)
            approval={"schema":1,"authorized":True,"purpose":"zoo-v2-full-duration-local","commit":commit,"harnessCommit":commit,
                      "phases":profile.PHASES,"players":192,"normalRate":.5,"rate":4.5,"seed":profile.SEED,"faults":True,"approvalRef":"synthetic-test-only"}
            raw=json.dumps(approval).encode()
            path.write_bytes(raw)
            self.assertEqual(profile.read_approval(args,ROOT)["sha256"],hashlib.sha256(raw).hexdigest())
            for key,value in [("authorized",False),("commit","b"*40),("harnessCommit","b"*40),("rate",4),("approvalRef",""),("faults",False)]:
                path.write_text(json.dumps({**approval,key:value}))
                with self.subTest(key=key),self.assertRaises(ValueError): profile.read_approval(args,ROOT)
            path.write_bytes(raw)
            args.drain=125
            with self.assertRaises(ValueError): profile.read_approval(args,ROOT)
            args.drain=600
            args.approval_file=None
            with self.assertRaises(ValueError): profile.read_approval(args,ROOT)
    def test_cli_denies_full_profile_without_approval_before_database(self):
        with tempfile.TemporaryDirectory() as directory:
            out=Path(directory)/"output"
            result=subprocess.run(["python3","-B",str(ROOT/"scripts/zoo-perf-lean-probe.py"),"--full-acceptance",
                "--expected-commit","a"*40,"--idle","300","--normal","600","--sustained","1800","--drain","600",
                "--players","192","--normal-rate",".5","--faults","--out",str(out)],capture_output=True,text=True,timeout=10)
            self.assertEqual(result.returncode,2)
            self.assertIn("approval",result.stderr)
            self.assertFalse(out.exists())
    def test_short_mode_cannot_use_full_durations(self):
        with tempfile.TemporaryDirectory() as directory:
            out=Path(directory)/"output"
            result=subprocess.run(["python3","-B",str(ROOT/"scripts/zoo-perf-lean-probe.py"),"--idle","300","--out",str(out)],
                                  capture_output=True,text=True,timeout=10)
            self.assertEqual(result.returncode,2)
            self.assertFalse(out.exists())

if __name__=="__main__":
    unittest.main()
