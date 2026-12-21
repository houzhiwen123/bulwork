"""Independent read-only receipt and continuity audit. Never fills missing rows."""
from run import R,GROUPS,read,save,ROOT,sha,previous,tstr,PIN,replay
from lab import INV,GENESIS,initial
from keeper.local_event import verify_inventory_event
from keeper.settlement import inventory_mint_summary,inventory_redeem_summary
from collections import Counter
import fcntl,gzip,json,time,sys
def reconcile(g,rows):
    contracts=read(ROOT/'seed'/g/'manifest.json')['contracts']
    p=initial(g)[1];n=p['nonce'];budget=p['remaining'];bal=p['balances']
    hashes=set();totals=Counter();counts=Counter();receipts=[]
    for r in rows:
        assert n==r['nonceBefore'] and budget==r['remainingBefore'] and bal==r['before']
        z=r['result'];rc=r['receipt']
        if z['status']=='settled':
            side=z['direction'];h=z['txHash']
            assert h not in hashes and z['nonce']==n and rc['to'].lower()==INV
            assert rc['blockHash']==r.get('hash',rc['blockHash']) and int(rc['from'],16)==0xA11CE
            fn=inventory_mint_summary if side=='mint' else inventory_redeem_summary
            v=fn(rc,contracts,INV,h,rc['blockHash'],venue=contracts['dexStrategy'],pool=contracts['dexPool'])
            verify_inventory_event(rc,INV,side,n,v)
            assert v==z['settlement'] and v['oraclePriceWad']==r['capacity'][1]
            cash=bal['usdVault']['usd'];sr=bal['usdVault']['perpSr'];idle=bal['usdVault']['underlying']
            if side=='mint':
                budget-=v['grossUsdc'];cash-=v['netUsdc'];sr+=v['srReceived']
            else:
                assert side=='redeem'
                budget-=max(v['receivedUsdc'],(v['usedWad']+10**12-1)//10**12)
                cash+=v['receivedUsdc'];sr-=v['srBurned'];idle+=v['idleSats']
            assert budget==z['remainingUsdc']>=0
            post=r['balances']['usdVault']
            assert [post['usd'],post['perpSr'],post['underlying']]==[cash,sr,idle]
            n+=1;hashes.add(h);counts[side]+=1;receipts.append(h)
            for k,val in v.items():
                if k not in ('nonce','drBefore','oraclePriceWad'):totals[side+'_'+k]+=val
        else:
            assert rc is None and bal==r['balances'] and z['status'] in ('idle','deferred','budget_exhausted')
            counts[r['reason'] or z['status']]+=1
        bal=r['balances']
        assert not any(bal['worker'].values()) and budget==r['remaining'] and n==r['nonce']
    return dict(nonce=n,remaining=budget,balances=bal,counts=counts,totals=totals,receipts=receipts,unique=len(hashes))
def series(rows,stop,start):
    slots=[r[0] for r in rows]
    assert slots==sorted(set(slots))
    stamps=[r[1] for r in rows]
    missing=sorted(set(range(stop+1))-set(slots));gaps=[]
    for i in missing:
        if gaps and gaps[-1][1]+1==i:gaps[-1][1]=i
        else:gaps.append([i,i])
    gaps=[[a,b,tstr(start+300*a),tstr(start+300*b)] for a,b in gaps]
    durations=[b[1]-a[1] for a,b in zip(rows,rows[1:])]
    strict=sum(dt for (a,b),dt in zip(zip(rows,rows[1:]),durations) if b[0]==a[0]+1 and 0<dt<=390)
    span=stamps[-1]-stamps[0] if stamps else 0
    return dict(count=len(rows),last=slots[-1] if rows else None,firstAt=tstr(stamps[0]) if rows else None,
        lastAt=tstr(stamps[-1]) if rows else None,spanSeconds=span,strictSeconds=strict,missing=gaps,
        largestInterval=max(durations,default=0),irregular=[[a[0],b[0],b[1]-a[1]] for a,b in zip(rows,rows[1:]) if b[1]-a[1]>390 or b[1]<=a[1]],
        full72h=len(rows)==865 and not gaps and strict==span and span>=259200)
def audit():
    w=read(R/'window.json');start=w['start'];now=time.time()
    assert w['end']==start+259200 and w['slots']==865 and w['step']==300 and start>1797834104
    rounds={int(f.stem):read(f) for f in sorted((R/'rounds').glob('????.json'))}
    stop=max(max(rounds,default=-1),min(864,int((now-start-180)//300)))
    live=False
    with (R/'runner.lock').open('rb') as lock:
        try:fcntl.flock(lock,fcntl.LOCK_SH|fcntl.LOCK_NB)
        except BlockingIOError:live=True
    boots=sorted(R.glob('boot-*.json'))
    result=dict(checked=tstr(now),window=w,runnerLocked=live,boots=[read(f) for f in boots],through=stop,
        errors={i:r['errors'] for i,r in rounds.items() if r.get('errors')},rawMismatch=[],lanes={})
    valid={};prior=-1
    for i,z in rounds.items():
        if z['status']!='sampled':continue
        m=read(R/'market'/f'{i:04}.json')
        assert m['slot']==i and m['block']>prior and z['due']==start+i*300
        assert z['due']<=m['request']<=m['received']<=z['due']+115 and 0<=m['received']-m['timestamp']<=100
        assert replay(m)==z['comparison'] and z['comparison']['match']
        valid[i]=m;prior=m['block']
    for f in sorted((R/'raw').glob('*.json')):
        if not replay(read(f))['match']:result['rawMismatch'].append(f.name)
    result['market']=series([(i,m['request'])for i,m in valid.items()],stop,start)
    for name,g in GROUPS.items():
        d=R/name;rows=[];pref=PIN[g][0]
        for f in sorted(d.glob('????.json')):
            i=int(f.stem)
            if i not in rounds:continue
            r=read(f);m=valid[i];j=r['journal']
            assert r['parentSnapshot']==pref and r['group']==g and r['lane']==name and r['slot']==i
            assert (r['publicHash'],r['publicBlock'],r['price'])==(m['hash'],m['block'],m['price'])
            assert r['capacity'][1]==r['price'] and r['origin']==PIN[g][0] and not j['pending']
            assert j['binding']['genesis']==GENESIS and j['remaining']==r['remaining']
            assert j['last']==(r['nonce']-1 if r['nonce'] else None)
            assert m['received']<=r['epoch']<=rounds[i]['due']+130
            assert abs((r['localTime']-r['baseTime'])-(r['epoch']-start))<10
            if name!='control':assert not r['stimulus']
            pref=r['sha'];rows.append(r)
        z=series([(r['slot'],r['epoch'])for r in rows],stop,start);z.update(reconcile(g,rows))
        z.update(halted=(d/'HALT.json').exists(),pending=(d/'PENDING.json').exists(),induced=[r['slot'] for r in rows if r['stimulus']])
        if rows:
            raw=(d/f"{z['last']:04}.gz").read_bytes()
            assert sha(raw)==pref
            chain=json.loads(gzip.decompress(raw))
            assert chain['blocks'][1]['header']['parentHash']==GENESIS
            txs=[t['info']['transaction_hash'] for t in chain['transactions']]
            assert all(txs.count(h)==1 for h in z['receipts'])
            z['tipSha']=pref
        result['lanes'][name]=z
    checks=[read(f) for f in sorted((R/'hourly').glob('*/comparison.json'))]
    result['planner']=dict(pairs=len(checks),orders=sum(v['orders'] for v in checks),
        errors=sum(len(v['errors']) for v in checks),stale=sum(len(v['plannerVsRouter']) for v in checks),
        exact={k:sum(v['exact'][k] for v in checks) for k in ['match','bounds','notes','shareMatch','feeMatch']},
        unavailable=[f.parent.name for f in sorted((R/'hourly').glob('*/status.json')) if read(f)['returncode']])
    result['continuousPass']=now>=w['end'] and len(boots)==1 and result['market']['full72h'] and all(v['full72h'] and not v['halted'] and not v['pending'] for v in result['lanes'].values())
    result['quotePass']=result['planner']['orders']==144 and len(checks)==72 and not any([result['planner'][k] for k in ('stale','errors','unavailable')]) and all(q==144 for q in result['planner']['exact'].values())
    result['observedBothNatural']={n:all(result['lanes'][n]['counts'].get(k,0)>0 for k in ('mint','redeem')) for n in ['engine','normal']}
    return result
if __name__=='__main__':
    z=audit()
    if '--save' in sys.argv:save(ROOT/'proofs'/('audit-'+str(time.time_ns())+'.json'),z)
    print(json.dumps(z,ensure_ascii=False,indent=1))
