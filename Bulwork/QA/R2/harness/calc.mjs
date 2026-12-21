import fs from 'node:fs';
import {readMarket} from '../project/frontend/src/keeper-market.js';
import {findLimits,sharesForCards,quoteBasis} from '../project/frontend/src/keeper-live.js';
import {quotePair,decodePair,PAIR,automaticShare} from '../project/frontend/src/base-pair.js';
import {encodeUintWord as u,encodeAddressWord as a} from '../project/frontend/src/wallet.js';
const read=p=>JSON.parse(fs.readFileSync(p));
const c=read(new URL('../project/evidence/base-pair-execution-vectors.json',import.meta.url)).contracts;
c.underlyingOracle='0x636af09c85a5b6c939a2bda70f7f2f5ac3d1682a';
c.dexStrategy=c.strategy;
const account='0x000000000000000000000000000000000000beef';
const cfg={chainId:8453,transactionMode:"enabled",contracts:c};
const cache=read('simulation.json');
let missing={},result=[];
const string=x=>JSON.stringify(x,(_,v)=>typeof v==='bigint'?v.toString():v);
const modes=process.argv.slice(2);
const names=fs.readdirSync('vectors').filter(x=>x.endsWith('.json'));
for (const file of names){
 const v=read('vectors/'+file),p=v.planner,tag='0x'+BigInt(p.block).toString(16);
 const head={number:tag,timestamp:v.timestamp,hash:v.hash};
 const row={block:p.block,request:v.request};
 const get=(to,data)=>{
   const key=tag+'/'+to+'/'+data;
   const value=v.calls[to+'/'+data]??cache[key];
   if(value===undefined){missing[key]=true;throw Error('pending')}
   return value;
 };
 const detail=(sr,jr)=>{
    const body=get(c.controller,'0x00a9fae0'+[sr,jr,0n,0n].map(u).join(''));
    if(body.error){
      if(!String(body.error.message).includes('revert'))throw Error(body.error.message);
      return {reason:body.error.data?.slice?.(0,10)||'revert'};
    }
    const [,,srRate,,jrRate]=decodePair(body,6);
    return {srRate,jrRate};
 };
 try {
   const readCall=async({to,data})=>{
     if(to===c.pairRouter) {
       if(!data.startsWith(PAIR.protected))throw Error('not protected');
       data=PAIR.deposit+data.slice(10,10+16*64);
     }
     const value=get(to,data);
     if(value.error)throw Error('reverted '+JSON.stringify(value).slice(0,170));
     return value;
   };
   const s=await readMarket(readCall,c);
   const input={deposit:true,btc:BigInt(v.request.underlyingAmtIn),usd:BigInt(v.request.usdAmtIn),
     bps:v.bps==null?null:BigInt(v.bps)};
   const screen=quoteBasis(s,input);
   row.ui=screen.bps;
   row.first=automaticShare(s,input.btc+input.usd*10n**20n/s.spot);
   row.expected=p.expected.jrShare;
   row.published=Object.values(p.order);
   if(modes.includes("orders")){
    const api={latestBlock:async()=>head,readCall,tradeAt:async(h,n,sell)=>{
      const [ta,tb]=sell?[c.underlying,c.usd]:[c.usd,c.underlying];
      return decodePair(await readCall({to:c.strategy,data:'0x5253baae'+a(ta)+a(tb)+u(n)}),1)[0];
    },mintDetail:async(h,x)=>{
      const {srRate,jrRate,reason}=detail(x.srIn,x.jrIn);
      if(reason)throw Error('mint '+reason);
      return {srRate,jrRate,srBase:s.srFees[33],jrBase:s.jrFees[33],raw:x.srIn*srRate+x.jrIn*jrRate};
    }};
    const plan=await quotePair(api,cfg,account,input);
    const x=plan.allocation;
    row.order=[input.usd,input.btc,x.usdSwap,x.btcSwap,x.srIn,x.jrIn].map(String);
    row.match=string(row.order)===string(row.published);
    row.returned=plan.amounts.map(String);
    row.reference=decodePair(v.router,6).map(String);
    row.notes=string(row.reference)===string(row.returned);
    row.publishedOutput=[p.expected.usdVaultNotes,p.expected.jrVaultNotes,...Object.values(p.expected.refund)];
    row.stale=string(row.reference)!==string(row.publishedOutput);
    row.bounds=string(x.subDR.map(String))===string(Object.values(p.limits.drSlippage.subDR));
    row.fees=plan.feeRaw;row.finalJrShare=plan.allocation.finalShare;row.shareMatch=plan.allocation.finalShare===BigInt(p.expected.jrShare);
    const [,,srRate,,jrRate]=decodePair(v.mint,6);
    row.feeMatch=plan.feeRaw===srRate*BigInt(row.published[4])+jrRate*BigInt(row.published[5]);
   }
   if(modes.includes('capacity') && file==='71897235.json'){
      row.limits=await findLimits(s,sharesForCards(s),async(sr,jr)=>detail(sr,jr));
   }
 }catch(e){row.error=e.message.slice(0,185)}
 result.push(row);
}
console.log(string({missing:Object.keys(missing),result}));
