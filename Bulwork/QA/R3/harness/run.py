"""Bulwork R3 fixed 865 slots. A recovered service may only process current/future slots."""
import sys,fcntl,json,os,math,time,subprocess,traceback,signal
from lab import ROOT,atomic,save,read,clone,initial,sha,PIN
from collect import capture,tstr
from market_diff import replay
from control import demand
R=ROOT/'run3'
import guard
anchor=ROOT.parent/'Bulwork_R3_live_head.json'
GROUPS={'engine':'engine','normal':'normal','control':'normal'}
def previous(d,g):
    files=sorted(d.glob('????.json'))
    if not files:return None
    p=read(files[-1]);raw=(d/(files[-1].stem+'.gz')).read_bytes()
    assert p['group']==g and p['lane']==d.name and p['slot']==int(files[-1].stem)
    assert p['sha']==sha(raw) and p['origin']==PIN[g][0]
    return raw,p
def lane(name,g,i,s,start):
    d=R/name;d.mkdir(exist_ok=True)
    if (d/'HALT.json').exists():return 'quarantined'
    f=d/f'{i:04}.json'
    if f.exists():return 'already recorded'
    pending=d/'PENDING.json'
    try:
        if pending.exists():raise RuntimeError('unreconciled execution; quarantine')
        prev=previous(d,g)
        if prev:
            assert prev[1]['slot']<i and prev[1]['publicBlock']<s['block']
        with clone(g,prev,control=name=='control') as a:
            if i==864 and (d/'0000.json').exists():
                time.sleep(max(0,read(d/'0000.json')['epoch']+259200+0.01-time.time()))
            now=time.time();head=a.head()
            init=prev[1]['baseTime'] if prev else int(head['timestamp'],16)
            assert 0<=now-start-i*300<=130
            save(pending,dict(slot=i,before=head['hash'],stamp=now))
            spot=a.feed(s,init+1+int(now-start))
            stimulus={}
            if name=='control' and i>=1 and (i-1)%97==0:
                sr=(i-1)//97%2==0
                n=2150000 if sr else 6450000
                stimulus=dict(sr=sr,n=n,tx=demand(a,n,sr))
            z=a.step();b=a.head()
            raw=bytes.fromhex(a.request('anvil_dumpState',[])[2:])
            record=dict(group=g,lane=name,slot=i,origin=PIN[g][0],sha=sha(raw),number=int(b['number'],16),hash=b['hash'],
               baseTime=init,localTime=int(b['timestamp'],16),parentSnapshot=prev[1]['sha'] if prev else PIN[g][0],
               journal=read(a.journal),epoch=now,finished=time.time(),spot=spot,price=s['price'],publicBlock=s['block'],
               publicHash=s['hash'],stimulus=stimulus,**z)
            assert record['journal']['remaining']==z['remaining'] and record['journal']['pending'] is None
            atomic(f.with_suffix('.gz'),raw)
            save(f,record);pending.unlink()
            # Only rotating binary cache. Never delete seeds, past events or receipts.
            for old in sorted(d.glob('????.gz'))[:-3]:old.unlink()
            return z['result'].get('direction',z['reason'])
    except Exception:
        save(d/'HALT.json',dict(slot=i,epoch=time.time(),error=traceback.format_exc()))
        return 'HALT'
def get(i,due):
    errors=[]
    for attempt in range(3):
        if time.time()>due+85:break
        try:
            s=capture();s['slot']=i
            save(R/'raw'/f'{i:04}-{attempt}.json',s)
            q=replay(s)
            if not q['match']:raise ValueError('mismatch or incomplete '+str(q)[:200])
            if time.time()>due+115:raise ValueError('late')
            return s,q,errors
        except Exception as e:
            errors.append([time.time(),type(e).__name__,str(e)[:400]])
            if attempt<2:time.sleep(4+attempt*4)
    return None,None,errors
def run():
    R.mkdir(exist_ok=True)
    lock=(R/'runner.lock').open('a')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    guard.tools()
    win=R/'window.json'
    if not win.exists():
        if sys.argv[1:]!=['--new-r3'] or anchor.exists() or any(p.name!='runner.lock' for p in R.iterdir()):raise RuntimeError('missing window')
        for g in PIN:
            with clone(g):pass
        start=math.ceil(time.time())+1
        save(win,dict(start=start,end=start+259200,opened=tstr(start),due=tstr(start+259200),step=300,slots=865))
        h=sha(win.read_bytes())
        save(anchor,dict(run=h,slot=-1,digest=h))
    else:
        if sys.argv[1:]!=['--resume-r3']:raise RuntimeError('existing window, no restart by default')
        if time.time()>=read(win)['end']:raise RuntimeError('expired')
        guard.preflight(R,anchor)
        save(R/'alerts'/f'restart-{time.time_ns()}.json',dict(at=time.time(),type='restart'))
    w=read(win);start=w['start']
    assert w['end']==start+259200 and w['step']==300 and w['slots']==865
    save(R/f'boot-{time.time_ns()}.json',dict(epoch=time.time(),pid=os.getpid(),window=w))
    print(w,flush=True)
    for i in range(865):
        due=start+i*300;f=R/'rounds'/f'{i:04}.json'
        if f.exists():continue
        if time.time()>due+85:
            save(f,dict(slot=i,due=due,status='missed',noticed=time.time()))
            save(R/'alerts'/f'{i:04}.json',read(f))
            guard.commit(R,i,anchor)
            continue
        ready=due
        if i==864 and (R/'market'/'0000.json').exists():
            ready=max(due,read(R/'market'/'0000.json')['request']+259200+0.1)
        while time.time()<ready:time.sleep(min(10,max(0,ready-time.time())))
        if (R/'started'/f'{i:04}.json').exists():
            raise RuntimeError('unresolved partial round')
        save(R/'started'/f'{i:04}.json',dict(slot=i,epoch=time.time(),pid=os.getpid()))
        s,q,errors=get(i,due)
        row=dict(slot=i,due=due,wall=tstr(time.time()),status='market_error',errors=errors)
        if s:
            save(R/'market'/f'{i:04}.json',s)
            row.update(status='sampled',comparison=q,lanes={name:lane(name,g,i,s,start) for name,g in GROUPS.items()})
        row['finished']=time.time();save(f,row)
        if not s or errors:save(R/'alerts'/f'{i:04}.json',row)
        guard.commit(R,i,anchor)
        print(row['wall'],i,row['status'],row.get('lanes'),errors,flush=True)
        if s and i%12==0 and i<864:
            d=R/'hourly'/f'{i//12:02}'
            save(d/'market.json',s)
            with (d/'read.log').open('x') as output:
                try:
                    z=subprocess.run([sys.executable,'-B',str(ROOT/'harness/quotes.py'),str(d)],stdout=output,stderr=subprocess.STDOUT,timeout=max(1,due+280-time.time()))
                    rc=z.returncode
                except Exception:
                    traceback.print_exc(file=output);rc=-1
            save(d/'status.json',dict(returncode=rc,finished=time.time()))
            if rc:save(R/'alerts'/f'quote-{i:04}.json',read(d/'status.json'))
    from audit import audit
    guard.validate(R,anchor)
    save(R/'final.json',audit())
if __name__=='__main__':run()
