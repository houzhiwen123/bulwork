import {encodeUintWord,encodeAddressWord,TX_SELECTORS} from "./wallet.js";
import {decodePair} from "./base-pair.js";

// Never reuse a price from another block, even when an RPC call fails.
// A missing price blocks a conversion but is independent of in-kind vault redemption.
export async function btcPriceAt(api,c,account,tag) {
  if(!c.underlyingOracle || !tag) return null;
  try {
    const data=await api.readCall({from:account,to:c.underlyingOracle,data:"0x27c17194"},tag);
    const [price]=decodePair(data,1);
    return price>0n ? price : null;
  } catch {
    return null;
  }
}

export async function requireBtcPrice(api,c,account,block) {
  const price=await btcPriceAt(api,c,account,block.number);
  if(!price) throw new Error("BTC price unavailable. Wait for a fresh quote before converting JR or SR.");
  return price;
}

// A direct redemption returns a basket, not cash. No wallet methods, approvals,
// price conversions or automatic substitutions in this preview.
export async function directChoices(api,c,account,input) {
  if(input.deposit) throw new Error("Withdrawal required.");
  const block=await api.latestBlock();
  if(!block?.hash || !block.number) throw new Error("Exit snapshot unavailable.");
  const read=(to,data)=>api.readCall({to,from:account,data},block.number);
  const legs=[["usd",c.usdVault,input.usd],["junior",c.jrVault,input.btc]];
  const choices=await Promise.all(legs.filter(([, ,n])=>n>0n).map(async ([product,vault,amount])=>{
    try {
      const [balance]=decodePair(await read(vault,"0x70a08231"+encodeAddressWord(account)),1);
      if(amount>balance) throw new Error("Balance changed.");
      const [base,perp]=decodePair(await read(vault,TX_SELECTORS.vaultRedeem+encodeUintWord(amount)),2);
      if(!base && !perp) throw new Error("No assets.");
      return {product,amount,base,perp,remaining:balance-amount,available:true};
    } catch {
      return {product,amount,available:false};
    }
  }));
  const price=await btcPriceAt(api,c,account,block.number);
  if((await api.latestBlock())?.hash!==block.hash) throw new Error("Requote after block change.");
  return {block:block.number,account,choices,price};
}

// The two-output USD vault has no per-asset minimum in its ABI. Recheck
// immediately before prompting; a subsequent change can still affect execution.
export async function verifyDirectExit(api,action) {
  const tx=action.plan.transaction;
  if(tx.data.slice(0,10)!==TX_SELECTORS.vaultRedeem) return;
  const [base,perp]=decodePair(await api.readCall({...tx,from:action.owner},"latest"),2);
  if(!(base || perp) || base<BigInt(action.quote.fields.underlyingOut) ||
      perp<BigInt(action.quote.fields.perpOut)) throw new Error("Vault outputs changed. Preview again.");
}
