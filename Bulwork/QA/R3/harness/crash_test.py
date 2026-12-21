"""Disposable 31337 only. A child is killed at three real durable journal boundaries."""
import signal,os,unittest
from lab import clone,read
from control import demand

class Recovery(unittest.TestCase):
    def crash(self,point):
        with clone("normal",control=True) as a:
            a.request('evm_setNextBlockTimestamp',[int(a.head()['timestamp'],16)+28801])
            demand(a,2150000,True)
            n=a.nonce()
            budget=a.worker.remaining
            pid=os.fork()
            if pid==0:
                # Only the parent can waitpid the Anvil process. Monitor its exact pidfd in the child.
                import select
                poller=select.poll()
                poller.register(os.pidfd_open(a.proc.pid),select.POLLIN)
                a.proc.poll=lambda: 1 if poller.poll(0) else None
                def fail(*args):os.kill(os.getpid(),signal.SIGKILL)
                ledger=a.worker.ledger
                if point=='intent':
                    prepare=ledger.prepare
                    def stop(*args):
                        prepare(*args)
                        fail()
                    ledger.prepare=stop
                if point=='lost_reply':
                    def mine_stop(h):
                        a.request("evm_mine",[])
                        fail()
                    ledger.submitted=mine_stop
                if point=='mined':ledger.resolve=fail
                try:print(a.worker.tick(),flush=True)
                except Exception:
                    import traceback
                    traceback.print_exc()
                finally:os._exit(4)
            _,status=os.waitpid(pid,0)
            self.assertEqual(os.waitstatus_to_exitcode(status),-signal.SIGKILL)
            saved=read(a.journal)
            intent=saved['pending']
            self.assertIsNotNone(intent)
            self.assertEqual(intent['plan']['nonce'],n)
            self.assertEqual(intent['txHash'] is not None,point=='mined')
            head=a.head()['hash']
            pre=a.nonce()
            send=a.request
            def readonly(method,args):
                if method=='eth_sendTransaction':raise AssertionError("resubmission")
                return send(method,args)
            a.request=readonly
            outcome=a.worker.tick()
            if point=='intent':
                self.assertEqual((outcome['status'],a.worker.remaining,pre),('pending',budget,n))
                self.assertEqual(a.worker.tick()['status'],'pending')
                self.assertEqual(saved,read(a.journal))
            else:
                self.assertEqual((outcome['status'],outcome['nonce'],pre),('settled',n,n+1))
                self.assertEqual(a.worker.remaining,budget-intent['plan']['budgetUsdc'])
                self.assertIsNone(read(a.journal)['pending'])
                self.assertEqual(a.worker.tick()['status'],'idle')
                self.assertEqual(a.worker.remaining,budget-intent['plan']['budgetUsdc'])
            self.assertEqual((a.nonce(),a.head()['hash']),(pre,head))
            print(point, outcome['status'], 'no replay, nonce',pre,flush=True)
    def test_intent(self): self.crash('intent')
    def test_lost_reply(self): self.crash('lost_reply')
    def test_after_mining(self): self.crash('mined')
if __name__=='__main__':unittest.main(verbosity=2)
