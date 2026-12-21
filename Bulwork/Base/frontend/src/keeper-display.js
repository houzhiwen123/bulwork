import {quoteBasis,projectedLegs} from "./keeper-live.js";
import {validateMarket,vaultStats,feeView} from "./keeper-market.js";
export const FRESH_MS=45000;
export function currentMarket(state) {
  const m=state.keeperMarket;
  return m && m.binding===state.config.deploymentId && m.chain===state.config.chainId &&
    performance.now()-m.start<FRESH_MS ? m : null;
}
export async function fetchMarket(config) {
  const start=performance.now();
  const res=await fetch("/api/keeper-market",{cache:"no-store",signal:AbortSignal.timeout(10000)});
  if(!res.ok) throw new Error("Market unavailable.");
  const meta=await res.json();
  if (!config.connected || !config.deploymentId || meta.chainId!==config.chainId ||
      !Number.isSafeInteger(meta.blockNumber) || meta.blockNumber<0 ||
      ["controller","jrVault","usdVault","dexStrategy","underlyingOracle","underlying","usd"].some(
        k=>!config.contracts[k] || meta.contracts[k].toLowerCase()!==config.contracts[k].toLowerCase()))
    throw new Error("Deployment changed.");
  const data=validateMarket(Object.fromEntries(Object.entries(meta.market).map(([k,v])=>[k,Array.isArray(v)?v.map(BigInt):BigInt(v)])));
  if(!/^0x[a-f0-9]{64}$/.test(meta.blockHash) || meta.limits?.length!==3) throw new Error("Invalid snapshot.");
  return {data,start,chain:meta.chainId,block:meta.blockNumber,hash:meta.blockHash,
    binding:config.deploymentId,limits:meta.limits,requests:new Map()};
}
export function money(micros) {
  if(micros==null) return "—";
  if(micros>0n && micros<10000n) return "&lt;$0.01";
  const cents=(micros+5000n)/10000n;
  return "$"+(cents/100n).toLocaleString("en-US")+"."+String(cents%100n).padStart(2,"0");
}
export const percent=b=>b==null?"—":(b/100n)+"."+String(b%100n).padStart(2,"0")+"%";
function formatLimit(row,s) {
  if (!row) return "—";
  if (row.limit===null) return "No ceiling found";
  const n=BigInt(row.limit);
  if(n<0n) return "—";
  return "≈ "+money(n*s.price/10n**20n);
}
export function capacityText(state,side) {
  const m=currentMarket(state);
  return m?formatLimit(m.limits?.[["both","junior","senior"].indexOf(side)],m.data):"—";
}
export function statsHtml(state,side) {
  const m=currentMarket(state);
  try {
    const v=vaultStats(m.data,side);
    return '<dl class="keeper-use"><div><dt>DEPLOYED</dt><dd>'+(v.bps===0n && v.deployed>0n?"&lt;0.01%":percent(v.bps))+'</dd></div><div><dt>WORKING</dt><dd>'+
      money(v.deployed)+'</dd></div><div><dt>IDLE</dt><dd>'+money(v.idle)+'</dd></div></dl><small>Snapshot #'+m.block+'</small>';
  } catch { return '<small>Utilization unavailable</small>'; }
}
export function feeHtml(fee,action="",accepted=false) {
  if (!fee) return '<p role="alert">Mint fee unavailable. Refresh to continue.</p>';
  const rate=fee.high && fee.bps===200n?"&gt;2.00%":fee.bps===0n && fee.numerator>0n?"&lt;0.01%":percent(fee.bps);
  return '<p>Estimated mint fee · '+rate+' · '+(fee.usd===0n && fee.numerator>0n?"&lt;$0.01":money(fee.usd))+'</p>'+
    (fee.high?'<p role="alert" class="transaction-error">Above the usual 2.00% mint fee. Reduce the amount or review this fee before depositing.</p>'+
      (action?'<button type="button" data-action="'+action+'" aria-pressed="'+accepted+'">'+
        (accepted?"ACCEPTED · UNDO":"I ACCEPT THIS HIGHER FEE")+'</button>':""):"");
}
export function pairFee(plan) {
  return feeView(plan.input,plan.reserve.price,plan.feeRaw);
}
export function singleInput(product,amount) {
  return product==="junior"?{btc:amount,usd:0n}:{btc:0n,usd:amount};
}
async function requestQuote(m,input,mode) {
  const body={blockHash:m.hash,mode,btc:String(input.btc),usd:String(input.usd),
    bps:input.bps==null?null:String(input.bps)};
  const response=await fetch("/api/keeper-quote",{method:"POST",cache:"no-store",
    signal:AbortSignal.timeout(10000),headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  if(!response.ok) throw new Error("Quote unavailable. Check the amount or refresh.");
  const q=await response.json();
  const {bps,sats}=quoteBasis(m.data,input,mode);
  const {jrIn,srIn}=projectedLegs(m.data,bps,sats);
  if(q.blockHash!==m.hash || BigInt(q.bps)!==bps || BigInt(q.sats)!==sats ||
      BigInt(q.legs.jrIn)!==jrIn || BigInt(q.legs.srIn)!==srIn || BigInt(q.limit.bps)!==bps)
    throw new Error("Quote changed. Refresh to continue.");
  if(q.fee.reason) return {reason:q.fee.reason,limit:q.limit};
  const charge=BigInt(q.fee.charge);
  if(charge<0n || charge>sats || BigInt(q.fee.raw)/10n**18n!==charge) throw new Error("Invalid mint fee.");
  const fee=feeView({btc:sats,usd:0n},m.data.price,charge*10n**18n);
  return {fee,bps,limit:q.limit,legs:{jrIn,srIn},charge};
}
const unavailable="Quote unavailable. Check your amount and refresh.";
// A delayed response owns only its original slot. It cannot alter a newer
// input, a different chain or the next block's market snapshot.
function lookup(state,m,input,mode,now) {
  const key=[mode,input.btc,input.usd,input.bps??"auto"].join("/");
  const group=mode==="both"?"pair":"single";
  let slot=m.requests.get(group);
  if(slot?.key!==key || (now && slot?.error)) {
    if(slot) clearTimeout(slot.timer);
    slot={key};
    m.requests.set(group,slot);
  }
  const current=()=>currentMarket(state)===m && m.requests.get(group)===slot;
  const begin=()=>{
    clearTimeout(slot.timer);
    if(!current()) return;
    slot.promise??=requestQuote(m,input,mode).then(q=>{slot.result=q;},()=>{slot.error=true;})
      .then(()=>{if(current()) state.repaintQuote?.();});
  };
  if(now) begin();
  else if(!slot.promise && !slot.timer) slot.timer=setTimeout(begin,350);
  return {slot,current};
}
function rejected(reason) {
  if(reason==="0x8f61fa9a") return "Reserve cap exceeded. Reduce the amount.";
  if(reason==="0xbb55fd27" || reason==="0xbbb27b39") return "Insufficient liquidity for this deposit.";
  return "Deposit simulation rejected. Refresh or adjust the amount.";
}
export async function ensureQuote(state,input,mode="both") {
  const m=currentMarket(state);
  if(!m) throw new Error("Waiting for a fresh market snapshot.");
  const {slot,current}=lookup(state,m,input,mode,true);
  await slot.promise;
  if(!current() || !slot.result) throw new Error(unavailable);
  if(slot.result.reason) throw new Error(rejected(slot.result.reason));
  return slot.result;
}
// Verify a single-vault fee again after approvals using the wallet's block.
export async function recheckSingle(config,api,input,mode) {
  const m=await fetchMarket(config);
  const quote=await ensureQuote({config,keeperMarket:m},input,mode);
  const block=await api.latestBlock();
  if(m.hash!==block?.hash?.toLowerCase()) throw new Error("Quote block changed. Refresh the deposit.");
  return quote.fee;
}
export function previewHtml(state,input,mode="both") {
  const m=currentMarket(state);
  if(!m) throw new Error("Waiting for a fresh market snapshot.");
  const {bps}=quoteBasis(m.data,input,mode);
  const gross=input.usd+input.btc*m.data.price/10n**20n;
  const jrUsd=gross*bps/10000n;
  const header='<p>Estimated deposit · '+money(gross)+' · Block '+m.block+'</p>'+
    (mode==="both"?'<p>'+(input.bps==null?"Auto":"Manual")+' budget · JR '+percent(bps)+' ('+money(jrUsd)+') · SR '+
      percent(10000n-bps)+' ('+money(gross-jrUsd)+')</p>':"");
  const slot=m.hash?lookup(state,m,input,mode,false).slot:null;
  const q=slot?.result;
  if(slot?.error) return header+'<p role="alert">'+unavailable+'</p>';
  if(!q) return header+'<p role="status">Simulating this amount…</p>';
  return header+(q.reason?'<p role="alert">'+rejected(q.reason)+'</p>':
      feeHtml(q.fee)+(q.fee.usd<=gross?'<p>After estimated mint fee · '+money(gross-q.fee.usd)+'</p>':""))+
    '<p>Estimated capacity at base fee + 2% · '+formatLimit(q.limit,m.data)+'</p>'+
    '<small>Before swap costs, gas and refunds. Review the final router simulation before signing.</small>';
}

// Use the same locally verified block for actual DEX fills and mint charges.
// The endpoint accepts only token quantities and a direction.
export function pricingClient(api,state) {
  let pending;
  async function execute(block,body) {
    const hash=block.hash?.toLowerCase();
    if(!hash) throw new Error("Missing quote block.");
    let m=currentMarket(state);
    if(m?.hash!==hash) {
      pending??=fetchMarket(state.config);
      m=await pending;
    }
    if(m.hash!==hash || m.binding!==state.config.deploymentId) throw new Error("Market changed. Refresh the quote.");
    const response=await fetch("/api/keeper-execution",{method:"POST",headers:{"content-type":"application/json"},
      cache:"no-store",signal:AbortSignal.timeout(6000),body:JSON.stringify({...body,blockHash:hash})});
    if(!response.ok) throw new Error("Execution simulation unavailable. Refresh the quote.");
    const value=await response.json();
    if(value.blockHash!==hash || value.kind!==body.kind || !/^\d+$/.test(value.value))
      throw new Error("Invalid execution response.");
    if(body.kind==="mint") {
      const rates={raw:BigInt(value.value)};
      for(const k of ["srRate","jrRate","srBase","jrBase"]){
        if(!/^\d+$/.test(value[k])) throw new Error("Missing fee details.");
        rates[k]=BigInt(value[k]);
      }
      return rates;
    }
    return BigInt(value.value);
  }
  return {latestBlock:()=>api.latestBlock(),readCall:(tx,tag)=>api.readCall(tx,tag),
    tradeAt:(block,amount,sellBtc)=>execute(block,{kind:"trade",amount:String(amount),sellBtc}),
    mintDetail:(block,a)=>execute(block,{kind:"mint",sr:String(a.srIn),jr:String(a.jrIn)}),
    feeAt:async(block,a)=>(await execute(block,{kind:"mint",sr:String(a.srIn),jr:String(a.jrIn)})).raw};
}
