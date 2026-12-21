// The controller reports gross operation fees in the charged token. The
// protocol share is already included. Preserve raw units even when a small
// fee rounds to zero in the marked cbBTC valuation.
const OP = "0x9e03bc7cc34768c06442831b31f8f3b829f42a93c54a2c0777d51287ac154ca5";
const SWAP = "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const lower = x => String(x || "").toLowerCase();
function check(ok) { if (!ok) throw new Error("Settlement data unavailable."); }
function address(x) {
  check(/^0x[a-f0-9]{40}$/.test(lower(x)) && BigInt(x) !== 0n);
  return lower(x);
}
function topic(x) {
  check(/^0x0{24}[a-f0-9]{40}$/i.test(x));
  return "0x" + x.slice(-40).toLowerCase();
}
function words(log, n) {
  check(!log.removed && /^0x[a-f0-9]+$/i.test(log.data) && log.data.length === n*64+2);
  return Array.from({length:n}, (_,i)=>BigInt("0x"+log.data.slice(2+i*64,66+i*64)));
}
function quantity(x) {
  check(typeof x === "string" && /^0x[0-9a-f]+$/i.test(x));
  return BigInt(x);
}

export function weightedMintFee(srIn, jrIn, srRate, jrRate) {
  const wad = 10n**18n;
  check([srIn,jrIn,srRate,jrRate].every(x=>typeof x==="bigint" && x>=0n));
  check((!srIn || srRate<wad) && (!jrIn || jrRate<wad));
  return (srIn*srRate + jrIn*jrRate) / wad;
}

export function summarizePairReceipt(receipt, {contracts:c,account,hash,blockHash,reserve,pool}) {
  check(/^0x[a-f0-9]{64}$/i.test(hash) && /^0x[a-f0-9]{64}$/i.test(blockHash));
  check(quantity(receipt.status) === 1n && lower(receipt.transactionHash) === lower(hash) &&
    lower(receipt.blockHash) === lower(blockHash) && address(receipt.to) === address(c.pairRouter) &&
    address(receipt.from) === address(account) && Array.isArray(receipt.logs));
  const owner = address(account), controller = address(c.controller);
  const names = new Map(["perpSr","perpJr","underlying","usd","usdVault","jrVault"].map(k=>[address(c[k]),k]));
  check(names.size === 6);
  const fees = {}, refunds = {}, swaps = [], minted = {}, delivered = {};
  for (const log of receipt.logs) {
    const emitter = lower(log.address), event = lower(log.topics?.[0]);
    if (log.transactionHash) check(lower(log.transactionHash) === lower(hash));
    if (log.blockHash) check(lower(log.blockHash) === lower(blockHash));
    if (event === OP && emitter === controller) {
      check(log.topics.length === 2);
      const k = names.get(topic(log.topics[1]));
      check(["perpSr","perpJr","underlying"].includes(k));
      const [gross,protocol] = words(log,2);
      check(protocol <= gross);
      const row = fees[k] ??= {gross:0n,protocol:0n,marked:0n};
      row.gross += gross;
      row.protocol += protocol;
      if (k === "underlying") row.marked += gross;
      else {
        const side = k === "perpSr" ? "sr" : "jr";
        const supply = reserve?.[side+"Supply"], value = reserve?.[side+"Value"];
        if (!supply || !value) row.marked = null;
        else row.marked += gross * value / supply;
      }
    } else if (event === TRANSFER && names.has(emitter) && log.topics.length === 3) {
      const k = names.get(emitter), sender = topic(log.topics[1]), recipient = topic(log.topics[2]);
      const amount = words(log,1)[0], router = lower(c.pairRouter);
      if (sender === router && recipient === owner) refunds[k] = (refunds[k] ?? 0n) + amount;
      if (BigInt(sender) === 0n && recipient === controller) minted[k] = (minted[k] ?? 0n) + amount;
      if (sender === controller && recipient === router) delivered[k] = (delivered[k] ?? 0n) + amount;
    } else if (event === SWAP && pool && emitter === address(pool)) {
      const [a,b] = words(log,5).map(x=>BigInt.asIntN(256,x));
      check(a*b < 0n);
      // Uniswap V3 orders token0 and token1 by address. Signs are pool deltas.
      const [usd,btc] = lower(c.usd) < lower(c.underlying) ? [a,b] : [b,a];
      swaps.push({usd,btc});
    }
  }
  // On a pair mint the controller receives gross shares, then sends the
  // router the net shares. Cross-check the two independent receipt paths.
  for (const k of ["perpSr","perpJr"]) {
    if (minted[k] && delivered[k]) {
      check(fees[k] && minted[k]-delivered[k] === fees[k].gross);
      fees[k].minted = minted[k];
      fees[k].delivered = delivered[k];
    }
  }
  const rows = Object.values(fees);
  const marked = rows.length && rows.every(x=>x.marked!==null) ? rows.reduce((a,x)=>a+x.marked,0n) : null;
  const executionWei = quantity(receipt.gasUsed)*quantity(receipt.effectiveGasPrice);
  const l1Wei = receipt.l1Fee == null ? null : quantity(receipt.l1Fee);
  return {fees,marked,refunds,swaps,executionWei,l1Wei};
}

export async function loadSettlement(api, config, account, plan, result) {
  const c = config.contracts, hash = result.hash;
  const raw = await api.rawReceipt(hash);
  const tag = raw.blockNumber;
  check(quantity(tag) === BigInt(result.receipt.blockNumber));
  let pool;
  try {
    const encoded = await api.readCall({to:c.dexStrategy,data:"0x16f0115b"},tag);
    pool = address(topic(encoded));
  } catch { /* A missing pool getter must not suppress recorded operation fees. */ }
  const summary = summarizePairReceipt(raw,{contracts:c,account,hash,blockHash:result.receipt.blockHash,reserve:plan.reserve,pool});
  if (plan.operation === "redeem") {
    const paid = [summary.refunds.usd ?? 0n, summary.refunds.underlying ?? 0n];
    check(paid.some(x => x>0n) && paid.every((x,i) => x >= plan.floors[i]));
    summary.paid = paid;
  }
  return summary;
}

export function settlementText(s, deposit, units) {
  const token = {perpSr:"SR",perpJr:"JR",underlying:"cbBTC",usd:"USDC"};
  const lines = Object.entries(s.fees).map(([k,x])=>
    units(x.gross,8)+" "+token[k]+" (protocol share "+units(x.protocol,8)+")");
  const parts = [lines.length ? "Operation fees paid · "+lines.join(", ") : "Operation fees unavailable"];
  if (s.marked !== null) {
    const roundedAway = s.marked === 0n && Object.values(s.fees).some(x=>x.gross>0n);
    parts.push(roundedAway ? "Below quote conversion precision" :
      "At quote prices · "+units(s.marked,8)+" cbBTC");
  }
  for (const {usd,btc} of s.swaps) parts.push("Pool fill · "+(usd>0n
    ? units(usd,6)+" USDC → "+units(-btc,8)+" cbBTC"
    : units(btc,8)+" cbBTC → "+units(-usd,6)+" USDC"));
  if (!deposit && s.paid) parts.push("Received · "+units(s.paid[0],6)+" USDC + "+units(s.paid[1],8)+" cbBTC");
  if (deposit) for (const [k,x] of Object.entries(s.refunds)) {
    if (x && token[k]) parts.push("Returned · "+units(x,k==="usd"?6:8)+" "+token[k]);
  }
  parts.push("Execution · "+units(s.executionWei,18)+" ETH (excludes approvals)");
  if (s.l1Wei !== null) parts.push("L1 data · "+units(s.l1Wei,18)+" ETH");
  return parts.join(" · ");
}
