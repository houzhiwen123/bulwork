"""R3-only. Evidence of a complete local round, never used to restore a backup."""
from pathlib import Path
import time,json,shutil,os
from lab import ROOT,sha,read,save,clone,PIN
LANES=('engine','normal','control')
ANVIL='cc6b5239d4c0cacc6a5086619eee1e4a9ec6aa7a21bf1df631ebaa7816139d16'
def require(ok,message):
    if not ok: raise RuntimeError(message)
def tools():
    require(sha(Path(shutil.which("anvil")).read_bytes())==ANVIL,"Anvil mismatch")
def paths(r,i):
    row=read(r/'rounds'/f'{i:04}.json')
    require(row['slot']==i and row['status'] in ('sampled','missed','market_error'),'invalid slot')
    items=[r/'rounds'/f'{i:04}.json']
    if row['status']!='missed':items.append(r/'started'/f'{i:04}.json')
    if row['status']=='sampled':
        require(set(row['lanes'])==set(LANES) and not set(row['lanes'].values()).intersection(('HALT','quarantined','already recorded')),'lane failure')
        items.extend(r/k/f'{i:04}.json' for k in ('market',*LANES))
    return items
def receipt(r,i,parent):
    files=paths(r,i)
    return dict(slot=i,parent=parent,hashes={str(p.relative_to(r)):sha(p.read_bytes()) for p in files})
def commit(r,i,anchor):
    h=read(anchor)
    require(h['slot']==i-1 and h['run']==sha((r/'window.json').read_bytes()),'out of order')
    for n in LANES:
        for f in ('HALT.json','PENDING.json'):
            require(not (r/n/f).exists(),'unresolved '+n)
    item=receipt(r,i,h['digest'])
    out=r/'commits'/f'{i:04}.json'
    require(not out.exists(),'duplicate')
    save(out,item)
    save(anchor,dict(run=h['run'],slot=i,digest=sha(out.read_bytes())))
    save(r/'heartbeat.json',dict(slot=i,epoch=time.time(),status=read(r/'rounds'/f'{i:04}.json')['status']))
def overdue(w,now):
    return min(w['slots']-1,int((now-w['start']-85)//w['step']))
def validate(r,anchor):
    # This anchor is outside all exports. Never infer a current head from an old backup.
    h=read(anchor)
    start=sha((r/'window.json').read_bytes())
    require(h['run']==start,'wrong window')
    require(not list(r.rglob('*.tmp')) and not any(list(r.rglob(x)) for x in ('PENDING.json','HALT.json')),'unresolved files')
    prev=start
    expected={n:set() for n in ('rounds','started','market','commits',*LANES)}
    for i in range(h['slot']+1):
        f=r/'commits'/f'{i:04}.json'
        require(receipt(r,i,prev)==read(f),'evidence changed')
        for p in paths(r,i)+[f]:expected[p.parent.name].add(p.name)
        prev=sha(f.read_bytes())
    require(prev==h['digest'],'head mismatch')
    for n,names in expected.items():
        require({x.name for x in (r/n).glob('*.json')}==names,'extra or missing '+n)
    for n in LANES:
        gz={x.stem+'.json' for x in (r/n).glob('*.gz')}
        require(gz<=expected[n] and (not expected[n] or max(expected[n]) in gz),'unmatched state '+n)
        for fn in gz:
            require(sha((r/n/fn).with_suffix('.gz').read_bytes())==read(r/n/fn)['sha'],'corrupt snapshot')
    return h
def preflight(r,anchor):
    from audit import audit
    from run import previous,GROUPS
    tools()
    h=validate(r,anchor)
    report=audit()
    tips=set()
    for n,g in GROUPS.items():
        x=report['lanes'][n]
        tips.add(x['last'])
        require(not x['pending'] and not x['halted'],'ledger held')
        with clone(g,previous(r/n,g),control=n=='control') as a:
            require((a.nonce(),a.worker.remaining,a.balances())==(x['nonce'],x['remaining'],x['balances']),'cannot verify state')
    require(len(tips)==1,'divergent tips')
    return h
