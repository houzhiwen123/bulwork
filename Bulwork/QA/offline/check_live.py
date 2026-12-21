"""Read the two distinct local chains from committed snapshots, without any RPC writes."""
import sys,json,gzip,hashlib
from pathlib import Path
R=Path(__file__).resolve().parent
sys.path.insert(0,str(R.parent/'project'))
from keeper.settlement import inventory_mint_summary,inventory_redeem_summary
from collect import tstr,time

def audit(d):
    folder=R/d
    def read(stem):return json.loads((folder/(stem+'.json')).read_text())
    m=read('manifest');w=read('window');j=read('maker');q=read('state')
    c=m['contracts']
    rows=[json.loads(r) for r in (folder/'events.jsonl').read_text().splitlines()]
    ticks={r['tick']:r for r in rows}
    assert list(ticks)==sorted(r['tick']for r in rows)
    assert w['chainId']==m['chainId']==j['binding']['market']['chain']==31337
    assert j['binding']['market']['inventory'].lower()==w['address'].lower()
    assert w['budget']==j['binding']['limit']
    state=bytes.fromhex(q['state'][2:]);a=json.loads(gzip.decompress(state))
    blocks={int(b['header']['number'],16):b for b in a['blocks']}
    assert blocks[1]['header']['parentHash']==j['binding']['genesis']
    assert ticks[q['tick']]['remaining']==q['remaining'] and ticks[q['tick']]['nonceAfter']==q['nonce']
    assert not j['pending']
    nonce=0;cash=w['budget'];transactions=[];gaps=[]
    prev=-1
    for r in rows:
        if r['tick']>prev+1:gaps.append([prev+1,r['tick']-1])
        prev=r['tick']
        assert r.get('nonceBefore',nonce)==nonce
        x=r.get('result',{})
        if x.get('status')=='settled':
            assert x['nonce']==nonce
            nonce+=1
            tx,=[t for t in a['transactions'] if t['info']['transaction_hash']==x['txHash']]
            bh=tx['block_hash'];idx=tx['block_number']
            if idx+1 in blocks:assert blocks[idx+1]['header']['parentHash']==bh
            assert tx['info']['to'].lower()==w['address'].lower()
            if nonce==q['nonce']:assert bh==j['anchor']['hash'] and x['txHash']==j['anchor']['txHash']
            rec=tx['receipt']
            rec.update(transactionHash=x['txHash'],blockHash=bh,blockNumber=hex(idx))
            for i,log in enumerate(rec['logs']):log.update(logIndex=hex(i),transactionHash=x['txHash'],blockHash=bh,blockNumber=hex(idx))
            f={'mint':inventory_mint_summary,'redeem':inventory_redeem_summary}[x['direction']]
            detail=f(rec,c,w['address'],x['txHash'],bh,venue=c['dexStrategy'],pool=c['dexPool'])
            assert detail==x['settlement']
            if x['direction']=='mint':cash-=detail['grossUsdc']
            else:cash-=max(detail['receivedUsdc'],(detail['usedWad']+10**12-1)//10**12)
            transactions.append(dict(txHash=x['txHash'],blockHash=bh,nonce=x['nonce'],direction=x['direction'],verified=detail))
        assert r.get('nonceAfter',nonce)==nonce and r.get('remaining',cash)==cash
    assert j['remaining']==cash==q['remaining'] and q['nonce']==nonce and (j['last'] is None if not nonce else j['last']==nonce-1)
    assert len(set(t['txHash']for t in transactions))==nonce
    return dict(last=rows[-1]['wall'],count=len(rows),lastTick=prev,missingInclusive=gaps,stateTick=q['tick'],stateSHA256=hashlib.sha256(state).hexdigest(),nonce=nonce,remaining=cash,receipts=transactions,genesis=j['binding']['genesis'])
if __name__=='__main__':
    print(json.dumps(dict(at=tstr(time.time()),engine=audit('engine'),normal=audit('normal')),indent=1))
