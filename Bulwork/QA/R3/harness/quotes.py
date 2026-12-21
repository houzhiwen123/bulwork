import sys
from planner import observe
from hourly_compare import compare
from lab import read,save,Path
f=Path(sys.argv[1]).resolve()
observe(f,[(10000000,0,None),(10000000,0,7800)])
compare(f)
