import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {PAIR, decodePair, depositDR, quotePair} from "../src/base-pair.js";
import {market} from "./auto-pool.mjs";

const load = file => JSON.parse(readFileSync(new URL("../../evidence/"+file,import.meta.url)));
const rows = [...load("base-auto-orders-v2.json"), ...load("base-auto-orders-dec17.json")];
const c = load("base-pair-execution-vectors.json").contracts;
const account = "0x"+"ab".repeat(20);
const config = {transactionMode:"enabled",chainId:8453,contracts:{
  ...c,dexStrategy:c.strategy,underlyingOracle:"0x"+"bc".repeat(20)
}};
const encode = values => "0x"+values.map(v=>BigInt(v).toString(16).padStart(64,"0")).join("");
assert.equal(rows.length,27);
assert.equal(new Set(rows.map(x => x.response.block)).size,rows.length);
const extra=load("base-auto-steps-20261218.json"),used=new Set(),report={};
let mixed = 0;
for (const row of rows) {
  const {params,input,dex} = market(row);
  const r = row.response, exp = r.expected;
  const block = {number:"0x"+BigInt(r.block).toString(16),timestamp:"0x100"};
  const observed = [];
  const client = {
    latestBlock: async () => block,
    async readCall(tx,tag) {
      assert.equal(tag,block.number);
      assert.equal(tx.from,account);
      const selector = tx.data.slice(0,10);
      if (tx.to === c.pairRouter) {
        assert.equal(selector,PAIR.protected);
        const words = decodePair("0x"+tx.data.slice(10),21);
        const order = words.slice(3,9).map(String);
        const sim = row.simulations.find(s=>s.order.join()===order.join());
        observed.push(words);
        if (sim) return encode(sim.out);
        // New intermediate requests have separately pinned public router
        // results. Never substitute the final planner amount in their place.
        const key=tag+"/"+c.pairRouter+"/"+PAIR.deposit+tx.data.slice(10,10+16*64);
        assert.ok(extra[key],"unobserved preview "+r.block+" "+order.join());
        used.add(key);
        return extra[key];
      }
      if (selector==="0xb6466384") {
        const [sell,,amount]=decodePair("0x"+tx.data.slice(10),3);
        return encode([await dex(amount,sell===BigInt(c.underlying))]);
      }
      if (selector==="0xf1238945") return encode(row.readings.state);
      if (selector==="0xd0b976d1") return encode([params.ratio]);
      if (selector==="0x97337835") return encode([params.targetDR]);
      if (["0x27c17194","0xe64b5b05"].includes(selector)) return encode([params.spot]);
      // The UI-only valuation and optional live fee query are outside this fixture.
      if (["0x97b3fcaa","0x18160ddd"].includes(selector)) return encode([1]);
      if (["0x46b16687","0x82589038"].includes(selector)) throw new Error("No display fees");
      if (selector.slice(2) in row.readings) return encode([row.readings[selector.slice(2)]]);
      throw new Error("Unexpected read "+selector);
    }
  };
  const plan = await quotePair(client,config,account,input);
  const signed = observed.at(-1);
  assert.equal(plan.transaction.data,PAIR.protected+encode(signed).slice(2));
  assert.deepEqual(signed.slice(3,9).map(String),Object.values(r.order));
  assert.deepEqual(plan.amounts.map(String),[exp.usdVaultNotes,exp.jrVaultNotes,...Object.values(exp.refund)]);
  assert.deepEqual(signed.slice(9,11).map(String),[r.limits.minUsdVaultNotesAmtOut,r.limits.minJrVaultNotesAmtOut]);
  assert.deepEqual(signed.slice(11,13).map(String),Object.values(r.limits.drSlippage.subDR));
  assert.deepEqual(depositDR(params,plan.allocation).map(String),[exp.preSubDR,exp.postSubDR]);
  assert.equal(signed[15],1n);
  assert.deepEqual(signed.slice(16,20),plan.floors.slice(2));
  assert.equal(signed[20],556n);
  assert.equal(plan.allocation.finalShare,BigInt(exp.jrShare));
  report[r.block]=plan.allocation.finalShare.toString();
  const count=row.simulations.length+(row.simulations.length===2 ? 2 : 1);
  assert.equal(observed.length,count);
  // A new pass is required only when the first withdrawal left spendable change.
  if (!observed[0][8] && signed[8]) mixed++;
}
assert.equal(mixed,4);
assert.equal(used.size,18);
assert.equal(used.size,Object.keys(extra).length);
if(process.argv.includes("--report")) console.log(JSON.stringify(report));
console.log("PASS Base auto allocation, 27 orders, fork outputs, limits, 4 changes from SR-only to mixed");
