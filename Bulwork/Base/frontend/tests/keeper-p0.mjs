import assert from "node:assert/strict";
import {directChoices,verifyDirectExit,requireBtcPrice} from "../src/keeper-exit.js";
import {costFloor,costLimits,depositLimits} from "../src/keeper-cost.js";
import {TX_SELECTORS} from "../src/wallet.js";
const usdVault="0x"+"01".repeat(20), jrVault="0x"+"02".repeat(20), account="0x"+"03".repeat(20);
const encode=(...args)=>"0x"+args.map(n=>BigInt(n).toString(16).padStart(64,"0")).join("");
const head={number:"0x2",hash:encode(99)};
const cfg={usdVault,jrVault};
const input={usd:1n,btc:2n};
const client={latestBlock:async()=>head,readCall:async(tx,tag)=>{
  assert.equal(tx.from,account);
  assert(["latest",head.number].includes(tag));
  if(tx.data.startsWith("0x70a08231")) return encode(4);
  assert(tx.data.startsWith(TX_SELECTORS.vaultRedeem));
  if(tx.to===jrVault) throw new Error("paused");
  return encode(50,12);
}};
const data=await directChoices(client,cfg,account,input);
const withFeed={...cfg,underlyingOracle:"0x"+"05".repeat(20)};
let answer=encode(80000);
const oracleClient={...client,readCall:async(tx,tag)=>{
  if(tx.to!==withFeed.underlyingOracle) return client.readCall(tx,tag);
  assert.equal(tag,head.number);
  assert.equal(tx.data,"0x27c17194");
  if(answer instanceof Error) throw answer;
  return answer;
}};
assert.equal(await requireBtcPrice(oracleClient,withFeed,account,head),80000n);
for(answer of [encode(0),"0x",encode(1,2),new Error("0x00bfc921"),new Error("RPC unavailable")]){
  await assert.rejects(requireBtcPrice(oracleClient,withFeed,account,head),/BTC price unavailable/);
  const waiting=await directChoices(oracleClient,withFeed,account,input);
  assert.equal(waiting.price,null);
  assert.deepEqual(waiting.choices,data.choices);
}
answer=encode(91000);
assert.equal((await directChoices(oracleClient,withFeed,account,input)).price,91000n);
console.log("PASS fresh BTC price required, no stale conversion, separate withdrawals independent");
assert.deepEqual(data.choices.map(x=>x.available),[true,false]);
assert.equal(data.choices[0].remaining,3n);
assert.deepEqual((await directChoices(client,cfg,account,{...input,usd:9n})).choices.map(x=>x.available),[false,false]);
const zero={...client,readCall:async tx=>tx.data.startsWith("0x70a08231")?encode(5):encode(0,0)};
assert((await directChoices(zero,cfg,account,input)).choices.every(x=>!x.available));
let calls=0;
await assert.rejects(directChoices({...client,latestBlock:async()=>calls++?{...head,hash:encode(100)}:head},cfg,account,input),/block change/);
const a={owner:account,plan:{transaction:{to:usdVault,data:TX_SELECTORS.vaultRedeem+encode(1).slice(2)}},quote:{fields:{underlyingOut:"50",perpOut:"12"}}};
await verifyDirectExit(client,a);
for(const outputs of [[49,13],[51,11],[0,0]]) {
  await assert.rejects(verifyDirectExit({...client,readCall:async()=>encode(...outputs)},a),/outputs changed/);
}
assert.equal(costLimits(.014,.02).max,.019);
assert.equal(costLimits(.02,.02).high,false);
assert.equal(costLimits(.02001,.02).high,true);
assert.equal(costFloor(1000n,costLimits(.1,.02)),995n);
assert.equal(costFloor(1n,costLimits(.1,.02)),1n);
assert.equal(costFloor(0n,costLimits(.1,.02)),0n);
assert.equal(costFloor(1_000_000n,costLimits(.005,.02,.01)),994974n);
for(const max of [-.1,.004,1,NaN,Infinity]) assert.throws(()=>costLimits(.005,.02,max));
assert.throws(()=>depositLimits({price:0n},{},{},[],[],{}),/unavailable/);
console.log("PASS partial basket availability, reduced output, no assets, stale block, cost thresholds, manual cap and dust");

// Verify the five order fields and the post-redemption ratio at three actual
// Base planner blocks. These are order tests, not simulated proceeds.
import {readFileSync} from "node:fs";
import {exitBounds,pairTransaction,decodePair} from "../src/base-pair.js";
const samples=JSON.parse(readFileSync(new URL("../../evidence/base-p0-exit-sample.json",import.meta.url)));
const contracts=JSON.parse(readFileSync(new URL("../../evidence/base-pair-execution-vectors.json",import.meta.url))).contracts;
contracts.dexStrategy=contracts.strategy;
assert.equal(samples.length,3);
for(const {request,planner:p,calls} of samples) {
  const read=(to,data)=>decodePair(calls[to+"/"+data],1)[0];
  const [srSupply,srValue,,jrSupply,jrValue]=decodePair(calls[contracts.controller+"/0xf1238945"],6,true);
  const usdOnly=request.usdAmtOut===String(2n**256n-1n);
  const btcOnly=request.usdAmtOut==="0";
  const req={deposit:false,usd:BigInt(request.usdVaultNotesAmtIn),btc:BigInt(request.jrVaultNotesAmtIn),usdOnly,btcOnly};
  const subDR=await exitBounds(read,contracts,{srSupply,srValue,jrSupply,jrValue},req);
  assert.deepEqual(subDR.map(String),Object.values(p.limits.drSlippage.subDR));
  const allocation={subDR,underlyingToTrade:usdOnly?BigInt(samples.find(x=>x.request.usdAmtOut==null).planner.expected.underlyingAmtOut):0n};
  const tx=pairTransaction(contracts,req,allocation,[1n,1n],900n);
  const encoded=decodePair("0x"+tx.data.slice(10),16);
  assert.deepEqual(encoded.slice(3,8),Object.values(p.order).map(BigInt));
  assert.deepEqual(encoded.slice(10,12),subDR);
  assert.equal(encoded[14],BigInt(usdOnly||btcOnly));
}
console.log("PASS 3 pinned redemption plans: both, BTC only and USDC only; order fields, subDR bounds and UI health flag");
