"""Deterministic shock to local demand. Never used as real-time observations."""
from lab import clone,ROOT,save,_encode
import sys
def demand(a,n,sr):
    assert a.control
    hashes=[a.send("underlying","40c10f19"+_encode(int(a.admin,16),n)),
            a.send("underlying","095ea7b3"+_encode(int(a.c["controller"],16),n))]
    args=(n,0,1,0) if sr else (0,n,0,1)
    return hashes+[a.send("controller","00a9fae0"+_encode(*args))]
def stress(amounts):
    with clone('normal',control=True) as a:
        logs=[]
        for i,n in enumerate(amounts):
            a.request('evm_setNextBlockTimestamp',[int(a.head()['timestamp'],16)+28801])
            h=demand(a,n,i%2==0)
            z=a.step()
            print(i,n,z['result']['status'],z['result'].get('direction'),z['reason'],z['capacity'][:4],z['nonce'],z['remaining'],z['balances']['usdVault'],flush=True)
            logs.append(dict(injected=n,side='SR' if i%2==0 else 'JR',localTx=h,first=z))
        return logs
if __name__=='__main__':
    logs=stress(list(map(int,sys.argv[1:])))
