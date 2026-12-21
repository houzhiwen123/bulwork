from run import R,anchor,read,save,tstr
from audit import audit
from guard import validate,overdue
import time,json
r=audit()
now=time.time()
w=r['window']
try:
    head=validate(R,anchor)
    print('verified',head)
    print('past cutoff without committed result',max(0,overdue(w,now)-head['slot']))
except Exception as e: print('INCOMPLETE OR WRITING',str(e))
print(json.dumps({k:r[k] for k in ('checked','window','runnerLocked','market','planner','continuousPass','quotePass','observedBothNatural')},indent=1))
for n,v in r['lanes'].items():print(n,{k:v[k] for k in ('last','count','nonce','remaining','counts','pending','halted','unique')})
print('alerts',len(list((R/'alerts').glob('*.json'))))
