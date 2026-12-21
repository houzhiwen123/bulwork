// Historical Base market inputs. No expected order or output is used by the solver.
export const WAD = 10n**18n;
export function market(row) {
  const v = row.readings;
  const [srSupply,srValue,,jrSupply,jrValue,vm] = v.state.map(BigInt);
  const params = {
    ratio:BigInt(v.d0b976d1),targetDR:BigInt(row.pool.target),
    cash:BigInt(v["048e1399"]),sr:BigInt(v["77b2ad30"]),idle:BigInt(v["59356c5c"]),jr:BigInt(v["20991f30"]),
    spot:BigInt(v.spot),price:BigInt(v.spot),srSupply,srValue,jrSupply,jrValue,vm,
    usdTvl:1n,jrTvl:1n
  };
  const input = {deposit:true,usd:BigInt(row.request.usdAmtIn),btc:BigInt(row.request.underlyingAmtIn)};
  const Q = 2n**96n, p = BigInt(row.pool.sqrt), L = BigInt(row.pool.liquidity), fee = BigInt(row.pool.poolFee);
  const dex = async (amount,sellBtc) => {
    const x = amount * (1000000n - fee) / 1000000n;
    if (sellBtc) return L*Q*(x*Q/L)/(p+x*Q/L)/p;
    const denominator = L*Q+x*p;
    return L*(p-(L*Q*p+denominator-1n)/denominator)/Q;
  };
  return {params,input,dex};
}
