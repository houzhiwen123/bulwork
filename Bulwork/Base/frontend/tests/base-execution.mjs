import "./base-auto.mjs";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { allocatePair, automaticShare, refinePair, depositDR, pairMinimums } from "../src/base-pair.js";
import { summarizePairReceipt, weightedMintFee, settlementText, loadSettlement } from "../src/base-settlement.js";
const data=JSON.parse(readFileSync(new URL("../../evidence/base-pair-execution-vectors.json",import.meta.url)));
const numeric = obj=>Object.fromEntries(Object.entries(obj).map(([k,x])=>[k,BigInt(x)]));
assert.throws(()=>automaticShare({},0n),/unavailable/);
assert.equal(weightedMintFee(1n,1n,5n*10n**17n,5n*10n**17n),1n);
assert.throws(()=>weightedMintFee(1n,1n,10n**18n,0n));
let refined=0;
for (const row of data.cases) {
  const i=numeric(row.input), s=numeric(row.state);
  const dex=async (amount,sellBtc)=>{
    assert.equal(sellBtc,i.usd*10n**20n < (i.usd*10n**20n+i.btc*s.spot)*(10000n-i.bps)*s.cash*10n**20n /
      (10000n*(s.cash*10n**20n+s.sr*s.srValue/s.srSupply*s.spot)));
    assert(amount in row.quotes,"missing DEX input "+amount);
    return BigInt(row.quotes[amount]);
  };
  let a=await allocatePair(i,s,dex);
  // Derive the first pass from the public FeePolicy result and DEX
  // preview, without supplying the target's final refund to the solver.
  const initial=numeric(row.firstMint);
  assert.equal(a.srIn,initial.srInput);
  assert.equal(a.jrIn,initial.jrInput);
  const gross=a.srIn*s.srSupply/s.srValue;
  const consumed=(gross-gross*initial.srRate/10n**18n)*s.cash/s.sr;
  assert.equal(consumed,initial.consumedUsd);
  const cash=i.usd-a.usdSwap+(a.btcSwap?await dex(a.btcSwap,true):0n);
  const left=i.btc-a.btcSwap+(a.usdSwap?await dex(a.usdSwap,false):0n)-a.srIn-a.jrIn;
  assert(left>=0n && cash>=consumed);
  const feedback=[1n,1n,left,cash-consumed,0n,0n];
  const next=await refinePair(i,s,a,feedback,dex);
  if(next!==a) refined++;
  assert.equal(next!==a,row.iterations>1);
  if (row.iterations===2) {
    assert.equal(next.srIn,a.srIn);
    assert.equal(next.jrIn,a.jrIn+left);
    const returned=i.btc-next.btcSwap+(next.usdSwap?await dex(next.usdSwap,false):0n)-next.srIn-next.jrIn;
    assert.equal(returned,BigInt(row.expected.refund.underlyingAmt));
  }
  a=next;
  assert.deepEqual([i.usd,i.btc,a.usdSwap,a.btcSwap,a.srIn,a.jrIn],
    Object.values(row.order).map(BigInt),"order at Base "+row.block);
  const [pre,post]=depositDR(s,a);
  assert.equal(pre,BigInt(row.expected.preSubDR));
  assert.equal(post,BigInt(row.expected.postSubDR));
}
assert.equal(data.cases.length,36);
assert.equal(data.cases.filter(r=>r.iterations===2).length,2);
assert.equal(refined,18);
console.log("PASS 36/36 Base deposit orders and pre/post ratios, including 18 residual corrections");
const vectors=JSON.parse(readFileSync(new URL("../../evidence/base-note-limits.json",import.meta.url)));
assert.equal(vectors.router,data.contracts.pairRouter);
assert.equal(vectors.limits.length,40);
for (const [index,row] of [...data.cases,...vectors.extra].entries()) {
  const v=vectors.limits[index];
  assert.equal(String(row.block),v.block);
  assert.deepEqual(row.order,v.order);
  assert.deepEqual(v.out,[row.expected.usdVaultNotes,row.expected.jrVaultNotes]);
  assert.deepEqual(pairMinimums([...v.out.map(BigInt),0n,0n,0n,0n],true).slice(0,2),v.minimum.map(BigInt));
  if (index < data.cases.length) continue;
  const s=numeric(row.state),i=numeric(row.input),fee=numeric(row.firstMint);
  const dex=async n=>{assert(n in row.quotes);return BigInt(row.quotes[n]);};
  const a=await allocatePair(i,s,dex);
  const gross=a.srIn*s.srSupply/s.srValue;
  const used=(gross-gross*fee.srRate/10n**18n)*s.cash/s.sr;
  const cash=i.usd-a.usdSwap+(a.btcSwap?await dex(a.btcSwap):0n);
  const left=i.btc-a.btcSwap+(a.usdSwap?await dex(a.usdSwap):0n)-a.srIn-a.jrIn;
  assert.equal(used,fee.consumedUsd);
  assert(cash>=used && left>=0n);
  const result=await refinePair(i,s,a,[1n,1n,left,cash-used,0n,0n],dex);
  assert.deepEqual([i.usd,i.btc,result.usdSwap,result.btcSwap,result.srIn,result.jrIn],Object.values(row.order).map(BigInt));
  assert.deepEqual(depositDR(s,result),[BigInt(row.expected.preSubDR),BigInt(row.expected.postSubDR)]);
}
console.log("PASS 4 extra allocations, 40/40 pairs of minimum note amounts verified");
const fees=[[692645n,0n],[0n,0n],[454318n,1372904n],[0n,0n],[0n,0n]];
const gas=[7560823056515n,8674087793647n,8202105170795n,7898718635238n,20760577626375n];
const fills=[[-1649n,3n],[-4060n,6n],[-10587649n,13953n],[-7562390n,9966n],[13646177n,-19821n]];
assert.equal(data.receipts.length,5);
for(const [i,{receipt:r,reserve}] of data.receipts.entries()) {
  const ctx={contracts:data.contracts,account:r.from,hash:r.transactionHash,blockHash:r.blockHash,
    reserve:numeric(reserve),pool:data.pool};
  const parse=x=>summarizePairReceipt({...r,...x},ctx);
  const s=parse({});
  assert.deepEqual([s.fees.perpSr.gross,s.fees.perpJr.gross],fees[i]);
  const [,,, ,srIn,jrIn] = data.receipts[i].orderWords.map(BigInt);
  const {srSupply,srValue,jrSupply,jrValue} = ctx.reserve;
  assert.equal(srIn*srSupply/srValue,s.fees.perpSr.minted);
  assert.equal(jrIn*jrSupply/jrValue,s.fees.perpJr.minted);
  for (const k of ["perpSr","perpJr"]) {
    assert.equal(s.fees[k].minted-s.fees[k].delivered,s.fees[k].gross);
  }
  assert.equal(s.executionWei+s.l1Wei,gas[i]);
  assert.deepEqual(s.swaps,[{usd:fills[i][0],btc:fills[i][1]}]);
  assert(s.refunds.usdVault>0n && s.refunds.jrVault>0n);
  assert.throws(()=>parse({status:"0x0"}));
  assert.throws(()=>parse({blockHash:"0x"+"ff".repeat(32)}));
  assert.throws(()=>parse({transactionHash:"0x"+"ff".repeat(32)}));
  const op = r.logs.find(x=>x.address===data.contracts.controller);
  assert.equal(parse({logs:[{...op,address:r.from}]}).marked,null);
  assert.throws(()=>parse({logs:[{...op,removed:true}]}));
  assert.throws(()=>parse({logs:[{...op,data:"0x"}]}));
  const w=x=>BigInt(x).toString(16).padStart(64,"0");
  const leg={...op,data:"0x"+w(12)+w(7)};
  assert.throws(()=>parse({logs:r.logs.map(x=>x===op?leg:x)}));
  const split=parse({logs:[leg,leg]});
  assert.equal(split.fees.perpSr.gross,24n);
  assert.equal(split.fees.perpSr.protocol,14n);
  assert.throws(()=>parse({logs:[{...op,data:"0x"+w(7)+w(12)}]}));
  assert.match(settlementText(s,true,String),/Operation fees paid/);
  assert.match(settlementText(parse({logs:[]}),true,String),/unavailable/);
}
console.log("PASS 5/5 actual Base settlements, pool fills, fee currencies, L1 and L2 costs");

{
  const {receipt:r,input} = JSON.parse(readFileSync(new URL("../../evidence/base-pair-usdc-exit.json",import.meta.url)));
  const w = Array.from({length:15},(_,i)=>BigInt("0x"+input.slice(10+64*i,74+64*i)));
  assert.equal(input.slice(0,10),"0xb2a72016");
  assert.deepEqual(w.slice(0,3),["usdVault","jrVault","strategy"].map(k=>BigInt(data.contracts[k])));
  assert.equal(w[6],19771n);
  const api={rawReceipt:async()=>r,readCall:async()=>"0x"+data.pool.slice(2).padStart(64,"0")};
  const result={hash:r.transactionHash,receipt:r};
  const plan={operation:"redeem",floors:w.slice(8,10)};
  const settlement=await loadSettlement(api,{contracts:{...data.contracts,dexStrategy:data.contracts.strategy}},r.from,plan,result);
  assert.deepEqual(settlement.paid,[14245807n,0n]);
  assert.equal(settlement.fees.underlying.gross,41n);
  assert.equal(settlement.fees.underlying.protocol,0n);
  assert.equal(settlement.marked,41n);
  assert.deepEqual(settlement.swaps,[{usd:-13603488n,btc:19771n}]);
  assert.equal(settlement.executionWei,8956552137505n);
  assert.equal(settlement.l1Wei,2314224472n);
  assert.equal(settlement.paid[0],642319n-settlement.swaps[0].usd);
  assert.match(settlementText(settlement,false,String),/Received .*14245807 USDC/);
  await assert.rejects(loadSettlement(api,{contracts:data.contracts},r.from,{...plan,floors:[14245808n,0n]},result));
  console.log("PASS Base USDC exit block 57015384: both fee legs, partial balances, pool fill, user receipt and L1/L2 charges");
}
