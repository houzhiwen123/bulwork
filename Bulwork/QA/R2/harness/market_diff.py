"""Recompute BaseSessionUsd.rebalanceCapacity using recorded public reserves, not local test balances."""
from collect import R, config, json
W=10**18
TARGET=1_053_564_994_000_000_000
LOW=1_047_835_644_900_000_000
HIGH=1_059_242_161_600_000_000
def replay(r):
    def words(name,sig,count):
        h=r['calls'][config[name]+'/0x'+sig]
        if not isinstance(h,str) or len(h)<2+64*count:raise ValueError('missing state')
        return [int(h[t:t+64],16)for t in range(2,2+64*count,64)]
    try:
        if r.get('errors') or r['chain']!=8453 or not r['price']:raise ValueError('invalid snapshot')
        actual=words('usdVault','2e719f5d',10)
        terms=words('usdVault','f37e531a',8)
        ratio,=words('controller','d0b976d1',1)
        ss,sv,sm,js,jv,jm=words('controller','f1238945',6)
        target,=words('usdVault','97337835',1)
        cash,=words('usdVault','048e1399',1)
        sr,=words('usdVault','77b2ad30',1)
        price=r['price']
        dr=(jv*W//sv)*W//ratio if sv else (1<<120)-1
        mint=int(dr>TARGET)
        available=cash*10**20//price if mint else (sr*sv//ss if ss else 0)
        cap=0 if LOW<=dr<=HIGH else min(available,sv*abs(dr-TARGET)//TARGET)
        calculated=[cap,price,mint,dr,ss,sv,sm,js,jv,jm]
        consistent=(actual==calculated and target==TARGET)
        buy,sell=terms[2:4],terms[6:]
        if cap==0:consistent=consistent and buy==sell==[0,0]
        return dict(block=r['block'],hash=r['hash'],slot=r['slot'],match=consistent,computed=calculated,
                    reference=actual,referenceTarget=target,referenceBuy=buy,referenceSell=sell)
    except (ValueError,KeyError,ZeroDivisionError,TypeError)as e:
        return dict(slot=r.get('slot'),match=False,error=str(e)[:100])
def market_summary(series):
    out=[replay(r)for r in series]
    return dict(checked=len(out),different=[r for r in out if not r['match']],
                positiveCapacity=sum(r.get('reference',[0])[0]>0 for r in out))
if __name__=='__main__':
    data=[json.loads(p.read_text()) for p in sorted((R/'raw').glob('[0-9][0-9][0-9][0-9].json'))]
    print(json.dumps(market_summary(data),indent=1))
    print(json.dumps([replay(r)for r in data],indent=1))
