import { depositLimits, costFloor } from "./keeper-cost.js";
import { weightedMintFee } from "./base-settlement.js";
import { encodeCall, encodeAddressWord, encodeUintWord } from "./wallet.js";

// Static tuples in IBasePairRouter. The local protected entry extends the
// Base deposit order with four refund floors and a block-time deadline.
export const PAIR = Object.freeze({ deposit: "0x0176cb45", protected: "0xbe0dd909", redeem: "0xb2a72016", redeemProtected: "0x806fbffe" });
const MAX = (1n << 256n) - 1n;
const SCALE = 10n ** 20n; // cbBTC raw units * priceWad / SCALE -> USDC raw units
const ceil = (x, y) => (x + y - 1n) / y;
const positive = (x) => typeof x === "bigint" && x > 0n && x <= MAX;
const small = () => { throw new Error("Amount too small to fund both vaults at this mix."); };

export function decodePair(data, size, allowExtra = false) {
  if (!/^0x(?:[a-fA-F0-9]{64})+$/.test(data) || data.length < 2 + size * 64 ||
      (!allowExtra && data.length !== 2 + size * 64)) throw new Error("Unexpected contract response");
  return Array.from({length:size}, (_, i) => BigInt("0x" + data.slice(2 + i * 64, 66 + i * 64)));
}

// Only an order that explicitly put nothing in a vault may have zero
// minimum notes for that vault. Never infer a single leg from a bad quote.
export function pairMinimums(amounts, deposit, allocation = null) {
  const skipSr = allocation?.only === "jr", skipJr = allocation?.only === "sr";
  if (!Array.isArray(amounts) || amounts.length !== (deposit ? 6 : 2) ||
      amounts.some(x => typeof x !== "bigint" || x < 0n || x > MAX) ||
      (deposit ? ((amounts[0] === 0n) !== skipSr || (amounts[1] === 0n) !== skipJr)
               : !amounts[0] && !amounts[1])) {
    throw new Error("No executable quote. Increase the amount or check the vault mix.");
  }
  return amounts.map((x,i) => deposit && i < 2
    ? (x === 0n ? 0n : x * 995n / 1000n || 1n)
    : ceil(x * 995n, 1000n));
}

const WAD = 10n**18n;

// Solve (JR + x * jrExposure) / (SR + (T - x) * srExposure)
// = systemRatio * targetDR. Keep full precision through the swap sizing.
// The two idle balances dilute the exposure of their respective vaults.
export function automaticShare(s, total) {
  if (![s.ratio,s.targetDR,s.srValue,s.jrValue,s.srSupply,s.jrSupply,s.spot,total].every(positive))
    throw new Error("Allocation target or reserve valuation unavailable.");
  const sw = s.sr * s.srValue / s.srSupply * s.spot;
  const jw = s.jr * s.jrValue / s.jrSupply;
  const fullSr = sw + s.cash * SCALE, fullJr = jw + s.idle;
  if (!fullSr || !fullJr) throw new Error("Vault balances unavailable.");
  const target = s.targetDR * s.ratio;
  const lhs = (target * s.srValue - WAD * WAD * s.jrValue) * fullSr + total * sw * target;
  const rhs = total * (WAD * WAD * jw * fullSr + sw * target * fullJr);
  // During genesis neither side changes the system ratio. Use the configured
  // strategic split until both reserves can participate in balancing.
  if (!sw || !jw) return target * WAD / (target + WAD * WAD);
  if (lhs <= 0n) return 0n;
  if (lhs * fullJr >= rhs) return WAD;
  return lhs * fullJr * WAD / rhs;
}

// Report the mix of the final order, including idle balances in each vault.
// Only the published fractional display uses Number. Token quantities, floors
// and the order sent for simulation always use the original integer amounts.
export function finalJrShare(s,{srIn,jrIn}) {
  if (!srIn && !jrIn) return null;
  if (!srIn) return WAD;
  if (!jrIn) return 0n;
  const senior=s.sr*s.srValue/s.srSupply;
  const junior=s.jr*s.jrValue/s.jrSupply;
  if (!senior || !junior || !s.spot) return null;
  const idleSr=s.cash*SCALE/s.spot;
  const jr=Number(jrIn)*(1+Number(s.idle)/Number(junior));
  const sr=Number(srIn)*(1+Number(idleSr)/Number(senior));
  const fraction=jr/(jr+sr);
  if (!Number.isFinite(fraction) || fraction<0 || fraction>1) return null;
  return BigInt(Math.round(fraction*1e18));
}

// Bound the cbBTC input covering a USDC shortfall. Spot is a
// starting point only. Require a quote on BOTH sides of the final boundary.
async function sizeSale(goal, limit, spot, quote, seniorAt = null) {
  if (!goal) return 0n;
  if (!limit) small();
  let firstCoveredCorrection = 0n;
  let lo = 0n, hi = limit + 1n, probe = ceil(goal * SCALE, spot);
  if (probe > limit) probe = limit;
  for (let i = 0; i < 24; ++i) {
    const fill = await quote(probe, true);
    if (typeof fill !== "bigint" || fill < 0n || fill > MAX) throw new Error("Invalid DEX quote.");
    if (i === 1 && lo > 0n && fill >= goal) firstCoveredCorrection = probe;
    if (fill < goal) lo = probe;
    else hi = probe;
    if (lo === limit) small();
    if (hi === lo + 1n) {
      // For automatic and manual splits, the first DEX correction can land
      // one sat above the minimum sale. Preserve its senior allocation if
      // tightening that sale crosses an integer boundary. Both amounts
      // must be covered by actual quotes; the router still checks refunds.
      const upper = firstCoveredCorrection;
      if (seniorAt && upper === hi + 1n && upper < limit &&
          seniorAt(upper) > 0n && seniorAt(upper) < seniorAt(hi)) return upper;
      return hi;
    }
    const next = fill ? ceil(probe * goal, fill) : 0n;
    if (next > lo && next < hi) probe = next;
    else if (i < 4 && hi <= limit) probe = hi - 1n;
    else if (hi > limit) probe = limit;
    else probe = (lo + hi) / 2n;
  }
  throw new Error("Could not bound the DEX quote. Refresh to continue.");
}

export async function allocatePair(input, s, dexQuote) {
  const {usd, btc} = input;
  const {price, spot, cash, sr, idle, jr, srSupply, srValue, jrSupply, jrValue, usdTvl, jrTvl} = s;
  if (![price, spot, srSupply, jrSupply, usdTvl, jrTvl].every(positive) ||
      (sr && !positive(srValue)) || (jr && !positive(jrValue)) || (!cash && !sr) || (!idle && !jr)) {
    throw new Error("Vault balances or reserve valuations unavailable.");
  }
  const total = btc + usd * SCALE / spot;
  if (!total) small();
  const auto = input.bps == null;
  if (!auto && (typeof input.bps !== "bigint" || input.bps < 1n || input.bps > 10000n))
    throw new Error("JR allocation must be between 0.01% and 100%.");
  const share = auto ? automaticShare(s,total) : input.bps * WAD / 10000n;
  const only = share === WAD ? "jr" : share === 0n ? "sr" : null;
  const bps = (share * 10000n + WAD / 2n) / WAD;
  const senior = sr * srValue / srSupply;
  const junior = jr * jrValue / jrSupply;
  if ((sr && !senior) || (jr && !junior)) small();
  const sw = senior * spot, cw = cash * SCALE;
  const seniorBudget = total * (WAD - share);
  const keep = ceil(seniorBudget * cash * spot, WAD * (cw + sw));
  // The explicit-budget planner values idle USDC in whole sats before
  // weighting the senior leg. The sale target itself is in USDC units.
  const seniorSats=senior+cw/spot;
  const srLot = auto ? seniorBudget * sw / (WAD * (cw + sw))
    : senior ? seniorBudget * senior / (WAD * seniorSats) : 0n;
  const jrBudget = total * share / WAD;
  if ((only !== "sr" && !jrBudget) || (only !== "jr" && ((sr && !srLot) || (cash && !keep)))) small();
  const usdSwap = usd > keep ? usd - keep : 0n;
  // The first cash budget is a rounded estimate. Preserve a strict upper
  // boundary (one USDC base unit beyond equality) when selling cbBTC.
  // The next pass uses the actual cash consumed by the first simulation.
  const seniorAt = only || idle ? null : sold => (btc - sold) * srLot / (srLot + jrBudget);
  const btcSwap = await sizeSale(usd < keep ? keep - usd + 1n : 0n, btc, spot, dexQuote, seniorAt);
  const bought = usdSwap ? await dexQuote(usdSwap, false) : 0n;
  if (usdSwap && !positive(bought)) small();
  // Independent floors leave residual underlying for the wallet. Never
  // charge the residual as a fee or force it into the other tranche.
  const available = btc - btcSwap + bought;
  const srIn = available * srLot / (srLot + jrBudget);
  const jrFund = available * jrBudget / (srLot + jrBudget);
  const jrIn = ceil(jrFund * junior, idle + junior);
  if (!available || (only !== "jr" && sr && !srIn) ||
      (only !== "sr" && ((jr && !jrIn) || (idle && srIn + jrIn >= available)))) small();
  return {usdSwap, btcSwap, srIn, jrIn, bps, auto, only, share};
}

// A local approximation inferred from residuals, not a contract constant.
// Reuse the first cbBTC refund when resizing the swap, then decide whether
// the extra cbBTC from that swap warrants another change to the JR leg.
// Never reinvest SR/JR change, or rebudget idle JR.
export async function refinePair(input, s, allocation, amounts, dexQuote) {
  const {usdSwap,btcSwap,srIn,jrIn} = allocation;
  const [, ,btcBack,usdBack,srBack,jrBack] = amounts;
  if (s.idle || !s.sr || !srIn || (!jrIn && allocation.only !== "sr") || srBack || jrBack || !usdBack) return allocation;
  const tolerance = 10n + (input.btc + input.usd * SCALE / s.spot) / 100000n;
  const refundSats = btcBack + usdBack * SCALE / s.spot;
  if (refundSats <= tolerance) return allocation;
  const proceeds = btcSwap ? await dexQuote(btcSwap,true) : 0n;
  const held = input.usd - usdSwap + proceeds;
  if (usdBack >= held) throw new Error("Inconsistent vault cash refund.");
  const keep = held - usdBack;
  const sellUsd = input.usd > keep ? input.usd - keep : 0n;
  const sellBtc = keep > input.usd ? await sizeSale(keep-input.usd,input.btc,s.spot,dexQuote) : 0n;
  const bought = sellUsd ? await dexQuote(sellUsd,false) : 0n;
  if (sellUsd && !positive(bought)) small();
  const available = input.btc - sellBtc + bought - srIn;
  if (available <= jrIn) return allocation;
  const second = jrIn + btcBack;
  // Reinvest no more than the original change valued at the quoted spot.
  // Exact-output rounding on the resized swap can free a further satoshi.
  // It belongs to the wallet, even when the venue could spend it on JR.
  const limit = jrIn + refundSats;
  const budget = btcSwap > 0n && btcBack > 0n && available > limit ? limit : available;
  const junior = available >= second && available - second <= tolerance ? second : budget;
  return {...allocation, usdSwap:sellUsd,btcSwap:sellBtc,jrIn:junior,only:junior ? null : allocation.only};
}

// Adjust the existing order by its *actual* change. A new simulation is
// required before allocating any BTC released by a smaller sale. Applying
// both changes in a single pass over-invests the last few sats.
export function nextDeposit(input,s,a,amounts) {
  const [,,btc,usd,sr,jr]=amounts;
  const srValue=sr*s.srValue/s.srSupply;
  const jrValue=jr*s.jrValue/s.jrSupply;
  const cash=usd*SCALE/s.spot;
  const dust=10n+(input.btc+input.usd*SCALE/s.spot)/100000n;
  if (btc+cash+srValue+jrValue<=dust || s.idle || !a.srIn || !a.jrIn || jr) return a;
  if (srValue>=a.srIn) throw new Error("Invalid SR change.");
  let {usdSwap,btcSwap}=a;
  if (btcSwap) {
    if (cash>btcSwap) {
      // A mixed order can consume all sales and still have spare USDC.
      usdSwap=usd>btcSwap*s.spot/SCALE?usd-btcSwap*s.spot/SCALE:0n;
      btcSwap=0n;
    } else btcSwap-=cash;
  } else usdSwap+=usd;
  if (usdSwap>input.usd || a.jrIn+btc>MAX) throw new Error("Invalid quote change.");
  if (usdSwap===a.usdSwap && btcSwap===a.btcSwap && !srValue && !btc) return a;
  return {...a,usdSwap,btcSwap,srIn:a.srIn-srValue,jrIn:a.jrIn+btc};
}

export function depositDR(s,a) {
  const dr = (sr,jr) => jr * WAD / sr * WAD / s.ratio;
  return [dr(s.srValue,s.jrValue),dr(s.srValue+a.srIn,s.jrValue+a.jrIn)];
}

// All reads in a quote must share a block. The caller binds the block tag.
export async function readPairReserve(call, c, automatic = true) {
  const read = async (to,data) => decodePair(await call({to,data}),1)[0];
  const [cash,sr,idle,jr,price,spot,usdTvl,jrTvl,ratio,reserves,targetDR] = await Promise.all([
    read(c.usdVault,"0x048e1399"), read(c.usdVault,"0x77b2ad30"),
    read(c.jrVault,"0x59356c5c"), read(c.jrVault,"0x20991f30"),
    read(c.underlyingOracle,"0x27c17194"), read(c.dexStrategy,encodeCall("0xe64b5b05",
      [encodeAddressWord(c.underlying),encodeAddressWord(c.usd)])),
    read(c.usdVault,"0x97b3fcaa"),read(c.jrVault,"0x97b3fcaa"),
    read(c.controller,"0xd0b976d1"),call({to:c.controller, data:"0xf1238945"}),
    automatic ? read(c.usdVault,"0x97337835") : null
  ]);
  const [srSupply,srValue,,jrSupply,jrValue,vm] = decodePair(reserves,6,true);
  if (!price) throw new Error("BTC price unavailable.");
  if (!ratio || !srValue || !jrValue) throw new Error("Reserve valuation unavailable.");
  return {price,spot,cash,sr,idle,jr,usdTvl,jrTvl,srSupply,srValue,jrSupply,jrValue,vm,ratio,targetDR};
}

export function feeChanges(s,a,target) {
  if (!target || !s.vm) throw new Error("Fee basis unavailable.");
  const preVm = s.vm * WAD / target;
  const postVm = (s.vm*s.jrValue + WAD*a.jrIn)/(s.jrValue+a.jrIn)*WAD/target;
  return [...depositDR(s,a),preVm,postVm];
}

export async function estimateFees(read, c, s, a) {

  const [target,policy] = await Promise.all([read(c.controller,"0x46b16687"),read(c.controller,"0x82589038")]);
  if (!target || !policy || policy >= 1n<<160n) throw new Error("Fee policy unavailable.");
  const to = "0x"+policy.toString(16).padStart(40,"0");
  const changes = feeChanges(s,a,target);
  const rate = side => read(to,encodeCall("0xd3e30326",
    [side,1n,...changes].map(encodeUintWord)),2);
  const [sr,jr] = await Promise.all([rate(1n),rate(0n)]);
  return {sats:weightedMintFee(a.srIn,a.jrIn,sr,jr), raw:a.srIn*sr+a.jrIn*jr};
}

export function pairApprovals(config, input) {
  if (config.transactionMode !== "enabled") throw new Error("Transactions disabled");
  const c = config.contracts;
  for (const address of [c.pairRouter,c.usdVault,c.jrVault,c.dexStrategy,c.underlying,c.usd]) {
    if (/^0x0{40}$/i.test(address)) throw new Error("Missing pair contract");
    encodeAddressWord(address);
  }
  if (typeof input.deposit !== "boolean" || typeof input.usd !== "bigint" || typeof input.btc !== "bigint" ||
      input.usd < 0n || input.btc < 0n || input.usd > MAX || input.btc > MAX ||
      (!input.usd && !input.btc)) throw new Error("Enter a positive amount.");
  if (!input.deposit && input.btcOnly && input.usdOnly) throw new Error("Choose one conversion direction.");
  const entries = input.deposit
    ? [[c.usd, input.usd, "USDC"], [c.underlying, input.btc, "cbBTC"]]
    : [[c.usdVault, input.usd, "SR notes"], [c.jrVault, input.btc, "JR notes"]];
  return {chainId:Number(config.chainId), path:"base-pair", operation:input.deposit ? "deposit" : "redeem",
    approvals:entries.filter(([,v]) => v > 0n).map(([token,v,symbol]) =>
      ({token, spender:c.pairRouter, amount:v.toString(), symbol}))};
}

export function pairTransaction(c, input, allocation, floors, deadline) {
  const dr = [...(allocation?.subDR ?? [0n, MAX]), 0n, MAX, input.deposit || input.btcOnly || input.usdOnly ? 1n : 0n];
  const order = input.deposit
    ? [input.usd, input.btc, allocation.usdSwap, allocation.btcSwap, allocation.srIn, allocation.jrIn,
       floors[0], floors[1], ...dr, ...floors.slice(2), deadline]
    : [input.usd, input.btc, input.btcOnly ? 0n : MAX, allocation?.underlyingToTrade ?? 0n, 0n, ...floors, ...dr, deadline];
  return {to:c.pairRouter, value:"0x0", data:encodeCall(input.deposit ? PAIR.protected : PAIR.redeemProtected,
    [...[c.usdVault,c.jrVault,c.dexStrategy].map(encodeAddressWord), ...order.map(encodeUintWord)])};
}

// Before requesting approval, probe the expired-order error on our router.
// This detects incompatible deployments, not the identity of the router.
// The manifest must still be verified by the deployment operator.
export async function checkRefundSupport(client, config, account, deposit = true) {
  const probe = pairTransaction(config.contracts, {deposit,usd:0n,btc:0n},
    {usdSwap:0n,btcSwap:0n,srIn:0n,jrIn:0n}, deposit ? [1n,1n,0n,0n,0n,0n] : [1n,1n], 0n);
  try {
    await client.readCall({...probe,from:account},"latest");
  } catch (error) {
    const data = error?.data?.data ?? error?.data ?? error?.error?.data;
    if (data === "0x8727a7f9" || /\b0x8727a7f9\b/i.test(error?.message || "")) return;
  }
  throw new Error("Cannot verify amount and expiry protection on this router. No approval requested.");
}

// Redeem the proportional tranche inventory before calculating the
// post-withdrawal ratio. Conversions happen after this operation.
export async function exitBounds(read,c,s,input) {
  const [ratio,sr,jr,su,ju]=await Promise.all([
    read(c.controller,"0xd0b976d1"),read(c.usdVault,"0x77b2ad30"),
    read(c.jrVault,"0x20991f30"),read(c.usdVault,"0x18160ddd"),read(c.jrVault,"0x18160ddd")
  ]);
  const remaining=(notes,held,total,supply,value)=>{
    if(!notes || !held) return value;
    if(!supply || total<notes) throw new Error("Vault balance unavailable.");
    const shares=held*notes/total;
    if(shares>supply) throw new Error("Unexpected reserve balance.");
    return value-shares*value/supply;
  };
  const a=remaining(input.usd,sr,su,s.srSupply,s.srValue);
  const b=remaining(input.btc,jr,ju,s.jrSupply,s.jrValue);
  if(!ratio || !a || !b) throw new Error("Reserve ratio unavailable. Preview separate withdrawals.");
  const post=b*WAD/a*WAD/ratio;
  return [post*995n/1000n,post*1005n/1000n];
}

export async function quotePair(client, config, account, input) {
  const plan = pairApprovals(config, input);
  const c = config.contracts;
  const block = await client.latestBlock();
  if (!block?.number || !block.timestamp) throw new Error("Quote block unavailable.");
  const call = tx => client.readCall({...tx, from:account}, block.number);
  const read = async (to, data, size=1) => decodePair(await call({to,data}),size)[0];
  const deadline = BigInt(block.timestamp) + 300n;
  let allocation = null;
  let reserve = null, dexQuote, feeEstimate = null, feeRaw = null;
  if (!input.deposit) {
    // A price used only to display a fee must never block an otherwise
    // executable withdrawal. The router still checks both output floors.
    try {
      const [srSupply,srValue,,jrSupply,jrValue] = decodePair(await call({to:c.controller,data:"0xf1238945"}),6,true);
      reserve = {srSupply,srValue,jrSupply,jrValue};
    } catch { /* A quote-only client can still inspect the raw output amounts. */ }
    if(reserve) allocation={subDR:await exitBounds(read,c,reserve,input)};
    else if(client.blockAt || block.hash) throw new Error("Cannot verify the reserve ratio. Preview separate withdrawals.");
  }
  if (input.deposit) {
    reserve = await readPairReserve(call, c, input.bps == null);
    const quotes = new Map();
    dexQuote = (amount,sellBtc) => {
      const key = String(sellBtc)+"/"+amount;
      if (!quotes.has(key)) quotes.set(key,client.tradeAt?client.tradeAt(block,amount,sellBtc):read(c.dexStrategy, encodeCall("0xb6466384",
        [encodeAddressWord(sellBtc ? c.underlying : c.usd),encodeAddressWord(sellBtc ? c.usd : c.underlying),encodeUintWord(amount)])));
      return quotes.get(key);
    };
    allocation = await allocatePair(input,reserve,dexQuote);
  }
  const trialFloors = () => [allocation.only === "jr" ? 0n : 1n,allocation.only === "sr" ? 0n : 1n,0n,0n,0n,0n];
  const initial = input.deposit ? trialFloors() : [0n,0n];
  const build = floors => pairTransaction(c, input, allocation, floors, deadline);
  // Legacy read-only preview has no floor. Only the final bounded, expiring
  // order can leave this function or be presented to the wallet for signing.
  const preview = async () => {
    const tx = build(initial);
    if (!input.deposit) tx.data = PAIR.redeem + tx.data.slice(10,-64);
    return decodePair(await call(tx),initial.length);
  };
  let amounts = await preview();
  if (!input.deposit && input.usdOnly && amounts[1]) {
    // Sell the cbBTC returned by the two vaults, with no wallet top-up.
    // A partial fill must be displayed and protected on both assets.
    const [cash,btc] = amounts;
    allocation = {...allocation,underlyingToTrade:btc};
    amounts = await preview();
    if (amounts[0] <= cash || amounts[1] >= btc) throw new Error("No executable USDC conversion.");
  }
  let revision=null, costs=null, notes=null, feeDetail=null;
  if (input.deposit) {
    const previous = amounts;
    // Both mixed routes consume the previous simulation's actual change.
    // An initially all-SR order can still create a JR leg from its refund.
    const initialSeniorOnly=allocation.auto && allocation.only==="sr";
    for (let pass=1;pass<(initialSeniorOnly?3:7);pass++) {
      const refined=initialSeniorOnly ? await refinePair(input,reserve,allocation,amounts,dexQuote)
        : nextDeposit(input,reserve,allocation,amounts);
      if(refined===allocation) break;
      allocation=refined;
      amounts=decodePair(await call(build(trialFloors())),6);
    }
    // Intermediate iterations are solver estimates. The final order is the
    // first user quote. Never replace an already reviewed order at signing.
    if(previous!==amounts && (amounts[0]<previous[0]*9950n/10000n ||
        amounts[1]<previous[1] || amounts[2]*reserve.spot+amounts[3]*SCALE >
        previous[2]*reserve.spot+previous[3]*SCALE)) {
      revision={first:[...previous],final:[...amounts]};
    }
    const [,post] = depositDR(reserve,allocation);
    allocation.subDR = [post*995n/1000n, post*1005n/1000n];
    if(client.mintDetail) {
      feeDetail=await client.mintDetail(block,allocation);
      feeRaw=allocation.srIn*feeDetail.srRate+allocation.jrIn*feeDetail.jrRate;
      if(feeRaw!==feeDetail.raw) throw new Error("Inconsistent fee quote.");
      feeEstimate=feeRaw/WAD;
    } else if (client.feeAt) {
      feeRaw=await client.feeAt(block,allocation);
      feeEstimate=feeRaw/WAD;
    } else {
      try { ({sats:feeEstimate,raw:feeRaw} = await estimateFees(read,c,reserve,allocation)); }
      catch { /* Standalone historical fixtures may omit the policy. */ }
    }
  }
  const floors = pairMinimums(amounts,input.deposit,allocation);
  if(input.deposit && feeDetail) {
    notes=await Promise.all([read(c.usdVault,"0x18160ddd"),read(c.jrVault,"0x18160ddd")]);
    costs=depositLimits(reserve,input,allocation,amounts,notes,feeDetail);
    for(let i=0;i<2;i++) floors[i]=costFloor(amounts[i],costs);
  }
  if(revision && !costs) throw new Error("Final cost unavailable for revised order.");
  const transaction = build(floors);
  // Simulate the exact protected transaction to be signed. A failed quote
  // must never silently retry on the two-floor legacy entry.
  const checked = decodePair(await call(transaction),initial.length);
  if (checked.some((x,i) => x !== amounts[i])) throw new Error("Inconsistent quote. Refresh to continue.");
  let impact = null;
  if (input.deposit) {
    const {price,usdTvl,jrTvl,srSupply,srValue,jrSupply,jrValue} = reserve;
    const [usdNotes,jrNotes] = notes ?? await Promise.all([
      read(c.usdVault,"0x18160ddd"),read(c.jrVault,"0x18160ddd")
    ]);
    const [us,js,btcBack,usdBack,srBack,jrBack] = amounts;
    if ((us && (!usdTvl || !usdNotes)) || (js && (!jrTvl || !jrNotes))) throw new Error("Vault price unavailable");
    const inputUsd = input.usd + input.btc * price / SCALE;
    const srUsd = us ? us * usdTvl / usdNotes / (10n ** 12n) : 0n;
    const jrUsd = js ? js * jrTvl * price / jrNotes / SCALE : 0n;
    allocation.finalShare = finalJrShare(reserve,allocation);
    allocation.finalBps = allocation.finalShare===null ? null : (allocation.finalShare*10000n+WAD/2n)/WAD;
    allocation.noteBps = srUsd + jrUsd ? jrUsd * 10000n / (srUsd + jrUsd) : null;
    const outputUsd = srUsd + jrUsd +
      btcBack * price / SCALE + usdBack + srBack * srValue * price / srSupply / SCALE +
      jrBack * jrValue * price / jrSupply / SCALE;
    const loss = inputUsd - outputUsd;
    impact = {sign:loss > 0n ? "−" : "+", amount:loss < 0n ? -loss : loss};
  }
  if (!input.deposit) {
    // Compare the value of the notes burned against the simulated payouts.
    // This includes price impact, fees and rounding. It is not a fee rate.
    try {
      const [price,usdTvl,jrTvl,us,js] = await Promise.all([
        read(c.underlyingOracle,"0x27c17194"),read(c.usdVault,"0x97b3fcaa"),
        read(c.jrVault,"0x97b3fcaa"),read(c.usdVault,"0x18160ddd"),read(c.jrVault,"0x18160ddd")
      ]);
      if (price && (!input.usd || (usdTvl && us)) && (!input.btc || (jrTvl && js))) {
        const before = (input.usd ? input.usd * usdTvl / us / 10n**12n : 0n) +
          (input.btc ? input.btc * jrTvl * price / js / SCALE : 0n);
        const after = amounts[0] + amounts[1] * price / SCALE;
        if (before) impact = {sign:before > after ? "−" : "+", amount:before > after ? before-after : after-before,
          before, after, lossBps:before > after ? ceil((before-after)*10000n,before) : 0n};
      }
    } catch { /* Price display is optional. On-chain floors remain mandatory. */ }
  }
  return {...plan, account, transaction, revision, costs, quoted:true, amounts, floors, allocation, impact, reserve, feeEstimate, feeRaw, input:{...input}, deadline, block:block.number, blockHash:block.hash};
}
