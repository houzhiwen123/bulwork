import shutil,subprocess,sys,tempfile
from lab import clone,ROOT,Path,PIN
result=0
with tempfile.TemporaryDirectory(prefix="exit-local-") as d:
    p=Path(d);project=ROOT/'project'
    for f in ('local18','test','src'): (p/f).mkdir()
    shutil.copytree(project/'lib',p/'lib')
    shutil.copy(project/'foundry.toml',p)
    shutil.copy(project/'local18/LocalExit.sol',p/'local18')
    shutil.copy(ROOT/'tests/Exit.t.sol',p/'test')
    for g in PIN:
        with clone(g,control=True) as a:
            first=a.head()['hash']
            r=subprocess.run(['forge','test','--offline','--use',shutil.which('solc-0.8.24-verified'),'--chain-id','31337',
              '--no-storage-caching','--fork-url',a.url,'--fork-block-number',str(PIN[g][2]),'-vvv']+sys.argv[1:],
              stdout=subprocess.PIPE,stderr=subprocess.STDOUT,cwd=d)
            assert first==a.head()['hash']
            (ROOT/'proofs'/('exit-'+g+'.log')).write_bytes(r.stdout)
            print(g,first,r.returncode)
            print('\n'.join(x[:150] for x in r.stdout.decode().splitlines() if 'FAIL' in x or 'Logs' in x or 'sats' in x or 'Suite result' in x or 'Error' in x)[:1100])
            result|=r.returncode
sys.exit(result)
