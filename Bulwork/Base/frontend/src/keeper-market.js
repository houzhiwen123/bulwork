// Public, indicative valuation. Integer units: sats, USDC microdollars, 18-decimal rates.
// No wallet, approvals, arbitrary RPC input or order encoding in this module.
import {automaticShare,readPairReserve,decodePair,feeChanges,estimateFees} from "./base-pair.js";
import {weightedMintFee} from "./base-settlement.js";

const W = 10n**18n, SCALE = 10n**20n, MAX = (1n<<256n)-1n;
const min = (a,b) => a<b?a:b;
const max = (a,b) => a>b?a:b;
const fail = (reason="Market data unavailable.") => { throw new Error(reason); };

export async function readMarket(call,c) {
  const read = async (to,data,n=1) => decodePair(await call({to,data}),n);
  const one = async (to,data) => (await read(to,data))[0];
  const [r,target,policy,cap,paused,pausedJr,pausedSr,srIdle,jrNotes,srNotes] = await Promise.all([
    readPairReserve(call,c),one(c.controller,"0x46b16687"),one(c.controller,"0x82589038"),
    one(c.controller,"0xce33458d"),one(c.controller,"0x917b7b42"),one(c.jrVault,"0x5c975abb"),
    one(c.usdVault,"0x5c975abb"),one(c.usdVault,"0x59356c5c"),one(c.jrVault,"0x18160ddd"),
    one(c.usdVault,"0x18160ddd")
  ]);
  if (!policy || policy >= 1n<<160n) fail();
  const address = "0x"+policy.toString(16).padStart(40,"0");
  const [srFees,jrFees] = await Promise.all([read(address,"0x00a74604",34),read(address,"0xc402283b",34)]);
  return validateMarket({...r,target,cap,paused,pausedJr,pausedSr,srIdle,jrNotes,srNotes,srFees,jrFees});
}

export function validateMarket(s) {
  for (const k of ["target","targetDR","vm","ratio","spot","price","srSupply","jrSupply","srValue","jrValue",
    "usdTvl","jrTvl","srNotes","jrNotes","cap","cash","idle","srIdle","sr","jr","paused","pausedJr","pausedSr"]) {
    if (typeof s[k]!=="bigint" || s[k]<0n || s[k]>MAX) fail();
  }
  if (!s.price || !s.spot || !s.ratio || !s.vm || !s.target || !s.targetDR ||
      !s.srSupply || !s.jrSupply || !s.srValue || !s.jrValue) fail();
  for (const f of [s.srFees,s.jrFees]) {
    if (!Array.isArray(f) || f.length!==34 || f.some(v=>typeof v!=="bigint" || v<0n || v>MAX)) fail();
    for (let i=0;i<32;i+=8) {
      if (f[i]>f[i+2] || f[i+2]>f[i+4] || f[i+4]>f[i+6]) fail();
      for(let j=1;j<8;j+=2) if (f[i+j]>W) fail();
    }
    if (f[33]>W) fail();
  }
  return s;
}

export function vaultStats(s,side) {
  const junior = side==="junior";
  const total = junior ? s.jrTvl : s.usdTvl;
  const deployed = junior ? s.jr*s.jrValue/s.jrSupply : s.sr*s.srValue/s.srSupply*s.price/100000000n;
  const idle = junior ? s.idle : s.cash*10n**12n+s.srIdle*s.price/100000000n;
  if (total!==deployed+idle) fail("Inconsistent vault balances.");
  const usd = x => junior ? x*s.price/SCALE : x/10n**12n;
  return {deployed:usd(deployed),idle:usd(idle),total:usd(total),
    bps:total ? (deployed*10000n+total/2n)/total : null};
}

// Same segment boundaries, extrapolation and integer midpoint as FeePolicy._average.
function average(f,index,from,to) {
  if (from===to) return 0n;
  const lo=min(from,to), hi=max(from,to);
  let area=0n;
  for(let j=0;j<3;j++) {
    const i=index+j*2, x=f[i], y=f[i+1], u=f[i+2], v=f[i+3];
    const left=j===0?lo:max(lo,x), right=j===2?hi:min(hi,u);
    if (right<=left) continue;
    const dx=u-x, dy=v-y;
    const mid=dx===0n?v:y+(left+right)*dy/(2n*dx)-x*dy/dx;
    if (mid<0n) fail();
    area+=(right-left)*mid;
  }
  return min(W,area/(hi-lo));
}
export function rate(f,[a,b,c,d]) {
  return f[33]+average(f,b>=a?0:8,a,b)+average(f,d>=c?16:24,c,d);
}
export function feeView(input,price,raw) {
  const gross=input.btc*price+input.usd*SCALE;
  if (!price || gross<SCALE || typeof raw!=="bigint" || raw<0n) fail("Mint fee unavailable.");
  const numerator=raw*price, denominator=gross*W;
  return {gross:gross/SCALE,usd:(numerator+SCALE*W/2n)/(SCALE*W),
    bps:(numerator*10000n+denominator/2n)/denominator,high:numerator*50n>denominator,
    numerator,denominator};
}
export function checkFee(review,accepted,live=review) {
  if (!review || !live) fail("Mint fee unavailable. Refresh the quote.");
  if (review.high && !accepted) fail("Accept the fee above 2% before depositing.");
  if (live.high && (!review.high || live.numerator>review.numerator ||
      live.numerator*review.denominator>review.numerator*live.denominator)) fail("Mint fee changed. Review a new quote.");
}
export function manualBudget(bps) {
  if (bps!=null && (typeof bps!=="bigint" || bps<5000n || bps>10000n)) fail("Choose 50% to 100% JR or Auto.");
  return bps;
}
// Re-price the original order, without substituting a newly optimized allocation.
export async function recheckPair(api,c,plan,accepted) {
  const block=await api.latestBlock();
  if (BigInt(block.timestamp)>plan.deadline) fail("Quote expired.");
  const call=tx=>api.readCall({...tx,from:plan.account},block.number);
  const read=async(to,data,n=1)=>decodePair(await call({to,data}),n)[0];
  const s=await readPairReserve(call,c,false);
  const raw=api.feeAt?await api.feeAt(block,plan.allocation):(await estimateFees(read,c,s,plan.allocation)).raw;
  checkFee(feeView(plan.input,plan.reserve.price,plan.feeRaw),accepted,feeView(plan.input,s.price,raw));
}

// Apply PerpMath.checkValueCap including the corrective single-sided exception.
export function fitsCap(s,{srIn,jrIn}) {
  if (s.srValue+s.jrValue+srIn+jrIn<=s.cap || (!jrIn && !srIn)) return true;
  if (srIn && jrIn) return false;
  const dr=(sr,jr)=>jr*W*W/(sr*s.ratio);
  const a=dr(s.srValue,s.jrValue), b=dr(s.srValue+srIn,s.jrValue+jrIn);
  return a>W ? srIn>0n && b<=a && b>=W : a<W && jrIn>0n && b>=a && b<=W;
}
// Archived offline estimates for regression fixtures only. Live views use keeper-live.js.
function model(s,input,mode,scan) {
  if (!s) fail("Waiting for a fresh vault snapshot.");
  const {btc,usd}=input;
  if ([btc,usd].some(x=>typeof x!=="bigint" || x<0n || x>MAX) || (!btc && !usd)) fail("Enter an amount.");
  const total=btc+usd*SCALE/s.spot;
  if (!total || total>MAX) fail("Amount outside the quote range.");
  const bps=manualBudget(input.bps);
  const share=mode==="junior"?W:mode==="senior"?0n:bps==null?automaticShare(s,total):bps*W/10000n;
  if (s.paused || (share && s.pausedJr) || (share<W && s.pausedSr)) fail("Deposits paused.");
  if ((share && (!s.jrNotes || !s.jrTvl)) || (share<W && (!s.srNotes || !s.usdTvl))) fail("Vault price unavailable.");
  const j=total*share/W, r=total*(W-share)/W;
  const jr=s.jr*s.jrValue/s.jrSupply, sr=s.sr*s.srValue/s.srSupply;
  if ((share && (!j || !(jr+s.idle))) || (share<W && (!r || !(sr+s.cash)))) fail("Amount or vault balance too small.");
  const jrIn=j ? (j*jr+(mode==="both"?jr+s.idle-1n:0n))/(jr+s.idle):0n;
  const srIn=r ? r*sr*s.spot/(sr*s.spot+s.cash*SCALE):0n;
  if (!scan && ((share && s.jr && !jrIn) || (share<W && s.sr && !srIn))) fail("Amount too small for the selected split.");
  const allocation={jrIn,srIn};
  const changes=feeChanges(s,allocation,s.target);
  const rs=rate(s.srFees,changes), rj=rate(s.jrFees,changes);
  if (scan && ((srIn && rs>=W) || (jrIn && rj>=W))) return {fits:false};
  weightedMintFee(srIn,jrIn,rs,rj);
  const fee=feeView(input,s.price,srIn*rs+jrIn*rj);
  const jrUsd=fee.gross*share/W;
  return {fee,allocation,share,bps:(share*10000n+W/2n)/W,jrUsd,srUsd:fee.gross-jrUsd,
    fits:fitsCap(s,allocation)};
}

export const indicative=(s,input,mode="both")=>model(s,input,mode,false);

// Indicative whole-dollar first threshold. Fees can be non-monotonic, so scan
// in increasing order then refine only the first bracket. No hard order limit.
export function capacity(s,mode="both",bps=null) {
  if (!s) return null;
  if (s.paused || (mode==="junior" && s.pausedJr) || (mode==="senior" && s.pausedSr)) return 0n;
  if (mode==="both" && (s.pausedJr || (s.pausedSr && bps!==10000n))) return null;
  const passes=dollars=>{
    // Treat the entire budget as new reserves for the displayed ceiling.
    // This deliberately understates headroom when cash stays idle. Never
    // enforce this conservative estimate against an executable order.
    if (dollars*1000000n*SCALE > (s.cap-s.srValue-s.jrValue)*s.spot) return false;
    const x=model(s,{btc:0n,usd:dollars*1000000n,bps},mode,true);
    return x.fits && !x.fee.high;
  };
  let lo=0n, hi=1n;
  try {
    for(let i=0;i<320;i++) {
      if (!passes(hi)) {
        while(hi-lo>1n) {
          const mid=(lo+hi)/2n;
          if(passes(mid)) lo=mid; else hi=mid;
        }
        return lo*1000000n;
      }
      lo=hi;
      hi+=max(1n,hi/8n);
    }
  } catch { return null; }
  return null;
}
