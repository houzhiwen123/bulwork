import {createSnapshot} from "../keeper-simulation.mjs";
import assert from "node:assert/strict";
import {readMarket,rate,capacity,indicative,vaultStats,recheckPair} from "../src/keeper-market.js";
import {estimateFees,decodePair,feeChanges} from "../src/base-pair.js";
import {keeperMarket} from "../runtime.mjs";

export async function verifyMarket({client,c,rpc,execute,prepare,user}) {
  const head=await client.latestBlock();
  const call=tx=>client.readCall(tx,head.number);
  const read=async(to,data,n=1)=>decodePair(await call({to,data}),n)[0];
  const s=await readMarket(call,c);
  const opts={manifestPath:process.env.FRONTEND_DEPLOYMENT_MANIFEST};
  const calls=[];
  const snap=await keeperMarket({...opts,fetchImpl:(url,init)=>{
    const {method,params}=JSON.parse(init.body);
    calls.push(method);
    assert.ok(["eth_call","eth_getBlockByNumber","eth_blockNumber","eth_chainId"].includes(method));
    if(method==="eth_call") assert.equal(params[1],head.number);
    return fetch(url,init);
  }});
  assert.equal(snap.blockHash,head.hash);
  assert.equal(BigInt(snap.market.cash),s.cash);
  await assert.rejects(keeperMarket({...opts,rpcUrl:"https://invalid.example"}));
  await assert.rejects(keeperMarket({...opts,fetchImpl:async(url,init)=>{
    if(JSON.parse(init.body).method==="eth_chainId") return Response.json({result:"0x2105"});
    return fetch(url,init);
  }}),/Wrong chain/);
  let hits=0;
  await assert.rejects(keeperMarket({...opts,fetchImpl:async(url,init)=>{
    const res=await fetch(url,init);
    if(JSON.parse(init.body).method!=="eth_getBlockByNumber" || ++hits<2) return res;
    const payload=await res.json();
    payload.result.hash="0x"+"00".repeat(32);
    return Response.json(payload);
  }}),/Block changed/);
  console.log("PASS read-only snapshot",calls.length,"calls pinned, nonlocal RPC, wrong chain and block replacement rejected");
  const active=await keeperMarket({...opts,prepare:createSnapshot});
  assert.equal(active.meta.blockHash,head.hash);
  for(const [i,side] of ["both","junior","senior"].entries()) {
    const row=active.meta.limits[i];
    assert.ok(row.limit===null ? row.hi===null && row.by===null :
      row.limit>=0n && row.hi>row.limit && row.by);
    console.log("Live capacity",side,"sats",String(row.limit),"stop",row.by,side==="both"?"":vaultStats(s,side));
    assert(capacity(s,side)!==null,"archived indicative model available for comparison");
  }
  for(const [mode,input] of [
    ["junior",{btc:500000n,usd:0n}],
    ["senior",{btc:0n,usd:100000000n}],
    ["both",{btc:500000n,usd:100000000n,bps:6700n}],
    ["both",{btc:500000n,usd:0n}]
  ]) {
    const q=await active.quote(input,mode);
    const raw=await active.execution({kind:"mint",sr:q.legs.srIn,jr:q.legs.jrIn});
    assert.equal(q.blockHash,head.hash);
    assert.equal(q.fee.raw,raw.value);
    assert.equal(q.limit.bps,q.bps);
  }
  assert.equal((await client.latestBlock()).hash,head.hash);
  console.log("PASS live junior, senior, mixed manual and auto capacities plus fee checks without mining");
  let tests=0;
  for(const srIn of [0n,1n,300n,10000n,2200000n,8000000n]) for(const jrIn of [0n,2n,20000n,4000000n,10000000n,16000000n]) {
    const a={srIn,jrIn}, changes=feeChanges(s,a,s.target);
    const expected=srIn*rate(s.srFees,changes)+jrIn*rate(s.jrFees,changes);
    const actual=await estimateFees(read,c,s,a);
    assert.equal(actual.raw,expected);
    tests++;
  }
  console.log("PASS",tests,"weighted curve calculations versus FeePolicy at same block");
  for(const bps of [5000n,10000n]) {
    const point=await rpc("evm_snapshot");
    try {
      const input={deposit:true,usd:0n,btc:500000n,bps};
      const q=indicative(s,input);
      const plan=await prepare(user,input);
      assert.equal(q.share,plan.allocation.share);
      assert(plan.amounts[1]>0n && plan.floors[1]>0n);
      assert.equal(plan.amounts[0]===0n,bps===10000n);
      assert.equal(plan.floors[0]===0n,bps===10000n);
      await recheckPair(client,c,plan,true);
      await execute(user,input);
      console.log("PASS protected deposit at manual JR",Number(bps)/100,"%");
    } finally {assert(await rpc("evm_revert",point));}
  }
  if (process.env.KEEPER_BROWSER==="1") {
    const {checkBrowser}=await import("./keeper-browser.mjs");
    await checkBrowser({rpc,user,c,s});
  }
}
