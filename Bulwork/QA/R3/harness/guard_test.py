import unittest, tempfile,os,signal
from guard import *
class Guard(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.r=Path(temp.name)/'copy'
        self.head=Path(temp.name)/'head'
        self.w=dict(start=1000,slots=865,step=300)
        save(self.r/'window.json',self.w)
        run=sha((self.r/'window.json').read_bytes())
        save(self.head,dict(run=run,slot=-1,digest=run))
        save(self.r/'rounds'/'0000.json',dict(slot=0,status='missed'))
        commit(self.r,0,self.head)
    def test_clean_and_gap(self):
        self.assertEqual(validate(self.r,self.head)['slot'],0)
        self.assertEqual(overdue(self.w,1384),0)
        self.assertEqual(overdue(self.w,1386),1)
    def test_stale(self):
        save(self.r/'rounds'/'0001.json',dict(slot=1,status='missed'))
        commit(self.r,1,self.head)
        (self.r/'commits'/'0001.json').unlink()
        with self.assertRaises((OSError,RuntimeError)):validate(self.r,self.head)
    def test_partial(self):
        for sub in ('started/0001.json','normal/0001.json','control/PENDING.json','engine/HALT.json','engine/0001.gz','control/0001.json.tmp'):
            p=self.r/sub
            save(p,{})
            with self.assertRaises(RuntimeError):validate(self.r,self.head)
            p.unlink()
    def test_interrupt(self):
        pid=os.fork()
        if pid==0:
            save(self.r/'started'/'0001.json',{'slot':1})
            os.kill(os.getpid(),signal.SIGKILL)
        self.assertEqual(os.waitstatus_to_exitcode(os.waitpid(pid,0)[1]),-signal.SIGKILL)
        with self.assertRaises(RuntimeError):validate(self.r,self.head)
    def test_modified(self):
        save(self.r/'rounds'/'0000.json',dict(slot=0,status='market_error'))
        with self.assertRaises((RuntimeError,OSError)):validate(self.r,self.head)
    def test_duplicate(self):
        with self.assertRaises(RuntimeError):commit(self.r,0,self.head)
if __name__=='__main__':unittest.main(verbosity=2)
