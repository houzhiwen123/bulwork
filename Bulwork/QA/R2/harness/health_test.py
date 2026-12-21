"""Fault cases on private copies or saved evidence only."""
from audit import *
from lab import clone,_encode
from copy import deepcopy
import unittest,subprocess,os
class Check(unittest.TestCase):
    def test_accounting(self):
        rows=read(ROOT/'proofs/induced.json')['rows']
        self.assertEqual(reconcile('normal',rows)['unique'],19)
        for field in ['remaining','nonce','amount','dup','changedNonce','missing','balance']:
            for j in [0,1]:
                c=deepcopy(rows[:2]);r=c[j];rc=r['receipt']
                ev=next(x for x in rc['logs'] if x['address'].lower()==INV)
                if field=='remaining':r['remaining']+=1
                elif field=='nonce':r['nonce']+=1
                elif field=='amount':ev['data']='0x00'
                elif field=='dup':rc['logs'].append(ev)
                elif field=='changedNonce':ev['topics'][1]='0x'+'0'*64
                elif field=='missing':rc['logs'].remove(ev)
                else:r['balances']['usdVault']['usd']+=1
                with self.assertRaises((ValueError,AssertionError)):reconcile('normal',c)
    def test_source(self):
        for group in PIN:
            b,p=initial(group)
            for field in ['tamper','cross','journal','genesis','pending','nonce','balance','budget']:
                c=deepcopy(p)
                if field=='journal':c['journal']['remaining']-=1
                elif field=='genesis':c['journal']['binding']['genesis']='0x00'
                elif field=='pending':c['journal']['pending']={'possible':True}
                elif field=='nonce':c['nonce']+=1
                elif field=='balance':c['balances']['worker']['usd']=1
                elif field=='budget':c['remaining']+=1
                elif field=='cross':c['group']='normal' if group=='engine' else 'engine'
                with self.assertRaises((AssertionError,ValueError,RuntimeError)):
                    with clone(group,((b+b'X') if field=='tamper' else b,c)):
                        raise TypeError("invalid snapshot accepted")
    def test_zero(self):
        with clone('normal',control=True) as a:
            before=a.balances();n=a.nonce();rem=a.worker.remaining
            good=a.words('underlyingOracle','27c17194')[0]
            a.send('underlyingOracle','91b7f5ed'+_encode(0))
            self.assertEqual(a.worker.tick(),dict(status='deferred',reason='btc_price_unavailable'))
            a.send('underlyingOracle','91b7f5ed'+_encode(good))
            self.assertEqual(a.step()['reason'],'cash_below_minimum')
            self.assertEqual((a.balances(),a.nonce(),a.worker.remaining),(before,n,rem))
    def test_gap(self):
        z=series([(0,0),(1,300),(3,900)],3,0)
        self.assertEqual(z['strictSeconds'],300)
        self.assertEqual(z['missing'][0][:2],[2,2]);self.assertFalse(z['full72h'])
        self.assertFalse(series([(i,300*i+(100 if i==300 else 0))for i in range(865)],864,0)['full72h'])
        self.assertTrue(series([(i,300*i)for i in range(865)],864,0)['full72h'])
    def test_lock(self):
        # Do not start a competing process, just check that a second lock fails.
        with (R/'runner.lock').open('rb') as f:
            try:fcntl.flock(f,fcntl.LOCK_SH|fcntl.LOCK_NB)
            except BlockingIOError:pass
            with (R/'runner.lock').open('rb') as second:
                with self.assertRaises(BlockingIOError):fcntl.flock(second,fcntl.LOCK_EX|fcntl.LOCK_NB)
    def test_clone_last(self):
        for l,g in GROUPS.items():
            with clone(g,previous(R/l,g)) as a:
                n=a.nonce();before=a.head()['hash']
                for method in ['eth_sendRawTransaction','eth_sign','personal_sign','eth_accounts','anvil_reset']:
                    with self.assertRaises(AssertionError):a.request(method,[])
                self.assertEqual((a.nonce(),a.head()['hash']),(n,before))
if __name__=='__main__':unittest.main(verbosity=2)
