import importlib.util
from pathlib import Path
import unittest

spec=importlib.util.spec_from_file_location("scope",Path(__file__).resolve().parent.parent/"scripts/test-support/zoo-kernel-qualification.py")
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class ScopeTests(unittest.TestCase):
    def setUp(self):
        self.values={"cgroup.type":"domain","cgroup.procs":"123","cgroup.stat":"nr_descendants 0\nnr_dying_descendants 0",
                     "cpu.max":"15000 100000","memory.max":"536870912","memory.current":"1000000","memory.peak":"2000000",
                     "cpu.stat":"usage_usec 100"}
        self.now=0
    def scope(self,protected=True):
        return module.Scope(lambda k:self.values[k],123,lambda:self.now,protected)
    def test_complete_scope(self):
        s=self.scope()
        self.values["cgroup.procs"]="123\n456"
        s.register(456)
        self.values["cgroup.procs"]="123"
        s.unregister(456)
        s.finish()
        self.assertTrue(s.evidence["complete"])
        self.assertTrue(s.evidence["finalScopeVerified"])
        self.assertEqual(s.evidence["registeredChildren"],1)
        self.assertEqual(s.evidence["reapedChildren"],1)
        self.assertEqual(s.evidence["childLifecycle"][0]["exitCode"],0)
        self.assertEqual(s.evidence["initialCpuUsec"],100)
    def test_foreign_nested_limits_and_counters(self):
        for key,value in [("cgroup.procs","123\n789"),("cgroup.stat","nr_descendants 1"),
                          ("cpu.max","20000 100000"),("memory.max","600000000"),("memory.peak","1500000"),
                          ("cpu.stat","usage_usec 50"),("memory.peak",""),("cgroup.type","threaded")]:
            with self.subTest(key=key,value=value):
                s=self.scope()
                old=self.values[key]
                self.values[key]=value
                with self.assertRaises(ValueError): s.sample()
                self.assertFalse(s.evidence["complete"])
                self.values[key]=old
    def test_scope_gap_and_protection(self):
        with self.assertRaises(ValueError): self.scope(False)
        s=self.scope()
        self.now=2.1
        with self.assertRaises(ValueError): s.sample()
        self.assertFalse(s.evidence["complete"])
    def test_unregistered_child_and_incomplete_finish(self):
        s=self.scope()
        with self.assertRaises(ValueError): s.register(456)
        self.assertFalse(s.evidence["complete"])
        s=self.scope()
        self.values["cgroup.procs"]="123\n456"
        s.register(456)
        with self.assertRaises(ValueError): s.finish()
        self.assertFalse(s.evidence["complete"])

if __name__=="__main__":
    unittest.main()
