from collect import *
import subprocess
actor='0x000000000000000000000000000000000000beef'
# Fixed public dry-run actor and ERC20 override slots previously derived by
# cast keccak, for this exact Base profile only. No persistent approvals.
bal='0x52a7c11e5c843e01fe680ddfecc8a7cbfa7d83050e35bcc25550048474a4377d'
allowance={'0x682f3a053b0260dad4ebeee3924b1618b330a200': '0xbb6453b8452741fe670de1351a75ee2fbf532679d2a520f61a2a5ec895bb495a', '0xe0fc0566adcd6b83149874619a1fafdf3345144f': '0x6f7da127865a2d7350b79280be7a25d0a5f62191d06e4f1192e955608c86afb0', '0x97c521d21468022e205d8a57b2fcaee33d6714d6': '0xc413ccedf83706c3b5f59ed01c01a1a9e181b785d6e77e3cad0b8fb8ab4b9099'}
def simulated(spender):
    return {config[k]:dict(stateDiff={bal:'0x'+hex(10**13)[2:].zfill(64),allowance[config[spender]]:'0x'+'f'*64}) for k in ['underlying','usd']}
over={config[k]:simulated(k) for k in ['controller','strategy','pairRouter']}
def quote(to,data,num):
    p=[{'to':to,'data':data,'from':actor},num]
    if data[:10] in ['0x00a9fae0','0x5253baae','0x0176cb45']:p+=[over[to]]
    return ('eth_call',p)
def request(q):
    for n in range(4):
        try:
            values=batch(q)
            if all(('result'in x and x['result'] is not None) or 'revert' in str(x.get('error','')).lower() for x in values):
                return [v['result'] if 'result' in v else {'error':v['error']} for v in values]
            print('rpc',str(next(x for x in values if 'error'in x))[:90],flush=True)
        except Exception as e:print(type(e).__name__,str(e)[:92],flush=True)
        time.sleep(3+3*n)
    raise ValueError("incomplete RPC read")
def pin(row, folder=None, name=None):
    p=row['planner']
    b=int(p['block'])
    folder=folder or R/'vectors'
    folder.mkdir(exist_ok=True,parents=True)
    out=folder/(name or f'{b}.json')
    if out.exists():return
    assert p['router'].lower()==config['pairRouter']
    tag=hex(b)
    plan=list(map(int,p['order'].values()))
    header=('eth_getBlockByNumber',[tag,False])
    keys=list(json.loads((folder.parent/'market.json').read_text())['calls'])
    keys=[k for k in keys if k.split('/')[1] not in ['0x2e719f5d','0xf37e531a']]
    calls=[quote(*k.split('/'),tag) for k in keys]
    q=quote(config['controller'],'0x00a9fae0'+('%064x'*4)%(plan[4],plan[5],0,0),tag)
    order=[int(config[k],16)for k in ['usdVault','jrVault','strategy']]+plan+[0,0,0,2**256-1,0,2**256-1,1]
    router=quote(config['pairRouter'],'0x0176cb45'+('%064x'*16)%tuple(order),tag)
    a=request([header]+calls[:12]);time.sleep(1.25)
    z=request(calls[12:]+[q,router,header])
    assert a[0]['hash']==z[-1]['hash']
    row.update(hash=a[0]['hash'],timestamp=a[0]['timestamp'],calls=dict(zip(keys,a[1:]+z[:-3],strict=True)),mint=z[-3],router=z[-2])
    print(b,'mint',str(row['mint'])[:20],'router',str(row['router'])[:55],flush=True)
    out.write_text(json.dumps(row))
def rows():
    for i in [0,5,10,18,1,6,3,7,12,15,19,4,8,13,16,21,9,2,11,14,17,20,22]:
        f=R/'planner'/f'{i}.json'
        if f.exists():yield json.loads(f.read_text())
    for x in json.loads((R.parent/'project/evidence/base-automatic-quoting.json').read_text()):
        yield dict(request=x['request'],planner=x['response'],bps=int(x['request']['jrShare'])//10**14 if 'jrShare' in x['request'] else None)
if __name__=='__main__':
    for row in rows():
        try:pin(row)
        except Exception as e:print('pin issue',str(e)[:130],flush=True)
        time.sleep(1.5)
