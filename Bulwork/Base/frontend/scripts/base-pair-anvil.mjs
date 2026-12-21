// Integration test for a disposable, freshly seeded local Genesis chain only.
// It mines blocks, advances local time, and restores a snapshot on completion.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { summarizePairReceipt, loadSettlement } from "../src/base-settlement.js";
import { quotePair, pairApprovals, decodePair, PAIR } from "../src/base-pair.js";
import { encodeUintWord as u, encodeAddressWord as a } from "../src/wallet.js";

const manifest = JSON.parse(readFileSync(process.env.FRONTEND_DEPLOYMENT_MANIFEST,"utf8"));
assert.equal(manifest.chainId,31337);
assert.match(manifest.classification,/^LOCAL-CLEANROOM/);
assert.match(manifest.rpcUrl,/^http:\/\/127\.0\.0\.1:[0-9]+\/?$/);
const config = {...manifest,transactionMode:"enabled"};
const c = config.contracts;
const admin = config.roles.admin;
const rpc = async (method,...params) => {
  const r = await fetch(config.rpcUrl,{method:"POST",redirect:"error",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})});
  const response = await r.json();
  if (response.error) throw new Error(JSON.stringify(response.error));
  return response.result;
};
assert.equal(await rpc("eth_chainId"),"0x7a69");
assert.match(await rpc("web3_clientVersion"),/anvil/i);
const client = {
  latestBlock:() => rpc("eth_getBlockByNumber","latest",false),
  readCall:(tx,block) => rpc("eth_call",tx,block)
};
async function send(from,to,data,status="0x1") {
  const tx = {from,to,data,gas:"0x989680"};
  if (status === "0x1") await client.readCall(tx,"latest");
  const hash = await rpc("eth_sendTransaction",tx);
  await rpc("anvil_mine",2);
  const receipt = await rpc("eth_getTransactionReceipt",hash);
  assert.equal(receipt.status,status);
  return receipt;
}
const read = async (to,data) => BigInt(await client.readCall({to,data},"latest"));
const assets = [c.usdVault,c.jrVault,c.underlying,c.usd,c.perpSr,c.perpJr];
const balances = user => Promise.all(assets.map(token=>read(token,"0x70a08231"+a(user))));
const [A,B,C] = await rpc("eth_accounts");
async function prepare(user,input) {
  for (const i of pairApprovals(config,input).approvals)
    await send(user,i.token,"0x095ea7b3"+a(i.spender)+u(i.amount));
  return quotePair(client,config,user,input);
}
async function execute(user,input) {
  const plan = await prepare(user,input);
  const before = await balances(user);
  const receipt = await send(user,c.pairRouter,plan.transaction.data);
  const settled = summarizePairReceipt(receipt,{contracts:c,account:user,hash:receipt.transactionHash,
    blockHash:receipt.blockHash,reserve:plan.reserve});
  assert(settled.executionWei>0n);
  if (input.deposit) {
    assert(plan.feeEstimate!==null);
    assert(settled.marked!==null);
    assert.deepEqual(assets.map(k=>settled.refunds[Object.keys(c).find(key=>c[key]===k)]??0n),plan.amounts);
  }
  if (!input.deposit) {
    assert(plan.transaction.data.startsWith(PAIR.redeemProtected));
    const api = {...client, rawReceipt:async()=>receipt};
    const confirmed={hash:receipt.transactionHash,receipt};
    const actual=await loadSettlement(api,config,user,plan,confirmed);
    assert.deepEqual(actual.paid,plan.amounts);
    await assert.rejects(loadSettlement(api,config,user,{...plan,floors:plan.amounts.map(x=>x+1n)},confirmed));
  }
  console.log("Operation fees",settled.fees,"execution wei",settled.executionWei);
  const delta = (await balances(user)).map((amount,i)=>amount-before[i]);
  const expected = input.deposit
    ? [0n,0n,-input.btc,-input.usd,0n,0n].map((amount,i)=>amount+plan.amounts[i])
    : [-input.usd,-input.btc,plan.amounts[1],plan.amounts[0],0n,0n];
  assert.deepEqual(delta,expected);
  assert.deepEqual(await balances(c.pairRouter),assets.map(()=>0n));
  console.log(plan.operation,input,"received",plan.amounts);
}
const snapshot = await rpc("evm_snapshot");
try {
  assert.equal(await read(c.usdVault,"0x77b2ad30"),0n,"Use a fresh Genesis test deployment");
  for (const user of [A,B,C]) for (const token of [c.underlying,c.usd])
    await send(admin,token,"0x40c10f19"+a(user)+u(5000000000n));
  const baseProfile = await read(c.usdVault,"0x97337835") === 1053564994000000000n;
  await execute(A,{deposit:true,btc:baseProfile ? 12500000n : 1000000n,usd:0n});
  const capacity = async () => decodePair(await client.readCall({to:c.usdVault,data:"0x2e719f5d",from:admin},"latest"),4,true);
  if (baseProfile) {
    assert.equal((await capacity())[0],0n,"balanced vault should not trade");
    // A separate direct JR purchase creates demand outside the USD vault band.
    const n = 5000000n;
    await send(admin,c.underlying,"0x40c10f19"+a(admin)+u(n));
    await send(admin,c.underlying,"0x095ea7b3"+a(c.controller)+u(n));
    await send(admin,c.controller,"0x00a9fae0"+[0n,n,0n,1n].map(u).join(""));
  }
  await rpc("evm_increaseTime",18000);
  await rpc("anvil_mine",1);
  console.log("USD capacity before trade",await capacity());
  if (baseProfile && process.env.BASE_LOCAL_INVENTORY_ADDRESS) {
    const file = fileURLToPath(new URL("../../script/rehearse_base_inventory.py",import.meta.url));
    process.stdout.write(execFileSync("python3",["-B",file],{encoding:"utf8"}));
  }
  for (const vault of [c.usdVault,c.jrVault]) {
    console.log("Rebalancing",vault === c.usdVault ? "USD" : "JR");
    if (baseProfile && vault === c.jrVault) {
      await assert.rejects(client.readCall({from:admin,to:vault,data:"0x7d7c2a1c"},"latest"),/00219cf1/);
    } else await send(admin,vault,"0x7d7c2a1c");
  }
  const mix = [await read(c.usdVault,"0x048e1399"),await read(c.usdVault,"0x77b2ad30")];
  console.log("After rebalance, USDC/SR",mix);
  assert(mix.every(x=>x>0n));
  if (baseProfile && process.env.KEEPER_SIX==="1") {
    const {verifyMarket}=await import("./keeper-anvil.mjs");
    await verifyMarket({client,c,rpc,prepare,execute,user:B});
  }
  const input = {deposit:true,btc:100000n,usd:0n};
  const plan = await prepare(B,input);
  const original = plan.transaction.data;
  const compat = PAIR.deposit+original.slice(10,10+16*64);
  const readB = async data => decodePair(await client.readCall({from:B,to:c.pairRouter,data},"latest"),6);
  const noSr = decodePair("0x"+compat.slice(10),16);
  noSr[7]=noSr[9]=noSr[10]=0n;
  const zero = await readB(PAIR.deposit+noSr.map(u).join(""));
  assert.equal(zero[0],0n);
  assert.deepEqual(await readB(compat),plan.amounts);
  console.log("With zero SR allocation",zero,"corrected",plan.amounts,"minimums",plan.floors);
  const point = await rpc("evm_snapshot");
  await execute(C,{deposit:true,btc:12500000n,usd:0n});
  await assert.rejects(readB(compat),/de5cbb9a/);
  await assert.rejects(readB(original),/de5cbb9a/);
  // Isolate the refund-floor regression on Anvil. The production quote
  // now rejects the stale order earlier, at the subordination ratio check.
  const wide = decodePair("0x"+original.slice(10),21);
  wide[11]=0n; wide[12]=(1n<<256n)-1n;
  const changed = await readB(PAIR.deposit+wide.slice(0,16).map(u).join(""));
  assert(changed[0]>=plan.floors[0] && changed[1]>=plan.floors[1]);
  assert(changed.some((x,i)=>i>=2 && x<plan.floors[i]));
  const before = await balances(B);
  await assert.rejects(readB(PAIR.protected+wide.map(u).join("")),/850c6f76/);
  await send(B,c.pairRouter,original,"0x0");
  assert.deepEqual(await balances(B),before);
  console.log("Legacy would return",changed,"protected order reverted, six balances unchanged");
  await execute(B,input);
  assert(await rpc("evm_revert",point));
  await execute(B,input);
  await execute(C,{deposit:true,btc:0n,usd:50000000n});
  await execute(C,{deposit:true,btc:200000n,usd:80000000n,bps:7200n});
  for (const user of [B,C,A]) {
    const [usd,btc] = await balances(user);
    await execute(user,{deposit:false,usd,btc,btcOnly:user===C,usdOnly:user===B});
    assert.deepEqual((await balances(user)).slice(0,2),[0n,0n]);
  }
} finally {
  assert(await rpc("evm_revert",snapshot));
}
console.log("PASS all three wallets exited both vaults and the snapshot was restored");
