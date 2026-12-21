// Disposable local Anvil 31337 only. Exercise the real page with and without a
// test provider. Test fee settings are reverted before the original lifecycle.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {encodeUintWord} from "../src/wallet.js";
import {fileURLToPath} from "node:url";
import {readFileSync} from "node:fs";

export async function checkBrowser({rpc,user,c,s}) {
  const manifest=JSON.parse(readFileSync(process.env.FRONTEND_DEPLOYMENT_MANIFEST,"utf8"));
  assert.match(manifest.rpcUrl,/^http:\/\/127\.0\.0\.1:\d+\/?$/);
  assert.equal(await rpc("eth_chainId"),"0x7a69");
  assert.match(await rpc("web3_clientVersion"),/anvil/i);
  const {chromium}=createRequire(import.meta.url)("playwright");
  const point=await rpc("evm_snapshot");
  const url="http://127.0.0.1:22779";
  const server=spawn(process.execPath,[fileURLToPath(new URL("../server.mjs",import.meta.url))],{
    env:{...process.env,PORT:"22779",FRONTEND_TRANSACTION_MODE:"enabled",
      FRONTEND_FIXED_TERM_CHECKPOINT:process.env.FRONTEND_EVIDENCE_DIR+"/test-checkpoint.json"},
    stdio:["ignore","pipe","inherit"]});
  let browser,page;
  try {
    await once(server.stdout,"data");
    const post=await fetch(url+"/api/keeper-market",{method:"POST"});
    assert.equal(post.status,405);
    const res=await fetch(url+"/api/keeper-market");
    assert.equal(res.status,200);
    assert.equal(res.headers.get("cache-control"),"no-store");
    const snap=await res.json();
    assert.equal(snap.limits.length,3);
    const req={mode:"both",blockHash:snap.blockHash,btc:"10000000",usd:"0",bps:null};
    const submit=body=>fetch(url+"/api/keeper-quote",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
    assert.equal((await fetch(url+"/api/keeper-quote")).status,405);
    assert.equal((await submit({...req,blockHash:"0x"+"f".repeat(64)})).status,409);
    assert.equal((await submit({...req,to:user})).status,400);
    const exec=body=>fetch(url+"/api/keeper-execution",{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({blockHash:snap.blockHash,...body})});
    assert.equal((await exec({kind:"trade",amount:"10000",sellBtc:true,from:user})).status,400);
    assert.equal((await exec({kind:"trade",amount:"10000",sellBtc:true})).status,200);
    assert.equal((await exec({kind:"trade",amount:"10000000",sellBtc:false})).status,200);
    assert.equal((await exec({kind:"mint",sr:"0",jr:"10000"})).status,200);
    assert.equal((await submit({...req,bps:"4999"})).status,400);
    const live=await submit(req);
    assert.equal(live.status,200);
    const answer=await live.json();
    assert.equal(answer.blockHash,snap.blockHash);
    assert.ok(Number(answer.bps)>=7200 && Number(answer.bps)<=7800);
    console.log("PASS pinned quote, method, stale block, forbidden target and invalid split");
    const errors=[],sent=[];
    browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN || undefined});
    const open=async(width=1200)=>{
      const el=await browser.newPage({viewport:{width,height:900}});
      el.setDefaultTimeout(12000);
      el.on("pageerror",e=>errors.push(e.message));
      await el.route("**/*",r=>r.request().url().startsWith(url+"/")?r.continue():r.abort());
      return el;
    };
    page=await open(390);
    const before=await rpc("eth_blockNumber");
    await page.goto(url+"/keepers",{waitUntil:"networkidle"});
    const caps=await page.locator("[data-capacity]").allTextContents();
    assert.equal(caps.length,3);
    for(const [i,row] of snap.limits.entries()) {
      if(row.limit===null) assert.equal(caps[i],"No ceiling found");
      else {
        const amount=BigInt(row.limit)*BigInt(snap.market.price)/10n**20n;
        assert.equal(caps[i],"≈ $"+(Number(amount)/1e6).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2}));
      }
    }
    await page.goto(url+"/keepers/advanced",{waitUntil:"networkidle"});
    assert.equal(await page.locator("[data-vault-stats] .keeper-use").count(),2);
    const fill=async(key,value)=>page.locator('[data-pair="'+key+'"]').fill(value);
    const preview=()=>page.locator("[data-pair-preview]").innerText();
    await fill("btc","0.1");
    assert.match(await preview(),/Auto budget/);
    await fill("usd","20");
    assert.match(await preview(),/8,020.00/);
    await fill("bps","49.99");
    assert.match(await preview(),/50% to 100%/);
    await fill("bps","50");
    assert.match(await preview(),/JR 50.00%/);
    await page.locator('[data-pair="slider"]').press("End");
    assert.match(await preview(),/JR 100.00%.*SR 0.00%/);
    await page.locator('[data-action="pair-auto"]').click();
    assert.match(await preview(),/Auto budget/);
    assert.equal(await page.locator('[data-action="pair-quote"]').count(),0);
    const act=action=>page.locator('[data-action="'+action+'"]');
    for(const product of ["junior","usd"]) {
      await page.locator('[data-action="keeper-deposit"][data-value="'+product+'"]').click();
      await page.locator("[data-keeper-amount]").fill(product==="junior"?"0.1":"1000");
      await page.locator("[data-single-preview]").getByText(/Estimated mint fee/).waitFor();
      assert.match(await page.locator("[data-single-preview]").innerText(),/Estimated mint fee/);
      assert.equal(await act("keeper-confirm").count(),0);
      await page.locator('.keeper-modal header [data-action="keeper-close"]').click();
    }
    await act("pair-withdraw").click();
    assert.equal(await page.locator(".pair-panel input[type=checkbox]").count(),2);
    assert.equal(before,await rpc("eth_blockNumber"));
    assert.deepEqual(errors,[]);
    console.log("PASS mobile browser, three capacity cards, two utilization panels, three disconnected estimates, mixed assets, manual slider, no transaction");
    await page.close();
    const setFee=async n=>{
      const curves=[...s.srFees.slice(0,33),n,...s.jrFees.slice(0,33),n];
      const data="0x9258a65e"+curves.map(encodeUintWord).join("");
      const tx={from:manifest.roles.admin,to:c.feePolicy,data,gas:"0x989680"};
      await rpc("eth_call",tx,"latest");
      const hash=await rpc("eth_sendTransaction",tx);
      await rpc("anvil_mine",2);
      assert.equal((await rpc("eth_getTransactionReceipt",hash)).status,"0x1");
    };
    await setFee(200000000000000000n);
    page=await open();
    await page.exposeFunction("fixtureRpc",async ({method,params=[]})=>{
      try {
        if (method==="eth_accounts" || method==="eth_requestAccounts") return {result:[user]};
        if (method==="eth_sendTransaction") {
          const [tx]=params;
          assert.equal(tx.from.toLowerCase(),user.toLowerCase());
          assert([c.underlying,c.usd,c.pairRouter,c.underlyingRouter,c.usdRouter,c.usdVault,c.jrVault].some(addr=>addr.toLowerCase()===tx.to.toLowerCase()));
          sent.push(tx);
        } else assert(["eth_chainId","eth_call","eth_getBalance","eth_getBlockByNumber","eth_getBlockByHash",
          "eth_getTransactionByHash","eth_getTransactionReceipt","eth_estimateGas","eth_blockNumber","eth_getCode","eth_gasPrice"].includes(method),method);
        const result=await rpc(method,...params);
        if (method==="eth_sendTransaction") await rpc("anvil_mine",3);
        return {result};
      } catch(e) {return {error:e.message};}
    });
    await page.addInitScript(()=>{
      window.ethereum={on(){},removeListener(){},request:async x=>{
        const resp=await window.fixtureRpc(x);
        if(resp.error) throw new Error(resp.error);
        return resp.result;
      }};
    });
    await page.goto(url+"/keepers/advanced",{waitUntil:"networkidle"});
    assert.deepEqual(errors,[]);
    await fill("btc","0.005");
    await fill("bps","50");
    await page.locator("[data-pair-preview]").getByText(/Above the usual 2.00%/).waitFor();
    assert.match(await preview(),/Above the usual 2.00%/);
    assert.equal(sent.length,0);
    const review=async()=>{
      await act("pair-quote").click();
      const consent=page.getByLabel("Fee acceptance");
      await consent.waitFor();
      assert(await act("pair-confirm").isDisabled());
      await consent.fill("yes");
      assert(await act("pair-confirm").isDisabled());
      await consent.fill(await page.locator("[data-cost-warning]").innerText());
      assert(await act("pair-confirm").isEnabled());
    };
    await review();
    await fill("btc","0.006");
    assert.equal(await act("pair-confirm").count(),0);
    await review();
    await setFee(250000000000000000n);
    await act("pair-confirm").click();
    await page.locator("[data-pair-result] [role=alert]").waitFor();
    assert.match(await page.locator("[data-pair-result]").innerText(),/Mint fee changed/);
    assert(!sent.some(t=>t.to.toLowerCase()===c.pairRouter.toLowerCase()));
    await review();
    await act("pair-confirm").click();
    await page.getByText(/Deposit confirmed/).waitFor();
    assert.equal(sent.filter(t=>t.to.toLowerCase()===c.pairRouter.toLowerCase()).length,1);
    assert.deepEqual(errors,[]);
    console.log("PASS local desktop wallet: high-fee gate, consent reset on edit, live fee increase blocked, one reviewed deposit confirmed");
    for (const product of ["usd","junior"]) {
      await page.locator('[data-action="keeper-deposit"][data-value="'+product+'"]').click();
      await page.locator("[data-keeper-amount]").fill(product==="usd"?"100":"0.005");
      await act("keeper-preview").click();
      await act("keeper-review").click();
      if (product==="usd") {
        await act("keeper-accept").waitFor();
        assert(await act("keeper-confirm").isDisabled());
        await act("keeper-accept").click();
        await act("keeper-back").click();
        await act("keeper-review").click();
        assert(await act("keeper-confirm").isDisabled());
        await act("keeper-accept").click();
      }
      await act("keeper-confirm").click();
      await page.getByText(/Deposit confirmed on the connected local chain/).waitFor();
      await page.locator('.keeper-modal header [data-action="keeper-close"]').click();
      console.log("PASS single-vault browser deposit",product);
    }
    for(const [product,key] of [["usd","usd"],["junior","btc"]]){
      await act("pair-withdraw").click();
      const old=sent.length;
      await page.locator('[data-action="pair-fill"][data-value="100"][data-key="'+key+'"]').click();
      await act("pair-basket").click();
      await page.locator('[data-action="pair-direct"][data-key="'+product+'"]').click();
      await act("keeper-review").click();
      assert.equal(sent.length,old);
      await act("keeper-confirm").click();
      await page.getByText(/Withdraw confirmed on the connected local chain/).waitFor();
      await page.locator('.keeper-modal header [data-action="keeper-close"]').click();
      console.log("PASS separate basket withdrawal in browser",product);
    }
    assert.deepEqual(errors,[]);
  } catch(e) {
    if (page && !page.isClosed()) console.error((await page.locator("body").innerText()).slice(-1100));
    throw e;
  } finally {
    await browser?.close();
    server.kill();
    assert(await rpc("evm_revert",point));
  }
}
