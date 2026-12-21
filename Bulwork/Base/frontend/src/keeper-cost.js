// Base Keeper UI default cost control. Keep token arithmetic in native units.
// Convert to fractions only for the reference UI's rounded cost tolerance.
const W = 10n ** 18n;
const units = (v,n) => Number(v) / 10**n;
const ppm = v => BigInt(Math.round(Math.min(1,Math.max(0,v))*1e6));

export function costLimits(cost,usual,chosen) {
  if (![cost,usual].every(x=>Number.isFinite(x) && x>=0 && x<1))
    throw new Error("Invalid simulated cost.");
  const high = cost > usual;
  const max = high ? null : (chosen ?? Math.min(usual,Math.ceil((cost+.005)*1000-1e-9)/1000));
  if(!high && (!Number.isFinite(max) || max<cost || max>=1 || ppm(max)>=1000000n))
    throw new Error("Maximum cost is below the estimate or out of range.");
  const num=high ? 995n : 1000000n-ppm(max);
  const den=high ? 1000n : 1000000n-ppm(cost);
  if(den<=0n) throw new Error("No executable cost range.");
  return {cost,usual,max,high,num,den};
}
export const costFloor = (n,limits) => n ? (n*limits.num/limits.den || 1n) : 0n;

export function depositLimits(s,input,a,out,notes,fees) {
  const {srRate,jrRate,srBase,jrBase} = fees;
  const [us,js,btcRefund,usdRefund] = out;
  const [su,ju] = notes;
  if(!s.price || (us && !su) || (js && !ju) || !s.srValue || !s.jrValue ||
      [srRate,jrRate,srBase,jrBase].some(x=>typeof x!=="bigint" || x<0n || x>=W))
    throw new Error("Fee or vault price unavailable.");
  const leg=(amount,supply,value,rate,base)=>{
    const shares=amount*supply/value;
    if (!supply && amount) throw new Error("Invalid reserve supply.");
    return supply ? {charged:(shares*rate/W)*value/supply,
      base:Number(shares*value/supply)*units(base,18)} : {charged:0n,base:0};
  };
  const sr=leg(a.srIn,s.srSupply,s.srValue,srRate,srBase);
  const jr=leg(a.jrIn,s.jrSupply,s.jrValue,jrRate,jrBase);
  const price=units(s.price,18);
  const net=units(input.btc-btcRefund,8)+units(input.usd-usdRefund,6)/price;
  if (!(net>0)) throw new Error("No net deposit.");
  const minted=(us ? units(us*s.usdTvl/su,18)/price : 0)+(js ? units(js*s.jrTvl/ju,8) : 0);
  const fee=units(sr.charged+jr.charged,8);
  const swap=a.usdSwap || a.btcSwap ? Math.max(0,net-fee-minted) : 0;
  const usual=.02+(sr.base+jr.base)/1e8/net;
  return costLimits(fee/net+swap/net,usual,input.maxCost);
}
