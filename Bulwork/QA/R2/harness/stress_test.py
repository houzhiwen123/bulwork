"""Alternating demand. Advance only this private mock clock; re-open saved chain and journal."""
from control import demand
from lab import clone,read,save,sha,ROOT,_encode
import collections
def series():
    prev=None;rows=[];seen=set()
    for phase in range(4):
        with clone('normal',prev,control=True) as a:
            if phase:
                again=a.step()
                assert again['nonce']==rows[-1]['nonce'] and not again['receipt']
            for i in range(6*phase,6*phase+6):
                sr=i%2==0
                n=2150000 if sr else 6450000
                a.request('evm_setNextBlockTimestamp',[int(a.head()['timestamp'],16)+28801])
                h=demand(a,n,sr);z=a.step()
                if i<19:
                    assert z['result']['direction']==('redeem' if sr else 'mint')
                    assert z['nonceBefore']==3+i and z['result']['txHash'] not in seen
                    seen.add(z['result']['txHash'])
                else:
                    assert z['nonce']==22 and z['reason']=='operator_limit' and z['remaining']==45245775
                again=a.step()
                assert again['nonce']==z['nonce'] and again['receipt'] is None and again['remaining']==z['remaining']
                rows.append(dict(phase=phase,round=i,stimulus=n,side='SR' if sr else 'JR',setup=h,recheck=again['reason'],**z))
            b=a.head();raw=bytes.fromhex(a.request('anvil_dumpState',[])[2:])
            p=dict(group='normal',sha=sha(raw),number=int(b['number'],16),hash=b['hash'],journal=read(a.journal),
                nonce=z['nonce'],remaining=z['remaining'],balances=z['balances'])
            prev=raw,p
    c=collections.Counter(r['result'].get('direction',r['reason']) for r in rows)
    assert dict(c)=={'mint':9,'redeem':10,'operator_limit':5}
    print(c, 'remaining',z['remaining'],'nonce',z['nonce'])
    save(ROOT/'proofs/induced.json',dict(scope='Accelerated 31337 only. Synthetic deposits. Excluded from R2.',counts=c,rows=rows))
if __name__=='__main__':series()
