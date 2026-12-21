// Quote the same amount, using only pinned chain responses. Planner orders
// and the separate router control are consulted after computing the quote.
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {quotePair,decodePair,PAIR,depositDR} from "../src/base-pair.js";
const read=file=>JSON.parse(readFileSync(new URL("../../evidence/"+file,import.meta.url)));
const c=read("base-pair-execution-vectors.json").contracts;
c.dexStrategy=c.strategy;
c.underlyingOracle="0x636af09c85a5b6c939a2bda70f7f2f5ac3d1682a";
const cfg={chainId:8453,transactionMode:"enabled",contracts:c};
const rows=[...read("base-keeper-live-orders.json"),...read("base-p0-deposit-orders.json"),
  read("base-manual-boundary-71925582.json"),
  read("base-auto-boundary-72045249.json")];
const costs=read("base-p0-cost-inputs.json");
const user="0x000000000000000000000000000000000000beef";
const encode=values=>"0x"+values.map(v=>BigInt(v).toString(16).padStart(64,"0")).join("");
let stale=0,simulated=0,reviewed=0;
assert.equal(rows.length,32);
assert.equal(new Set(rows.map(x=>x.hash)).size,rows.length);
for (const row of rows) {
  const r=row.planner;
  const tag="0x"+BigInt(r.block).toString(16);
  const block={number:tag,hash:row.hash,timestamp:"0x100"};
  const input={deposit:true,usd:BigInt(row.request.usdAmtIn),btc:BigInt(row.request.underlyingAmtIn),
    bps:row.request.jrShare == null ? null : BigInt(row.request.jrShare)/10n**14n};
  const seen=[];
  const extra=costs[r.block]??row.reserve;
  const base=selector=>decodePair(extra[c.feePolicy+"/"+selector],34)[33];
  const api={
    latestBlock:async()=>block,
    tradeAt:async(head,n,sellBtc)=>{
      assert.equal(head,block);
      return BigInt(row.trades[(sellBtc?"BTC":"USD")+"/"+n]);
    },
    mintDetail:async(head,a)=>{
      const [,,srRate,,jrRate]=decodePair(row.mint,6);
      return {srRate,jrRate,srBase:base("0x00a74604"),jrBase:base("0xc402283b"),raw:await api.feeAt(head,a)};
    },
    feeAt:async(head,a)=>{
      assert.equal(head,block);
      const [,,sr,,jr]=decodePair(row.mint,6);
      return sr*a.srIn+jr*a.jrIn;
    },
    async readCall({from,to,data},head) {
      assert.equal(head,tag);
      assert.equal(from,user);
      if(to===c.pairRouter) {
        assert.equal(data.slice(0,10),PAIR.protected);
        const order=decodePair("0x"+data.slice(10),21).slice(3,9).map(String);
        // Two earlier samples lacked a final client-side check. Reuse the
        // separately captured router reply only after validating its order.
        const step=row.simulations[seen.length] ?? {order:Object.values(r.order),out:decodePair(row.router,6)};
        assert.deepEqual(order,step.order,"unrecorded order in block "+r.block);
        seen.push(order);
        return encode(step.out);
      }
      const k=to.toLowerCase()+"/"+data;
      assert.ok(row.reserve[k]??extra[k],k);
      return row.reserve[k]??extra[k];
    }
  };
  const plan=await quotePair(api,cfg,user,input);
  assert.equal(plan.allocation.finalShare,BigInt(r.expected.jrShare));
  assert.equal(plan.transaction.data.slice(0,10),PAIR.protected);
  const signed=decodePair("0x"+plan.transaction.data.slice(10),21);
  assert.deepEqual(signed.slice(9,11),plan.floors.slice(0,2));
  assert.deepEqual(signed.slice(16,20),plan.floors.slice(2));
  assert.deepEqual(plan.allocation.subDR.map(String),Object.values(r.limits.drSlippage.subDR));
  assert.deepEqual(depositDR(plan.reserve,plan.allocation).map(String),[r.expected.preSubDR,r.expected.postSubDR]);
  assert.equal(plan.feeRaw,await api.feeAt(block,plan.allocation));
  assert.ok(plan.floors.every((n,i)=>n<=plan.amounts[i] && (!plan.amounts[i] || n>0n)));
  assert.equal(signed[15],1n);
  reviewed++;
  assert.deepEqual(seen.at(-1),Object.values(r.order));
  assert.equal(seen.length,r.iterations+Number(!!plan.transaction));
  simulated+=r.iterations;
  const router=decodePair(row.router,6);
  assert.deepEqual(plan.amounts,router);
  console.log("COST",r.block,plan.costs.cost,plan.costs.usual,plan.costs.max,...plan.floors.slice(0,2).map(String));
  const expected=[r.expected.usdVaultNotes,r.expected.jrVaultNotes,...Object.values(r.expected.refund)].map(BigInt);
  if(expected.some((v,i)=>router[i]!==v)) {
    assert.equal(r.iterations,7);
    assert.deepEqual(expected.map(String),row.simulations[r.iterations-2].out);
    assert.ok(plan.revision);
    assert.ok(plan.amounts[0]*10000n<BigInt(row.simulations[0].out[0])*9950n);
    console.log("DIVERGENCE",r.block,"published refund sats",String(expected[2]),"same-block router sats",String(router[2]),"requoted from final order");
    stale++;
  }
}
assert.equal(stale,4);
assert.equal(reviewed,32);
console.log("PASS",rows.length,"planner orders and router results,",simulated,"intermediate and final simulations,",reviewed,"protected reviews",stale,"stale projections corrected");
