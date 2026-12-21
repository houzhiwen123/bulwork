// Internal, read-only quote adapter. All contracts and the node are taken from
// the verified deployment. Never let an HTTP caller select a call or a sender.
import {keccak_256} from "@noble/hashes/sha3";
import {decodePair} from "./src/base-pair.js";
import {quoteBasis,projectedLegs,simulatedFee,sharesForCards,findLimits} from "./src/keeper-live.js";
import {requireLoopbackRpc} from "./runtime.mjs";

const actor="0x000000000000000000000000000000000000beef";
const word=n=>BigInt(n).toString(16).padStart(64,"0");
const slot=(a,b)=>"0x"+Buffer.from(keccak_256(Buffer.from(word(a)+word(b),"hex"))).toString("hex");
const business=new Set(["0xbbb27b39","0xbb55fd27","0x07380a2e","0x8f61fa9a","0xb3d197c4","0x237af6f0","0x312f6ffa","0x00219cf1"]);
const max=(1n<<256n)-1n;
const balance=10n**13n;
const cbBTC="0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
function memo(map,key,fn,size) {
  if(map.has(key)) return map.get(key);
  if(map.size>=size) map.delete(map.keys().next().value);
  const value=fn().catch(e=>{if(map.get(key)===value) map.delete(key);throw e;});
  map.set(key,value);
  return value;
}

export async function createSnapshot(meta,s,url,fetchImpl=fetch) {
  const node=requireLoopbackRpc(url);
  const c=meta.contracts;
  const block="0x"+meta.blockNumber.toString(16);
  const base=c.underlying.toLowerCase()===cbBTC?9n:0n;
  // Temporary eth_call overrides only. Validate both mapping slots by reading
  // them back, including on a local Base fork. Nothing persists on the node.
  const override={[c.underlying]:{stateDiff:{
    [slot(actor,base)]:"0x"+word(balance),
    [slot(c.controller,slot(actor,base+1n))]:"0x"+word(max)
  }}};
  let id=0;
  async function rpc(method,params,allowBusiness=false) {
    const requestId=++id;
    const res=await fetchImpl(node,{method:"POST",redirect:"error",signal:AbortSignal.timeout(5000),
      headers:{"content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:requestId,method,params})});
    if(!res.ok) throw new Error("Quote node unavailable");
    const data=await res.json();
    if(data.id!==requestId || data.jsonrpc!=="2.0") throw new Error("Invalid RPC response");
    if(data.error) {
      const code=data.error.data?.slice?.(0,10)?.toLowerCase();
      if(allowBusiness && business.has(code)) return {reason:code};
      throw new Error("Simulation failed "+(code||""));
    }
    if(data.result==null) throw new Error("Missing quote");
    return data.result;
  }
  const call=(to,data,allow=false,diff=override)=>rpc("eth_call",[{to,from:actor,data},block,diff],allow);
  async function verify() {
    const [chain,head]=await Promise.all([rpc("eth_chainId",[]),rpc("eth_getBlockByNumber",[block,false])]);
    if(BigInt(chain)!==BigInt(meta.chainId) || head.hash?.toLowerCase()!==meta.blockHash ||
      BigInt(head.number)!==BigInt(block)) throw new Error("Stale market block");
  }
  await verify();
  const [bal,auth]=await Promise.all([call(c.underlying,"0x70a08231"+word(actor)),
    call(c.underlying,"0xdd62ed3e"+word(actor)+word(c.controller))]);
  if(decodePair(bal,1)[0]!==balance || decodePair(auth,1)[0]!==max) throw new Error("Unsupported token simulation");
  const calls=new Map(),manual=new Map();
  const simulate=(sr,jr)=>memo(calls,sr+"/"+jr,async()=>{
    if(sr+jr>balance) throw new Error("Quote out of range");
    const r=await call(c.controller,"0x00a9fae0"+word(sr)+word(jr)+word(0)+word(0),true);
    if(r.reason) return r;
    const [,,srRate,,jrRate]=decodePair(r,6);
    return {srRate,jrRate};
  },1024);
  const limits=await findLimits(s,sharesForCards(s),simulate);
  await verify();
  const quote=async(input,mode)=>{
    const {sats,bps}=quoteBasis(s,input,mode);
    const legs=projectedLegs(s,bps,sats);
    if(s.paused || (bps && s.pausedJr) || (bps<10000n && s.pausedSr)) throw new Error("Paused");
    if((bps && (!s.jrNotes || !s.jrTvl || (s.jr && !legs.jrIn))) ||
        (bps<10000n && (!s.srNotes || !s.usdTvl || (s.sr && !legs.srIn)))) throw new Error("Vault price or amount unavailable");
    const fee=await simulatedFee(s,legs,sats,simulate);
    const limit=(mode==="both"?limits.find(v=>v.bps===bps):null) ?? (await memo(manual,bps,()=>findLimits(s,[bps],simulate),16))[0];
    await verify();
    return {blockHash:meta.blockHash,bps,sats,legs,fee,limit};
  };
  const fills=new Map(),validated=new Map();
  async function trade(amount,sellBtc) {
    const from=sellBtc?c.underlying:c.usd, to=sellBtc?c.usd:c.underlying;
    const first=sellBtc?base:from.toLowerCase()==="0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"?9n:0n;
    const diff={[from]:{stateDiff:{[slot(actor,first)]:"0x"+word(balance),
      [slot(c.dexStrategy,slot(actor,first+1n))]:"0x"+word(max)}}};
    await memo(validated,from,async()=>{
      const [a,b]=await Promise.all([call(from,"0x70a08231"+word(actor),false,diff),
        call(from,"0xdd62ed3e"+word(actor)+word(c.dexStrategy),false,diff)]);
      if (decodePair(a,1)[0]!==balance || decodePair(b,1)[0]!==max) throw new Error("Unsupported swap simulation");
    },2);
    // A read-only simulation traverses initialized ticks, including cases in
    // which a single active-liquidity estimate would misprice the next leg.
    return memo(fills,from+"/"+amount,async()=>decodePair(await call(c.dexStrategy,
      "0x5253baae"+word(from)+word(to)+word(amount),false,diff),1)[0],512);
  }
  async function execution(body) {
    let value;
    if(body.kind==="mint") {
      const sr=BigInt(body.sr),jr=BigInt(body.jr);
      const result=await simulatedFee(s,{srIn:sr,jrIn:jr},sr+jr,simulate);
      if(result.reason) throw new Error("Mint rejected");
      const {srRate,jrRate}=await simulate(sr,jr);
      await verify();
      return {blockHash:meta.blockHash,kind:body.kind,value:result.raw,srRate,jrRate,
        srBase:s.srFees[33],jrBase:s.jrFees[33]};
    } else value=await trade(BigInt(body.amount),body.sellBtc);
    await verify();
    return {blockHash:meta.blockHash,kind:body.kind,value};
  }
  return {meta:{...meta,limits},quote,execution};
}

export function requestInput(body) {
  if(!body || typeof body!=="object" || Object.keys(body).some(k=>!["blockHash","mode","btc","usd","bps"].includes(k))
      || !/^0x[a-f0-9]{64}$/.test(body.blockHash) || !["both","junior","senior"].includes(body.mode))
    throw new Error("Invalid quote");
  const amount=v=>{
    if(typeof v!=="string" || !/^(0|[1-9][0-9]{0,77})$/.test(v) || BigInt(v)>max) throw new Error("Invalid amount");
    return BigInt(v);
  };
  const input={btc:amount(body.btc),usd:amount(body.usd),bps:body.bps==null?null:amount(body.bps)};
  if(!(input.btc+input.usd) || (body.mode!=="both" && input.bps!=null) ||
    (input.bps!=null && (input.bps<5000n || input.bps>10000n)) ||
    (body.mode==="junior" && input.usd) || (body.mode==="senior" && input.btc)) throw new Error("Invalid split");
  return input;
}

export function executionInput(body) {
  const mint=body?.kind==="mint";
  const keys=mint?["sr","jr","kind","blockHash"]:["amount","sellBtc","kind","blockHash"];
  const valid=v=>typeof v==="string" && /^(0|[1-9][0-9]{0,13})$/.test(v) && BigInt(v)<=balance;
  return !!body && /^0x[a-f0-9]{64}$/.test(body.blockHash) && Object.keys(body).every(k=>keys.includes(k)) &&
    (mint?valid(body.sr) && valid(body.jr) && BigInt(body.sr)+BigInt(body.jr)>0n:
      body.kind==="trade" && typeof body.sellBtc==="boolean" && valid(body.amount) && body.amount!=="0");
}
