// Public Keeper screen calculations only. Amounts returned for an order still
// go through the integer router planner, minimum amounts and protected simulation.
import {manualBudget} from "./keeper-market.js";

const W=10n**18n;
const displayUnits=(x,d)=>Number((x/10n**BigInt(d))+"."+String(x%10n**BigInt(d)).padStart(d,"0"));
const priceOf=s=>displayUnits(s.price,18);
const value=(s,input)=>displayUnits(input.btc,8)*priceOf(s)+displayUnits(input.usd,6);
export function suggested(s,totalUsd=0) {
  const jr=displayUnits(s.jrTvl,8)*priceOf(s);
  const correction=.75*(displayUnits(s.usdTvl,18)+jr)-jr;
  if(!totalUsd) return correction>0?7800n:correction<0?7200n:7500n;
  const target=(.75*(displayUnits(s.usdTvl,18)+jr+totalUsd)-jr)/totalUsd;
  return BigInt(Math.max(72,Math.min(78,Math.round(target*100))))*100n;
}
export function sharesForCards(s) { return [suggested(s),10000n,0n]; }
export function quoteBasis(s,input,mode="both") {
  if(!s?.price || !["junior","senior","both"].includes(mode)) throw new Error("Market unavailable.");
  if([input.btc,input.usd].some(n=>typeof n!=="bigint" || n<0n || n>=(1n<<256n))) throw new Error("Invalid amount.");
  const amount=value(s,input);
  const n=mode==="junior"?Number(input.btc):Math.floor(amount/priceOf(s)*1e8);
  if (!Number.isSafeInteger(n) || n<=0) throw new Error("Amount outside the quote range.");
  const bps=mode==="junior"?10000n:mode==="senior"?0n:manualBudget(input.bps)??suggested(s,amount);
  return {sats:BigInt(n),bps};
}
// Reproduce the screen's decimal conversion and flooring at the leg boundary.
// Only use floating point for the unsigned screen model, never token transfers.
export function projectedLegs(s,bps,sats) {
  if (bps<0n || bps>10000n || sats<=0n || sats>BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Invalid preview basis.");
  const backingSr=displayUnits(s.sr*s.srValue/s.srSupply,8);
  const backingJr=displayUnits(s.jr*s.jrValue/s.jrSupply,8);
  const cashFactor=backingSr>0 ? displayUnits(s.cash,6)/priceOf(s)/backingSr : 0;
  const idleFactor=backingJr>0 ? displayUnits(s.idle,8)/backingJr : 0;
  const jr=Number(bps)/10000;
  return {srIn:BigInt(Math.floor(Number(sats)*(1-jr)/(1+cashFactor))),
          jrIn:BigInt(Math.floor(Number(sats)*jr/(1+idleFactor)))};
}

export async function simulatedFee(s,{srIn,jrIn},sats,simulate) {
  if (sats<=0n) throw new Error("Empty quote");
  const result=srIn+jrIn===0n ? {srRate:0n,jrRate:0n} : await simulate(srIn,jrIn);
  if(result.reason) return {reason:result.reason};
  const {srRate,jrRate}=result;
  if (typeof srRate!=="bigint" || typeof jrRate!=="bigint" || srRate<0n || jrRate<0n ||
      (srIn && srRate>=W) || (jrIn && jrRate>=W)) throw new Error("Invalid simulation.");
  const raw=srIn*srRate+jrIn*jrRate;
  const charge=raw/W;
  const base=srIn*s.srFees[33]+jrIn*s.jrFees[33];
  const threshold=sats*(W/50n)+base;
  return {raw,charge,sats,threshold,aboveUsual:charge*W>threshold,reason:null};
}

function upperProbe(s) {
  const sr=displayUnits(s.srValue,8),jr=displayUnits(s.jrValue,8);
  const space=s.cap===(1n<<256n)-1n?0:Math.max(0,displayUnits(s.cap,8)-sr-jr);
  const max=Math.ceil(2e8*(sr+jr+space));
  if (!Number.isSafeInteger(max) || max<=0) throw new Error("Capacity range unavailable.");
  return BigInt(max);
}
function points(row,count,top) {
  const end=Number(row.hi??top), start=Number(row.lo);
  const list=new Set();
  for(let i=1;i<=count;i++) {
    const x=start>0?start*(end/start)**(i/(count+1)):
      end/2**((count-i+(row.hi===null?0:1))*20/count);
    const probe=BigInt(Math.round(x));
    if(probe>row.lo && (row.hi===null || probe<row.hi)) list.add(probe);
  }
  return [...list];
}
// Each round shares a budget of 20 unsigned calls across remaining cards.
// An RPC failure rejects the result. Only a known business revert bounds it.
export async function findLimits(s,shares,simulate) {
  if(!shares.length || shares.length>3) throw new Error("Invalid capacity group");
  const top=upperProbe(s);
  const rows=shares.map(bps=>({bps,lo:0n,hi:null,by:null,done:false}));
  for(let round=0;round<18;round++) {
    const active=rows.filter(r=>!r.done);
    if(!active.length) return rows.map(({bps,lo,hi,by})=>({bps,limit:hi===null?null:lo,hi,by}));
    const per=Math.floor(20/active.length);
    await Promise.all(active.map(async row=>{
      const xs=points(row,per,top);
      const checks=await Promise.all(xs.map(async sats=>{
        const q=await simulatedFee(s,projectedLegs(s,row.bps,sats),sats,simulate);
        return q.reason || (q.aboveUsual?"fee":null);
      }));
      for(let i=0;i<xs.length;i++) {
        if(checks[i]) {row.by=checks[i];row.hi=xs[i];break;}
        row.lo=xs[i];
      }
      const span=row.lo/200n;
      row.done=!xs.length || row.hi===null || row.hi-row.lo<=(span>1000n?span:1000n);
    }));
  }
  throw new Error("Capacity did not converge.");
}
