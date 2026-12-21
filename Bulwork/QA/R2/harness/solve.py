from pin import *
from collections import Counter
def main(folder=R, modes=None, minimum=None):
    cache=folder/'simulation.json'
    if not cache.exists():cache.write_text('{}')
    data=json.loads(cache.read_text())
    modes=modes or sys.argv[1:] or ['orders']
    for i in range(130):
        out=json.loads(subprocess.check_output(['node',str(R/'calc.mjs')]+modes,cwd=folder))
        (folder/('results-'+modes[0]+'.json')).write_text(json.dumps(out['result'],indent=1))
        add=out['missing']
        print(i,len(out['result']),len(add),Counter(x.get("error",str(x.get("match"))) for x in out["result"]),flush=True)
        if not add:
            if minimum is not None and len(out['result'])<minimum:raise ValueError('missing orders')
            return out["result"]
        for n in range(0,len(add),12):
            part=add[n:n+12]
            inputs=[]
            for key in part:
                tag,addr,calldata=key.split('/')
                assert addr in config.values() and calldata[:10] in ['0x00a9fae0','0x5253baae','0x0176cb45']
                inputs.append(quote(addr,calldata,tag))
            for k,v in zip(part,request(inputs),strict=True):data[k]=v
            temp=cache.with_suffix('.tmp')
            temp.write_text(json.dumps(data))
            temp.replace(cache)
            time.sleep(1.35)
    raise RuntimeError('quote replay did not converge')
if __name__=='__main__':main()
