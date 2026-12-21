"""Package committed rows plus only the matching latest states. Never touch the runner."""
from audit import audit,ROOT,R,GROUPS,read,sha,tstr
from pathlib import Path
import json,sys,zipfile,time,hashlib

def archive(dest,items):
    assert not dest.exists()
    with zipfile.ZipFile(dest,'x',compression=zipfile.ZIP_DEFLATED,compresslevel=5) as z:
        sums=[]
        for n,v in sorted(items.items()):
            b=v.read_bytes() if isinstance(v,Path) else v
            z.writestr(n,b,compress_type=zipfile.ZIP_STORED if n.endswith('.gz') else zipfile.ZIP_DEFLATED)
            sums.append(sha(b)+'  '+n+'\n')
        z.writestr('SHA256SUMS.txt',''.join(sums))
    with zipfile.ZipFile(dest) as z:
        assert len(z.namelist())==len(items)+1 and len(z.namelist())==len(set(z.namelist()))
        for line in z.read('SHA256SUMS.txt').decode().splitlines():
            h,n=line.split('  ',1);assert sha(z.read(n))==h
    print(dest,sha(dest.read_bytes()),dest.stat().st_size)

def checkpoint(dest):
    from guard import validate
    from run import anchor
    before=validate(R,anchor)
    z=audit()
    # Never back up an in-flight round as a successful observation.
    if any(f.name!='runner.lock' and f.suffix=='.tmp' for f in R.rglob('*')):raise RuntimeError('busy')
    if {f.name for f in (R/'started').glob('????.json')} - {f.name for f in (R/'rounds').glob('????.json')}:
        raise RuntimeError('uncommitted slot; keep original evidence for inspection')
    files={str(f.relative_to(ROOT)):f for f in R.rglob('*') if f.is_file() and f.suffix not in ('.gz','.lock','.tmp')}
    for name,x in z['lanes'].items():
        if x['last'] is None:continue
        p=R/name/f"{x['last']:04}.gz"
        assert sha(p.read_bytes())==x['tipSha']
        files[str(p.relative_to(ROOT))]=p
    files['R3_status.json']=json.dumps(z,indent=1).encode()
    files['run3/runner.lock']=b''
    assert max((int(f.stem)for f in (R/'rounds').glob('????.json')),default=-1)<=z['through']
    if before!=validate(R,anchor): raise RuntimeError('head advanced')
    archive(dest,files)
if __name__=='__main__':
    dest=Path(sys.argv[1]).resolve()
    if '--code' in sys.argv:
        files={str(f.relative_to(ROOT)):f for f in ROOT.rglob('*') if f.is_file() and
          f.relative_to(ROOT).parts[0] not in ('run3','R3_status.json','SHA256SUMS.txt') and
          not set(f.relative_to(ROOT).parts).intersection({'.git','node_modules','__pycache__','out','cache'}) and f.suffix not in {'.tmp','.pyc','.locktmp'}}
        archive(dest,files)
    else:checkpoint(dest)
