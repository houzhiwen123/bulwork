"""Read-only market collector. No transaction methods, account secrets or approvals."""
import datetime as dt, time, os, sys, json, requests, fcntl, argparse
from pathlib import Path
R=Path(__file__).resolve().parent
config=json.loads((R.parent/'project/evidence/base-pair-execution-vectors.json').read_text())['contracts']
config['oracle']="0x636af09c85a5b6c939a2bda70f7f2f5ac3d1682a"
url='https://mainnet.base.org'
def tstr(t):
    return dt.datetime.fromtimestamp(t,dt.timezone(dt.timedelta(hours=8))).isoformat(timespec='seconds')
def batch(seq):
    assert all(m in ('eth_chainId','eth_call','eth_getBlockByNumber','eth_getTransactionReceipt','eth_getLogs','eth_getTransactionByHash') for m,p in seq)
    body=[dict(method=m,params=p,id=i+1,jsonrpc='2.0') for i,(m,p) in enumerate(seq)]
    res=requests.post(url,json=body,timeout=18,allow_redirects=False)
    res.raise_for_status()
    a={r['id']:r for r in res.json()}
    return [a[i+1] for i in range(len(seq))]
def capture():
    started=time.time()
    chain,h=batch([('eth_chainId',[]),('eth_getBlockByNumber',['latest',False])])
    assert int(chain['result'],16)==8453
    h=h['result']
    n=int(h['number'],16)
    target=hex(n-3)
    ts=int(h['timestamp'],16)
    if not -12 <= time.time()-ts <= 90:raise ValueError('RPC tip stale')
    core='controller'
    reads=[(core,s) for s in ['12c46e61','82589038','ce33458d','d0b976d1','46b16687','f1238945','917b7b42']]
    reads += [('oracle','27c17194'),('strategy','e64b5b05'+config['underlying'][2:].zfill(64)+config['usd'][2:].zfill(64))]
    reads += [('usdVault',s) for s in ['048e1399','77b2ad30','97b3fcaa','97337835','18160ddd','59356c5c','5c975abb','2e719f5d','f37e531a']]
    reads += [('jrVault',s) for s in ['59356c5c','20991f30','97b3fcaa','18160ddd','5c975abb']]
    reads += [('feePolicy',s) for s in ['00a74604','c402283b']]
    seq=[('eth_call',[{'to':config[a],'data':'0x'+s},target]) for a,s in reads]
    block=('eth_getBlockByNumber',[target,False])
    a=batch([block]+seq[:12]);time.sleep(1.1);b=batch(seq[12:]+[block])
    first,last=a[0]['result'],b[-1]['result']
    if first['hash']!=last['hash'] or first['number']!=target:raise ValueError('reorg')
    if not -12<=time.time()-int(first['timestamp'],16)<=100:raise ValueError('sample stale')
    values={config[key].lower()+'/0x'+s:r.get('result',r.get('error')) for (key,s),r in zip(reads,a[1:]+b[:-1],strict=True)}
    def result(key,s):
        return values[config[key].lower()+'/0x'+s]
    raw=result('oracle','27c17194')
    oracle=result(core,'12c46e61')
    policy=result(core,'82589038')
    if not isinstance(oracle,str) or oracle[-40:]!=config['oracle'][2:] or not isinstance(policy,str) or policy[-40:]!=config['feePolicy'][2:]:
        raise ValueError('dependency change')
    incomplete=[k for k,v in values.items() if not isinstance(v,str) or len(v)<66]
    price=int(raw,16) if isinstance(raw,str) and len(raw)==66 else None
    return dict(request=started,received=time.time(),time=tstr(time.time()),block=n-3,hash=first['hash'],timestamp=int(first['timestamp'],16),
                chain=8453,price=price,errors=incomplete,calls=values)
def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--once',action='store_true')
    ap.add_argument('--dir',type=Path,default=R/'raw')
    args=ap.parse_args()
    folder=args.dir
    folder.mkdir(parents=True,exist_ok=True)
    lock=(folder/'collector.lock').open('a')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    meta=folder/'window.json'
    if not meta.exists():
        start=int(time.time())
        meta.write_text(json.dumps(dict(start=start,stop=start+259200,step=300,opened=tstr(start),due=tstr(start+259200)),indent=2))
    schedule=json.loads(meta.read_text())
    start=schedule['start']
    for i in range(865):
        due=start+300*i
        file=folder/f'{i:04d}.json'
        if file.exists() or time.time()>due+230:continue
        if args.once and time.time()<due:break
        while time.time()<due:time.sleep(min(60,max(0,due-time.time())))
        for retry in range(5):
            try:
                r=capture()
                r.update(slot=i,due=due,lag=round(r['received']-due,2))
                temp=file.with_suffix('.tmp')
                temp.write_text(json.dumps(r,sort_keys=True))
                temp.replace(file)
                print(i,r['time'],r['block'],r['price'],len(r['errors']),flush=True)
                break
            except Exception as exc:
                print(tstr(time.time()),i,retry,type(exc).__name__,str(exc)[:240],file=sys.stderr,flush=True)
                if time.time()>due+195:break
                time.sleep(3+retry*3)
        if args.once:break
if __name__=='__main__':main()
