"""Run the isolated guard and interruption checks using the matching data package."""
from pathlib import Path
import subprocess, tempfile, shutil, sys
qa=Path(__file__).resolve().parent
if not (qa/'seed/normal/state.json').is_file():
    sys.exit('Missing Bulwork_Base_TestData_20261222.zip contents under Bulwork/QA/seed')
with tempfile.TemporaryDirectory(prefix='bulwork-check-') as temp:
    p=Path(temp)
    shutil.copytree(qa.parent/'Base',p/'project',ignore=shutil.ignore_patterns('node_modules','cache','out','.git'))
    shutil.copytree(qa/'seed',p/'seed')
    shutil.copytree(qa/'R3/harness',p/'harness')
    for f in ('guard_test.py','crash_test.py'):
        subprocess.run([sys.executable,'-B',str(p/'harness'/f)],cwd=p,check=True)
