"""Independent public-only fallback. No orders. Must never count toward live acceptance."""
import time,fcntl
from lab import ROOT,save,read
from collect import capture
from market_diff import replay
d=ROOT/'run2'
lock=(d/'runner.lock').open('a')
fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
s=read(d/'window.json')['start']
assert s==1797834104
for i in range(865):
    due=s+300*i
    if time.time()>due+85 or (d/'rounds'/f'{i:04}.json').exists():continue
    time.sleep(max(0,due-time.time()))
    try:
        r=capture();r['slot']=i
        obj=dict(source=r,comparison=replay(r))
    except Exception as e:obj=dict(error=str(e)[:300])
    save(d/'readonly'/f'{i:04}-{time.time_ns()}.json',obj)
