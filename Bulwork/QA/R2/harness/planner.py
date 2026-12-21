from collect import *
def observe(folder,tests):
    folder.mkdir(parents=True,exist_ok=True)
    for i,(btc,usd,bps) in enumerate(tests):
        out=folder/(str(i)+'.json')
        if out.exists():continue
        body=dict(underlyingAmtIn=str(btc),usdAmtIn=str(usd))
        if bps is not None:body['jrShare']=str(bps*10**14)
        try:
            res=requests.post('https://api.2factor.finance/2factor/base/keepers/plan/deposit',json=body,timeout=22,allow_redirects=False)
            print(i,btc,usd,bps,res.status_code,res.text[:110],flush=True)
            if res.status_code==429:break
            if res.ok:
                answer=res.json()
                assert answer['network']=='base' and int(answer['block'])>0
                out.write_text(json.dumps(dict(time=tstr(time.time()),request=body,planner=answer,bps=bps)))
        except Exception as e:print('quote failed',str(e)[:100],flush=True)
        time.sleep(1.5)
if __name__=='__main__':
    tests=[(n,0,None) for n in [10000000,100000,1000000,5000000,20000000,50000000,100000000,200000000,500000000,1000000000]]+[(0,x,None) for x in [100000000,1000000000,10000000000,50000000000]]+[(10000000,1000000000,b) for b in [None,7200,7800,5000,10000]]+[(10000000,0,b) for b in [7200,7800,5000,10000]]
    observe(R/'planner',tests)
