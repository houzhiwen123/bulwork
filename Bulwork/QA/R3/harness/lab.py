"""Ephemeral clones of the two pinned local terminal snapshots. No keys or wallet."""
import contextlib, gzip, hashlib, json, math, os, socket, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'project'))
from keeper.base_inventory import _encode
from keeper.base_maker import BaseMaker
from keeper.rpc import HttpJsonRpcClient
from collect import config
if not __debug__: raise RuntimeError('do not disable checks')
PIN={
'engine':('93ae743cc13a61164382cefeb5d2aea9abf488767afc8ebaf1c29b3d490bfb23','92d22bef82770ef800ed7e57d8f6192d1b2cf1cd3b04a294e9a5e42684e695b2',741,0,10000000000),
'normal':('b7ee020b2ee74f66aac1ec858f9914e400501ff790682d500be4ba557e37f87f','70c5324f7963ab2e6e213e88bbaf5aebd285086ee972b7b297b57c3dbbc47d8e',755,3,8762412747)}
GENESIS='0x98bbbc9fea321a4d14891744f6d279562803d25a2053561927366270c5afb39a'
INV='0x2cd17f07dea644ca7f172f44617256b4474fcd64'
sha=lambda b:hashlib.sha256(b).hexdigest()
def read(f): return json.loads(f.read_bytes())
def atomic(f,b):
    f.parent.mkdir(parents=True,exist_ok=True)
    tmp=f.with_suffix(f.suffix+'.tmp')
    with tmp.open('wb') as w:
        w.write(b);w.flush();os.fsync(w.fileno())
    os.replace(tmp,f)
    fd=os.open(f.parent,os.O_DIRECTORY)
    try: os.fsync(fd)
    finally: os.close(fd)
def save(f,obj):atomic(f,json.dumps(obj,sort_keys=True,ensure_ascii=False).encode())
def initial(g):
    d=ROOT/'seed'/g
    h,_,n,nonce,rem=PIN[g]
    w=read(d/'window.json');q=read(d/'state.json')
    assert w['address']==INV and w['chainId']==31337 and w['budget']==10**10
    assert q['nonce']==nonce and q['remaining']==rem
    return bytes.fromhex(q['state'][2:]),dict(group=g,sha=h,number=n,nonce=nonce,remaining=rem,
        balances=read(ROOT/'seed/flow-869.json')['groups'][g]['final'],journal=read(d/'maker.json'))
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args):raise RuntimeError("no redirects")
urllib.request.install_opener(urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect()))
class Local(HttpJsonRpcClient):
    def request(self,method,args):
        assert self.proc.poll() is None and self.url==self.bound
        assert method in {'eth_getBlockByNumber','eth_chainId','web3_clientVersion','eth_getTransactionReceipt',
           'eth_getTransactionByHash','eth_call','eth_getTransactionCount','eth_blockNumber','anvil_dumpState',
           'evm_mine','anvil_mine','anvil_setStorageAt','eth_getStorageAt','evm_setNextBlockTimestamp','eth_sendTransaction'}
        if method in {'anvil_setStorageAt','eth_sendTransaction','evm_mine','anvil_mine','evm_setNextBlockTimestamp'}:
            assert self.ready and super().request('eth_chainId',[])=='0x7a69'
        if method=='anvil_setStorageAt':assert args[:2]==[self.c['dexPool'],'0x0']
        if method=='eth_sendTransaction':
            tx=args[0]
            assert tx['from'].lower()==self.admin.lower() and tx.get('value','0x0')=='0x0'
            targets={INV,self.c['underlyingOracle'].lower()}
            if self.control:targets.update(self.c[k].lower() for k in ('underlying','controller'))
            assert tx['to'].lower() in targets
        return super().request(method,args)
    def head(self):return self.request('eth_getBlockByNumber',['latest',False])
    def words(self,k,data):
        s=self.request('eth_call',[dict(to=self.c[k],data='0x'+data),'latest'])[2:]
        assert len(s)>0 and len(s)%64==0
        return [int(s[j:j+64],16) for j in range(0,len(s),64)]
    def balances(self):
        return {k:{t:self.words(t,'70a08231'+_encode(int(self.c[k],16)))[0] for t in ['usd','underlying','perpJr','perpSr']} for k in ['worker','usdVault','jrVault']}
    def nonce(self):return self.words('worker','affed0e0')[0]
    def send(self,k,data):
        tx={'from':self.admin,'to':self.c[k],'gas':'0x989680','data':'0x'+data}
        self.request('eth_call',[tx,'latest'])
        h=self.request('eth_sendTransaction',[tx]);self.request('anvil_mine',[1])
        rc=self.request('eth_getTransactionReceipt',[h])
        assert rc['status']=='0x1' and rc['transactionHash']==h
        return h
    def feed(self,s,ts):
        assert int(self.head()['timestamp'],16)<ts
        def word(k,sig):return int(s['calls'][config[k].lower()+'/0x'+sig][2:66],16)
        assert s['chain']==8453 and 0<=time.time()-s['timestamp']<=180 and s['price']>0 and not s['errors']
        assert not any(word(k,sig) for k,sig in [('controller','917b7b42'),('usdVault','5c975abb'),('jrVault','5c975abb')])
        spot=word('strategy','e64b5b05'+config['underlying'][2:].zfill(64)+config['usd'][2:].zfill(64))
        sqrt=math.isqrt((1<<192)*10**20//spot)
        assert 0<sqrt<2**160
        self.request('evm_setNextBlockTimestamp',[ts])
        old=int(self.request('eth_getStorageAt',[self.c['dexPool'],'0x0','latest']),16)
        self.request('anvil_setStorageAt',[self.c['dexPool'],'0x0','0x'+_encode(old>>160<<160|sqrt)])
        self.send('underlyingOracle','91b7f5ed'+_encode(s['price']))
        assert self.words('underlyingOracle','27c17194')==[s['price']] and self.words('dexPool','8db791d2')==[sqrt]
        assert int(self.head()['timestamp'],16)==ts
        return spot
    def step(self):
        before=self.balances();n=self.nonce();rem=self.worker.remaining
        cap=self.words('usdVault','2e719f5d');terms=self.words('usdVault','f37e531a')
        minimum=self.words('usdVault','9ce558dd')[0]
        session=self.words('usdVault','ae476d7b')
        result=self.worker.tick()
        a=self.balances();na=self.nonce();ra=self.worker.remaining
        assert self.worker.pending is None and not any(a['worker'].values())
        receipt=None;reason=result.get('reason')
        if result['status']=='settled':
            assert result['nonce']==n and na==n+1 and 0<=ra<rem
            receipt=self.request('eth_getTransactionReceipt',[result['txHash']])
            assert receipt['status']=='0x1' and receipt['to'].lower()==INV
            z=result['settlement']; mint=result['direction']=='mint'
            change=a['usdVault']['usd']-before['usdVault']['usd']
            assert change==(-z['netUsdc'] if mint else z['receivedUsdc'])
            assert (a['usdVault']['perpSr']-before['usdVault']['perpSr'])*(1 if mint else -1)>0
        else:
            assert before==a and na==n and ra==rem
            if not reason:
                reason=diagnose(cap,minimum,session,before['usdVault'],rem)
        return dict(before=before,balances=a,nonceBefore=n,nonce=na,remainingBefore=rem,remaining=ra,capacity=cap,
            minimum=minimum,terms=terms,session=session,result=result,reason=reason,receipt=receipt)
def diagnose(cap,minimum,session,v,rem):
    if rem*10**12<minimum:return 'operator_limit'
    if 1047835644900000000<=cap[3]<=1059242161600000000:return 'within_band'
    if not cap[2] and not v['perpSr']:return 'no_SR_inventory'
    if cap[2] and v['usd']*10**12<minimum:return 'cash_below_minimum'
    if cap[0]*cap[1]//10**8<minimum:return 'capacity_below_minimum'
    if session[0] and session[1]!=cap[2]:return 'opposite_session'
    if session[2]<minimum:return 'session_budget'
    return 'other_no_executable_lot'
@contextlib.contextmanager
def clone(g,previous=None,control=False):
    raw,p=previous if previous else initial(g)
    file=ROOT/'seed'/g/'manifest.json'
    assert p['group']==g and sha(raw)==p['sha'] and sha(file.read_bytes())==PIN[g][1]
    m=read(file);j=p['journal']
    assert j['binding']['genesis']==GENESIS and j['binding']['limit']==10**10 and j['pending'] is None
    with tempfile.TemporaryDirectory(prefix='p0-') as d:
        path=Path(d);(path/'state.json').write_bytes(gzip.decompress(raw));save(path/'maker.json',j)
        with socket.socket() as s:s.bind(('127.0.0.1',0));port=str(s.getsockname()[1])
        proc=subprocess.Popen(['anvil','--silent','--load-state',str(path/'state.json'),'--no-mining','--host','127.0.0.1',
            '--port',port,'--chain-id','31337','--auto-impersonate','--gas-limit','1000000000','--timestamp','1800000000'],cwd=d,stdout=subprocess.DEVNULL)
        try:
            url='http://127.0.0.1:'+port;m['rpcUrl']=url
            a=Local(url,30);a.proc=proc;a.bound=url;a.control=control;a.ready=False
            a.c=dict(m['contracts'],worker=INV);a.admin=m['roles']['admin'];a.journal=path/'maker.json'
            assert int(a.admin,16)==int(m['roles']['keeper'],16)==0xA11CE
            for i in range(200):
                if proc.poll() is not None:raise RuntimeError('anvil unavailable')
                try:
                    with socket.create_connection(('127.0.0.1',int(port)),timeout=.2):break
                except OSError:time.sleep(.05)
            assert a.request('eth_getBlockByNumber',['0x0',False])['hash']==GENESIS
            head=a.head()
            assert int(head['number'],16)==p['number'] and head['hash']==p.get('hash',head['hash'])
            a.worker=BaseMaker(a,m,INV,10**10,execute_local=True,state_path=a.journal)
            assert a.worker.remaining==j['remaining']==p['remaining'] and a.nonce()==p['nonce']==(0 if j['last'] is None else j['last']+1)
            assert a.balances()==p['balances'] and not any(p['balances']['worker'].values())
            assert a.request('eth_getTransactionCount',[a.admin,'latest'])==a.request('eth_getTransactionCount',[a.admin,'pending'])
            a.ready=True
            yield a
        finally:
            if proc.poll() is None:proc.terminate()
            try:proc.wait(timeout=4)
            except subprocess.TimeoutExpired:proc.kill();proc.wait()
if __name__=='__main__':
    for g in PIN:
        with clone(g,control=True) as a:
            print(g,a.head()['timestamp'],a.nonce(),a.balances(),a.step()['reason'])
