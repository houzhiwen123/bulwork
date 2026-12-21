import run,audit,tempfile,shutil,copy,os,signal
from pathlib import Path
with tempfile.TemporaryDirectory() as tmp:
 r=Path(tmp)/'run2'
 shutil.copytree(run.R,r)
 run.R=audit.R=r
 a=audit.audit()
 d=r/'control'
 rows=[run.read(p) for p in sorted(d.glob('????.json'))]
 hits=[i for i,v in enumerate(rows) if v['receipt']]
 for i in hits:
  assert run.lane('control','normal',rows[i]['slot'],{},0)=='already recorded'
 assert audit.audit()['lanes']==a['lanes']
 print('replay skipped',hits)
 for mode in ['balance','duplicate','budget']:
  b=copy.deepcopy(rows)
  if mode=='balance':b[hits[0]]['balances']['usdVault']['usd']+=1
  elif mode=='duplicate':b[hits[1]]['result']['txHash']=b[hits[0]]['result']['txHash']
  else:b[-1]['remaining']+=1
  try:audit.reconcile('normal',b)
  except AssertionError:print('blocked',mode)
  else:raise AssertionError(mode)
 for name,g in run.GROUPS.items():
  x=a['lanes'][name]
  with run.clone(g,run.previous(r/name,g),control=name=='control') as c:
   assert c.nonce()==x['nonce'] and c.worker.remaining==x['remaining'] and c.balances()==x['balances']
   print('restored',name)
