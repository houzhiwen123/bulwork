"""Offline assertions for the observations completed so far. Do not combine clocks."""
from pathlib import Path
import json
import subprocess
from collections import Counter
from collect import R
def summary(rows):
    ok=('match','bounds','notes','feeMatch','shareMatch')
    return dict(orders=len(rows),uniqueBlocks=len({r['block']for r in rows}),
                exact={k:sum(r.get(k) is True for r in rows)for k in ok},
                errors=[r for r in rows if not all(r.get(k) is True for k in ok)],
                plannerVsRouter=[r for r in rows if r.get('stale')],
                nonzeroSimulatedFees=sum(int(r.get('fees',0))>0 for r in rows))
if __name__=='__main__':
    actual=json.loads(subprocess.check_output(['node','calc.mjs','orders','capacity'],cwd=R))
    assert not actual['missing']
    all_rows=actual['result']
    assert all_rows==json.loads((R/'results-orders.json').read_text())
    report=summary(all_rows)
    bad=[r for r in json.loads((R/'before-orders.json').read_text()) if r.get('match') is False]
    report['preFixMismatchBlocks']=[r['block'] for r in bad]
    assert len(bad)==4 and not report['errors'] and len(all_rows)==41
    assert len(report['plannerVsRouter'])==1 and report['plannerVsRouter'][0]['block']=='71900372'
    assert report['plannerVsRouter'][0]['reference']!=report['plannerVsRouter'][0]['publishedOutput']
    assert report['plannerVsRouter'][0]['reference']==report['plannerVsRouter'][0]['returned']
    print(json.dumps(report,indent=1))
