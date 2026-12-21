import assert from "node:assert/strict";
import { allocatePair, checkRefundSupport, pairMinimums, pairApprovals, quotePair, decodePair, PAIR } from "../src/base-pair.js";
import { buildSingleAssetUsdPlan, createWalletClient, encodeUintWord as word } from "../src/wallet.js";

const c = Object.fromEntries(["pairRouter","usdVault","jrVault","dexStrategy","underlying","usd","underlyingOracle","controller","usdRouter"]
  .map((key,i) => [key,"0x"+String(i+1).padStart(40,"0")]));
const config = {contracts:c,transactionMode:"enabled",chainId:31337};
const btc = {deposit:true,btc:100000n,usd:0n};
const snapshot = {ratio:3000000000000000000n,targetDR:10n**18n,price:80000n*10n**18n,spot:80000n*10n**18n,usdTvl:100n*10n**18n,jrTvl:375000n,
  cash:50000000n,sr:5000000000n,idle:1000000n,jr:1000000n,
  srSupply:80000n,srValue:1n,jrSupply:80000n,jrValue:1n};
const alloc = s => allocatePair({...btc,bps:7500n},{...snapshot,...s},async x=>x*800n);
const mixed = await alloc({});
assert.equal(mixed.bps,7500n);
assert(mixed.btcSwap > 0n && mixed.srIn > 0n && mixed.jrIn > 0n);
assert(mixed.btcSwap+mixed.srIn+mixed.jrIn < btc.btc);
assert.equal((await alloc({sr:0n})).srIn,0n);
assert.equal((await alloc({cash:0n})).btcSwap,0n);
assert.equal((await alloc({jr:0n})).jrIn,0n);
const deployedJr = await alloc({idle:0n});
assert([0n,1n].includes(btc.btc-deployedJr.btcSwap-deployedJr.srIn-deployedJr.jrIn));
for (const invalid of [{cash:0n,sr:0n},{srValue:0n},{jrSupply:0n},{price:0n},{idle:0n,jr:0n}])
  await assert.rejects(alloc(invalid),/unavailable/);
await assert.rejects(allocatePair({...btc,btc:1n,bps:7500n},snapshot),/too small/);
const jrOnly = await allocatePair({...btc,bps:10000n},snapshot);
assert.equal(jrOnly.only,"jr");
assert.equal(jrOnly.srIn,0n);
assert(jrOnly.jrIn>0n);
await assert.rejects(allocatePair({...btc,bps:10001n},snapshot),/allocation/);
const usd = {...btc,usd:50000000n,btc:0n};
const split = await allocatePair({...usd,bps:7500n},snapshot,x=>x/800n);
assert(split.usdSwap>0n && split.btcSwap===0n && split.srIn>0n);
assert.deepEqual(pairMinimums([200n,201n,0n,1n,2n,53n],true),[199n,199n,0n,1n,2n,53n]);
assert.throws(()=>pairMinimums([0n,1n,2n,3n,4n,5n],true));
assert.throws(()=>pairMinimums([0n,0n],false));
assert.throws(()=>pairApprovals({...config,transactionMode:"preview"},btc));
assert.throws(()=>pairApprovals(config,{...btc,usd:-1n}));
assert.equal(pairApprovals(config,usd).approvals[0].token,c.usd);
assert.equal(pairApprovals(config,{...usd,btc:1n}).approvals.length,2);
const account="0x"+"ab".repeat(20);
const outputs = [200n,201n,5n,6n,7n,8n];
const encode = xs => "0x"+xs.map(word).join("");
const calls=[];
const client={
  latestBlock:async()=>({number:"0xabc",timestamp:"0x100"}),
  async readCall(tx,tag){
    assert.equal(tag,"0xabc");
    assert.equal(tx.from,account);
    if(tx.to===c.pairRouter) {
      calls.push(tx.data);
      return encode((tx.data.startsWith(PAIR.redeem)||tx.data.startsWith(PAIR.redeemProtected)) ? [50n,500n] : outputs);
    }
    if(tx.data==="0xf1238945")return encode([800000000000n,10000000n,0n,800000000000n,10000000n,0n,0n,0n]);
    if(tx.data.startsWith("0xe64b5b05")) return encode([snapshot.spot]);
    if(tx.data.startsWith("0xb6466384")) return encode([BigInt("0x"+tx.data.slice(-64))*800n]);
    const fields={"0x97337835":1053564994000000000n,"0x048e1399":snapshot.cash,"0x77b2ad30":snapshot.sr,"0x59356c5c":snapshot.idle,
      "0x20991f30":snapshot.jr,"0x27c17194":snapshot.price,"0xd0b976d1":2847475019000000000n,
      "0x97b3fcaa":1000n,"0x18160ddd":1000n};
    return encode([fields[tx.data]]);
  }
};
const plan=await quotePair(client,config,account,{...btc,bps:7500n});
assert.equal(calls.length,2);
assert(calls.every(data=>data.startsWith(PAIR.protected)));
const words=decodePair("0x"+plan.transaction.data.slice(10),21);
assert.equal(words[3],0n);
assert.equal(words[4],100000n);
assert.deepEqual([...words.slice(9,11),...words.slice(16,20)],plan.floors);
assert.equal(words[20],556n);
const noSrSupply={...client,readCall:async(tx,tag)=>{
  if(tx.to===c.usdVault && tx.data==="0x18160ddd") return encode([0n]);
  if(tx.to===c.pairRouter) return encode([0n,201n,0n,0n,0n,0n]);
  return client.readCall(tx,tag);
}};
const noSrPlan=await quotePair(noSrSupply,config,account,{...btc,bps:10000n});
assert.equal(noSrPlan.floors[0],0n);
assert(noSrPlan.floors[1]>0n);
await assert.rejects(quotePair(noSrSupply,config,account,{...btc,bps:5000n}),/No executable/);
await assert.rejects(quotePair({...noSrSupply,readCall:(tx,tag)=>tx.to===c.pairRouter?encode(outputs):noSrSupply.readCall(tx,tag)},config,account,{...btc,bps:5000n}),/Vault price unavailable/);
console.log("PASS unselected SR with zero note supply allowed, missing SR output or price on dual order blocked");
for(const btcOnly of [true,false]){
  const exit=await quotePair(client,config,account,{deposit:false,btc:3n,usd:2n,btcOnly});
  assert(exit.transaction.data.startsWith(PAIR.redeemProtected));
  const order=decodePair("0x"+exit.transaction.data.slice(10),16);
  assert.equal(order[15],556n);
  assert.equal(order[14],btcOnly ? 1n : 0n);
  assert.equal(exit.impact.before,2400n);
  assert.equal(exit.impact.after,400050n);
  assert.equal(order[5],btcOnly ? 0n : (1n<<256n)-1n);
  assert.deepEqual(order.slice(8,10),[50n,498n]);
}
await assert.rejects(checkRefundSupport({readCall:async()=>"0x"},config,account),/No approval/);
await checkRefundSupport({readCall:async()=>{throw {data:"0x8727a7f9"};}},config,account);
await assert.rejects(quotePair({...client,readCall:async()=>"0x"},config,account,btc),/Unexpected/);
const limits=["1","2","3","4"];
for(const operation of ["deposit","redeem"]) {
  const make = dr => buildSingleAssetUsdPlan({config:{...config,usdRouterDrLimits:dr},operation,amount:1n,expectedOut:5n});
  const legacy=make(undefined).transaction.data;
  const current=make(limits).transaction.data;
  assert.equal(current.slice(0,10),operation==="deposit" ? "0xad550cf2" : "0xee31b016");
  assert.equal(current.slice(10),legacy.slice(10)+limits.map(word).join(""));
  assert.throws(()=>make(["3","2","1","4"]),/range/);
  assert.throws(()=>make(null),/four/);
}
const wallet=createWalletClient({request:async({method})=>{
  if (method==="eth_accounts")return [account];
  if (method==="eth_chainId")return "0x7a69";
  if (method==="eth_call")return encode([0n]);
  assert.fail("unexpected "+method);
}});
await assert.rejects(wallet.executePlan(pairApprovals(config,btc),account),/Review/);
await assert.rejects(wallet.executePlan(plan,account),/Allowance changed/);
console.log("PASS Base pair allocation, protected minimums, pinned quotes, wallet and USD router compatibility");

const noMark = await quotePair({...client,async readCall(tx,tag) {
  if (tx.to===c.controller) throw new Error("marks unavailable");
  return client.readCall(tx,tag);
}},config,account,{deposit:false,btc:5n,usd:0n});
assert.equal(noMark.reserve,null);
assert.deepEqual(noMark.amounts,[50n,500n]);

{
  const usdc={deposit:false,btc:3n,usd:2n,usdOnly:true};
  const swaps=[];
  const selling={...client,readCall:async(tx,tag)=>{
    if(tx.to!==c.pairRouter) return client.readCall(tx,tag);
    const sell=BigInt("0x"+tx.data.slice(10+64*6,10+64*7));
    swaps.push(sell);
    return encode(sell?[395000n,4n]:[50n,500n]);
  }};
  const exit=await quotePair(selling,config,account,usdc);
  assert.deepEqual(swaps,[0n,500n,500n]);
  assert.deepEqual(exit.amounts,[395000n,4n]);
  assert.deepEqual(exit.floors,[393025n,4n]);
  assert.equal(exit.transaction.data.slice(0,10),PAIR.redeemProtected);
  assert.throws(()=>pairApprovals(config,{...usdc,btcOnly:true}),/direction/);
  await assert.rejects(quotePair(client,config,account,usdc),/No executable USDC/);
  assert.deepEqual(pairMinimums([1n,1n,0n,0n,0n,0n],true),[1n,1n,0n,0n,0n,0n]);
}

// Exit approval must not be offered to an old router that only accepts
// the deposit extension, even if the underlying legacy quote would work.
let exitProbe;
await checkRefundSupport({readCall:async tx=>{exitProbe=tx; throw {data:"0x8727a7f9"};}},config,account,false);
assert.equal(exitProbe.data.slice(0,10),PAIR.redeemProtected);
assert.equal(decodePair("0x"+exitProbe.data.slice(10),16)[15],0n);
await assert.rejects(checkRefundSupport({readCall:async()=>{throw {data:"0x00000000"};}},config,account,false),/No approval/);
console.log("PASS protected exit checks, USDC conversion, partial fill, stale deployments");
