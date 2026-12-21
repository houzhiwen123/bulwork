"""R2 only. No creation of new windows, no changing counters or historical rows."""
import shutil,time
from pathlib import Path
from audit import audit,ROOT,previous,R,GROUPS,read,sha
from lab import clone
from run import run
def main():
    from recovery_guard import check
    import argparse
    parser=argparse.ArgumentParser()
    parser.add_argument('--verified-archive',action='store_true')
    args=parser.parse_args()
    s=audit()
    gap=check(s,args.verified_archive,time.time())
    if gap: print('ALERT overdue slots after ledger tip:',gap,flush=True)
    if s['runnerLocked']:raise SystemExit("busy: existing R2 runner")
    if time.time()>=s['window']['end']:raise SystemExit("R2 expired")
    if sha(Path(shutil.which("anvil")).read_bytes())!='cc6b5239d4c0cacc6a5086619eee1e4a9ec6aa7a21bf1df631ebaa7816139d16':raise RuntimeError("verify anvil binary")
    for name,g in GROUPS.items():
        x=s['lanes'][name]
        if x['pending'] or x['halted']:raise RuntimeError("unreconciled "+name)
        data=previous(R/name,g)
        if not data or data[1]['slot']!=x['last']:raise RuntimeError('cannot identify chain tip')
        with clone(g,data) as a:
            if a.nonce()!=x['nonce'] or a.worker.remaining!=x['remaining'] or a.balances()!=x['balances']:raise RuntimeError('tip mismatch')
    run()
if __name__=='__main__':main()
