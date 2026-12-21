import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {decodePair} from "../src/base-pair.js";
import {validateMarket} from "../src/keeper-market.js";
import {suggested,quoteBasis,sharesForCards,projectedLegs,simulatedFee,findLimits} from "../src/keeper-live.js";
const file=new URL("../../evidence/base-keeper-pricing-71842764.json",import.meta.url);
const {market,observations,capacity,quotes,block}=JSON.parse(readFileSync(file));
const s=validateMarket(Object.fromEntries(Object.entries(market).map(([k,v])=>[k,Array.isArray(v)?v.map(BigInt):BigInt(v)])));
const seen=new Set();
const replay=async(sr,jr)=>{
  const id=sr+"/"+jr;
  const v=observations[id];
  assert.ok(v,"missing independent Base observation "+id);
  seen.add(id);
  if(v.length===10) return {reason:v};
  const [,,srRate,,jrRate]=decodePair(v,6);
  return {srRate,jrRate};
};
assert.equal(suggested(s),7800n);
assert.equal(suggested({...s,jrTvl:10000000000n}),7200n);
assert.equal(quoteBasis(s,{btc:10000000n,usd:0n}).bps,7800n);
assert.equal(quoteBasis(s,{btc:0n,usd:100000000n,bps:6150n}).bps,6150n);
assert.throws(()=>quoteBasis(s,{btc:100n,usd:0n,bps:4999n}));
for (const [index,budgets] of [sharesForCards(s),[5000n]].entries()) {
  for(const r of await findLimits(s,budgets,replay)) {
    const key=(Number(r.bps)/10000).toString();
    const [lo,hi,why]=capacity[index][key]??capacity[index][key+".0"];
    assert.deepEqual([Number(r.limit),Number(r.hi),r.by],[lo,hi,why]);
    console.log("PASS",block,"share bps",String(r.bps),"capacity sats",lo,"first failing probe",hi,why);
  }
}
for(const q of quotes) {
  const n=BigInt(q.amount);
  const r=await simulatedFee(s,projectedLegs(s,BigInt(Math.round(q.share*10000)),n),n,replay);
  assert.equal(Number(r.charge),q.sats);
  assert.equal(r.aboveUsual,q.stop==="fee");
}
assert.equal(seen.size,Object.keys(observations).length);
console.log("PASS",seen.size,"distinct Base simulation responses replayed and",quotes.length,"fee quotes exact in sats");
const cheap=async()=>({srRate:0n,jrRate:0n});
assert.equal((await findLimits(s,[7500n],cheap))[0].limit,null);
assert.equal((await findLimits(s,[10000n],async()=>({reason:"liquidity"})))[0].limit,0n);
await assert.rejects(findLimits(s,[5000n],async()=>{throw new Error("RPC unavailable")}),/RPC unavailable/);
const f=[...s.jrFees]; f[33]=10n**16n;
const check=async rate=>simulatedFee({...s,jrFees:f},{srIn:0n,jrIn:100000n},100000n,async()=>({srRate:0n,jrRate:rate}));
assert.equal((await check(3n*10n**16n)).aboveUsual,false);
assert.equal((await check(3n*10n**16n+10n**13n)).aboveUsual,true);
console.log("PASS base charge, boundary equality, one sat above, no ceiling, zero room and unavailable distinguished");
