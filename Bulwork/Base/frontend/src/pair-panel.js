import { directChoices, requireBtcPrice } from "./keeper-exit.js";
import { manualBudget,checkFee,recheckPair } from "./keeper-market.js";
import { pricingClient,ensureQuote,feeHtml,pairFee,previewHtml } from "./keeper-display.js";
import { loadSettlement, settlementText } from "./base-settlement.js";
import { PAIR, decodePair, pairApprovals, quotePair, checkRefundSupport } from "./base-pair.js";
import { providerErrorMessage, TX_SELECTORS } from "./wallet.js";

// Keep wallet and journal operations in the shared client. The panel owns
// only the current form, invalidated on input, account, chain or route change.
export function createPairPanel({state, client, render, esc, units, parse, locked, lock, persist, refresh, openDirect}) {
  const fresh = (deposit = true) => ({deposit, btc:"", usd:"", bps:"", accepted:false, btcOnly:false, usdOnly:false, plan:null, message:"", error:""});
  let form = fresh();
  const warning=limits=>"I am accepting the total cost can be as great as "+
    (limits.high ? Math.ceil((limits.cost+.005)*1000-1e-9)/10 : Number((limits.max*100).toFixed(5)))+"%";
  const normalize=s=>s.trim().replace(/\s+/g," ").toLowerCase();
  const reset = () => { form = fresh(); };
  const asset = key => form.deposit ? key === "usd" ? ["usd","USDC",6] : ["underlying","cbBTC",8]
    : key === "usd" ? ["usdVault","SR notes",18] : ["jrVault","JR notes",18];
  const balance = key => BigInt(state.wallet.balances?.[asset(key)[0]] || 0);
  const inputAmount = key => {
    const amount = BigInt(parse(form[key] || "0",asset(key)[2]));
    if (amount > balance(key)) throw new Error("Insufficient " + asset(key)[1] + " balance");
    return amount;
  };
  const estimateInput = () => ({
    usd:BigInt(parse(form.usd || "0",6)),btc:BigInt(parse(form.btc || "0",8)),
    bps:manualBudget(form.bps===""?null:BigInt(parse(form.bps,2)))
  });
  function preview() {
    if (!form.deposit) return "";
    if (!form.btc && !form.usd) return "<p>Enter an amount for a preview. No wallet or approval needed.</p>";
    try { return previewHtml(state,estimateInput()); }
    catch (e) { return '<p role="status">'+esc(e.message)+'</p>'; }
  }
  function refreshPreview(panel) {
    const cell=panel?.querySelector("[data-pair-preview]");
    if (cell) cell.innerHTML=preview();
  }
  function html() {
    const {config,wallet} = state;
    const c = config.contracts;
    const enabled = config.connected && config.transactionMode === "enabled" && c?.pairRouter && c?.dexStrategy && c?.underlyingOracle;
    const busy = locked();
    const disabled = busy ? "disabled" : "";
    const action = !wallet.account ? "connect" : wallet.chainId !== config.chainId ? "switch-network" : null;
    const {deposit,plan} = form;
    const fee = deposit && plan ? pairFee(plan) : null;
    const cost=plan?.costs;
    const acknowledge = fee?.high || cost?.high;
    const recovery = !deposit && !action && enabled && !plan ? `
      <button data-action="pair-basket" ${disabled}>PREVIEW SEPARATE WITHDRAWALS</button>
      ${form.basket ? `<div class="pair-review" data-testid="exit-choices">
        <p>Block ${BigInt(form.basket.block)} · No swap. Each vault needs a separate review. JR and SR tokens are not cash. Direct USD vault withdrawals do not guarantee minimums on-chain. Exchanging them later may require liquidity and additional fees.</p>
        ${form.basket.price===null ? '<p role="alert">BTC price unavailable. You can review separate withdrawals below. JR and SR conversion must wait for a fresh price. Check again before approving.</p>' : ""}
        ${form.basket.choices.map(leg=>{
          const sr=leg.product==="usd", name=sr?"USD":"JR";
          return leg.available ? `<p>${name} vault · ${units(leg.base,sr?6:8)} ${sr?"USDC":"cbBTC"} · ${leg.perp>0n ? '<strong role="alert">Unconverted · '+units(leg.perp,8)+(sr?" SR":" JR")+' · Settlement pending</strong>' : "No residual tokens"} · ${units(leg.remaining,18)} notes left in this vault</p>
           <button data-action="pair-direct" data-key="${leg.product}" ${disabled}>REVIEW ${name} VAULT</button>` :
           `<p role="alert">${name} vault · Could not verify an exit. No withdrawal submitted.</p>`;
        }).join("")}</div>`:""}` : "";
    const field = key => {
      const [,symbol,decimals] = asset(key);
      return `<div><label>${symbol}<input data-pair="${key}" inputmode="decimal" maxlength="79" value="${esc(form[key])}" placeholder="0.00" ${disabled}></label>
        <small>${action ? "Connect for wallet balance" : "Available · "+units(balance(key),decimals)}</small>
        <div class="pair-controls">${[25,50,75,100].map(n => `<button data-action="pair-fill" data-key="${key}" data-value="${n}" ${action?"disabled":disabled}>${n === 100 ? "Max" : n+"%"}</button>`).join("")}</div></div>`;
    };
    const labels = deposit ? [["SR notes",18],["JR notes",18],["cbBTC refund",8],["USDC refund",6],["SR refund",8],["JR refund",8]]
      : [["USDC",6],["cbBTC",8]];
    const review = !plan ? "" : `<div class="pair-review" data-testid="pair-review">
      <p>Block ${BigInt(plan.block)} · ${deposit ? (plan.input.recommended ? "Recommended JR budget " : "Manual JR budget ") + units(plan.allocation.bps,2) + "% · " + (plan.allocation.finalBps==null ? "" : "Final JR allocation "+units(plan.allocation.finalBps,2)+"% · ") : ""}${cost ? "Final order simulation" : "0.50% tolerance per output"}</p>
      ${cost ? `<p>Estimated total cost ${(cost.cost*100).toFixed(3)}% · ${cost.high ? "Above usual cost. 0.50% output tolerance." : "Maximum cost "+(cost.max*100).toFixed(3)+"%"} · Gas excluded</p>` : ""}
      ${cost && acknowledge ? `<label>To continue, type <q data-cost-warning>${warning(cost)}</q>
        <input data-pair="consent" aria-label="Fee acceptance" autocomplete="off" maxlength="128" value="${esc(form.consent||"")}" ${disabled}></label>` : ""}
      ${cost && !cost.high ? `<label>Max cost % <input data-pair="maxCost" type="number" min="0" max="99.9" step="0.1" value="${form.custom??(cost.max*100).toFixed(1)}" ${disabled}></label><small>Changing this limit requires a new quote.</small>`:""}
      ${plan.revision ? `<p role="alert">The final split changed. First estimate ${units(plan.revision.first[0],18)} SR and ${units(plan.revision.first[1],18)} JR notes. Review the final amounts and minimums below.</p>`:""}
      ${deposit && plan.allocation.noteBps != null ? `<p>Estimated JR share of minted value ${units(plan.allocation.noteBps,2)}% (excluding refunds)</p>` : ""}
      ${deposit && plan.allocation.only ? `<p role="alert">Only ${plan.allocation.only.toUpperCase()} notes will be minted. Review the allocation or enter a manual JR budget for both vaults.</p>` : ""}
      ${deposit ? feeHtml(fee,cost && acknowledge?"":"pair-accept",form.accepted) : ""}
      ${plan.impact ? `<p>Estimated change in value · ${plan.impact.sign}$${units(plan.impact.amount,6)}<br>At the quote block’s vault and oracle prices, including refunds. Excludes gas.</p>` : ""}
      ${!deposit && !plan.impact ? '<p role="alert">Exit value unavailable. Check both minimum amounts before signing.</p>' : ""}
      ${!deposit && plan.impact?.lossBps ? '<p role="alert" class="transaction-error">Estimated value decrease · ' + units(plan.impact.lossBps,2) + '% (rounded up). Includes conversion, fees and rounding. Compare with withdrawing each vault separately.</p>' : ""}
      <table><thead><tr><th>Receive</th><th>Quote</th><th>Minimum</th></tr></thead><tbody>
      ${labels.map(([name,dec],i) => `<tr><td>${name}</td><td>${units(plan.amounts[i],dec)}</td><td>${units(plan.floors[i],dec)}</td></tr>`).join("")}</tbody></table>
      <p>${deposit ? "All six amounts are protected on-chain. Expires five minutes after the quote block." : "Both output minimums and the five-minute deadline are enforced on-chain. Separately held JR and SR stay in your wallet."}</p>
      <button class="primary-button" data-action="pair-confirm" ${form.requote || (acknowledge && !form.accepted)?"disabled":disabled}>CONFIRM ${deposit ? "DEPOSIT" : "WITHDRAWAL"}</button></div>`;
    return `<section class="keeper-advanced-card keeper-advanced-card--both pair-panel" data-testid="pair-panel" data-keeper="both">
      <h2>Both Keepers</h2>
      <div class="pair-controls"><button data-action="pair-deposit" aria-pressed="${deposit}" ${disabled}>DEPOSIT</button><button data-action="pair-withdraw" aria-pressed="${!deposit}" ${disabled}>WITHDRAW</button></div>
      <p>${deposit ? "Use cbBTC, USDC, or both. Auto adjusts to the amount, reserves and idle balances. Your minted share can differ from the initial budget." : "Redeem your vault notes. For a proportional exit without conversion, use each vault separately."}</p>
      <div class="pair-fields">${field("btc")}${field("usd")}</div>
      ${deposit ? `<div class="keeper-budget"><label>JR budget % · 50 to 100<input data-pair="bps" inputmode="decimal" maxlength="6" placeholder="Auto" value="${esc(form.bps)}" ${disabled}></label>
        <button type="button" data-action="pair-auto" aria-pressed="${form.bps===""}" ${disabled}>AUTO</button>
        <label>50% JR<input type="range" aria-label="Manual JR percentage" min="50" max="100" step="1" data-pair="slider" value="${esc(form.bps||"50")}" ${disabled}>100% JR</label></div>
        <div class="keeper-estimate" data-pair-preview aria-live="polite">${preview()}</div>` :
        `
        <label><input type="checkbox" data-pair="btcOnly" ${form.btcOnly ? "checked" : ""} ${disabled}> Convert USDC into cbBTC · partial fills may return USDC</label>
        <label><input type="checkbox" data-pair="usdOnly" ${form.usdOnly ? "checked" : ""} ${disabled}> Convert cbBTC into USDC · partial fills may return cbBTC</label>`}
      ${!enabled ? "<p>Preview only · Transactions unavailable for this deployment.</p>" : action ?
        `<button class="primary-button" data-action="${action}">${action==="connect"?"CONNECT WALLET":"SWITCH NETWORK"}</button>` :
        `<p>Only the entered amounts can be requested for approval. Approvals are separate transactions and may remain if you cancel. Router <code>${esc(c.pairRouter)}</code></p>
        <button class="primary-button" data-action="pair-quote" ${disabled}>AUTHORIZE &amp; QUOTE</button>
        <div data-pair-result>${recovery}<p role="status">${esc(form.message)}</p>${form.error ? `<p class="transaction-error" role="alert">${esc(form.error)}</p>` : ""}${review}</div>`}
    </section>`;
  }
  function edit(target) {
    const source = target.dataset.pair;
    if(locked()) return;
    if(source==="consent" && form.plan?.costs && (form.plan.costs.high || pairFee(form.plan).high)){
      form.consent=target.value;
      form.accepted=normalize(target.value)===normalize(warning(form.plan.costs));
      target.closest(".pair-panel").querySelector('[data-action="pair-confirm"]').disabled=form.requote || !form.accepted;
      return;
    }
    if(source==="maxCost" && form.plan?.costs && !form.plan.costs.high){
      form.custom=target.value;
      form.accepted=false;
      form.requote=true;
      target.closest(".pair-panel").querySelector('[data-action="pair-confirm"]').disabled=true;
      return;
    }
    const key = source==="slider"?"bps":source;
    if (!["usd","btc","bps","btcOnly","usdOnly"].includes(key) || locked()) return;
    const conversion = key === "btcOnly" || key === "usdOnly";
    form = {...form, custom:null,consent:"",requote:false,basket:null, ...(conversion ? {btcOnly:false,usdOnly:false} : {}),
      [key]:conversion ? target.checked : target.value, plan:null, accepted:false, error:"", message:""};
    if (conversion) return render();
    const panel=target.closest(".pair-panel");
    panel.querySelector("[data-pair-result]")?.replaceChildren();
    if (!form.deposit && !panel.querySelector('[data-action="pair-basket"]')) {
      const quote=panel.querySelector('[data-action="pair-quote"]');
      if(quote) quote.insertAdjacentHTML("afterend",'<button data-action="pair-basket">PREVIEW SEPARATE WITHDRAWALS</button>');
    }
    if (key==="bps") {
      panel.querySelector(source==="slider"?'[data-pair="bps"]':'[data-pair="slider"]').value=target.value || "50";
      panel.querySelector('[data-action="pair-auto"]').setAttribute("aria-pressed",String(form.bps===""));
    }
    refreshPreview(panel);
  }
  async function act(button) {
    if (locked()) return;
    const {action,key,value} = button.dataset;
    if (action === "pair-deposit" || action === "pair-withdraw") {
      form = fresh(action === "pair-deposit");
      return render();
    }
    if (action === "pair-auto") {
      form = {...form,bps:"",custom:null,consent:"",requote:false,accepted:false,plan:null,error:"",message:""};
      return render();
    }
    if (action === "pair-accept" && form.plan && form.deposit && !form.plan.costs) {
      form.accepted=!form.accepted;
      return render();
    }
    if (action === "pair-fill") {
      form = {...form, custom:null,consent:"",requote:false,basket:null, [key]:units(balance(key) * BigInt(value) / 100n,asset(key)[2]), plan:null, accepted:false, error:"", message:""};
      return render();
    }
    const {config,wallet} = state;
    const account = wallet.account;
    const api = client();
    if (!api || !account || config.transactionMode !== "enabled" || wallet.chainId !== config.chainId) return;
    if(action==="pair-direct" && !form.deposit && form.basket?.account===account){
      const leg=form.basket.choices.find(x=>x.product===key && x.available);
      if(leg && leg.amount<=balance(key==="usd"?"usd":"btc")){
        form=fresh(false);
        return openDirect(key,leg.amount);
      }
      form.basket=null;
      form.error="Balance changed. Preview again.";
      return render();
    }
    const current = form;
    const plan = form.plan;
    const same = () => form === current && api === client() && state.wallet.account === account &&
      state.wallet.chainId === config.chainId && state.config.deploymentId === config.deploymentId;
    const checkContext = async () => {
      const active = await api.accountState();
      if (!same() || active.account?.toLowerCase() !== account.toLowerCase() || active.chainId !== config.chainId)
        throw new Error("Wallet or page changed. Start again.");
    };
    const update = event => {
      if (event.record && state.wallet.account === account && state.wallet.chainId === config.chainId) persist(event.record);
      if (same()) {
        form.message = [event.symbol,event.phase.replaceAll("-"," ")].filter(Boolean).join(" · ");
        render();
      }
    };
    lock(true);
    current.basket=null;
    current.error = "";
    current.plan = null;
    current.message = "Checking balances and quote…";
    render();
    try {
      if(action==="pair-basket" && !form.deposit) {
        const input={deposit:false,usd:inputAmount("usd"),btc:inputAmount("btc")};
        if(!input.usd && !input.btc) throw new Error("Enter notes to withdraw.");
        await checkContext();
        const basket=await directChoices(api,config.contracts,account,input);
        await checkContext();
        current.basket=basket;
        current.message="Select one vault to refresh the quote. No transaction has been sent.";
      } else if (action === "pair-quote") {
        const input = {deposit:form.deposit, usd:inputAmount("usd"), btc:inputAmount("btc"), btcOnly:form.btcOnly, usdOnly:form.usdOnly,
          bps:form.bps === "" ? null : BigInt(parse(form.bps,2))};
        current.accepted=false;
        current.consent="";
        current.requote=false;
        if(input.deposit && current.custom!=null){
          if(!/^\d{1,2}(?:\.\d)?$/.test(current.custom)) throw new Error("Enter a maximum cost from 0.0 to 99.9%.");
          input.maxCost=Number(current.custom)/100;
        }
        if (input.deposit) {
          manualBudget(input.bps);
          const estimate=await ensureQuote(state,input);
          input.recommended=input.bps==null;
          input.bps=estimate.bps;
        }
        const auth = pairApprovals(config,input);
        await checkContext();
        await checkRefundSupport(api,config,account,input.deposit);
        const checkQuoteContext=async()=>{
          await checkContext();
          await requireBtcPrice(api,config.contracts,account,await api.latestBlock());
          await checkContext();
        };
        await checkQuoteContext();
        await api.authorizePlan({...auth,checkContext:checkQuoteContext},account,update);
        await checkContext();
        const quoted = await quotePair(input.deposit?pricingClient(api,state):api,config,account,input);
        if (input.deposit) pairFee(quoted);
        if (same()) { if(quoted.costs?.high) current.custom=null; current.plan = quoted; current.message = "Review every output before signing."; }
      } else if (action === "pair-confirm" && plan && plan.account === account) {
        if(current.requote) throw new Error("Cost limit changed. Get a new quote.");
        if (plan.costs && (plan.costs.high || pairFee(plan).high) && (!current.accepted || normalize(current.consent||"")!==normalize(warning(plan.costs)))) throw new Error("Review and accept the total cost first.");
        if (current.deposit) checkFee(pairFee(plan),current.accepted);
        const check = async () => {
          if (current.deposit) await recheckPair(pricingClient(api,state),config.contracts,plan,current.accepted);
          if(!plan.blockHash || (await api.blockAt(plan.block))?.hash!==plan.blockHash)
            throw new Error("Quote block replaced. Preview again.");
          await checkContext();
          const head=await api.latestBlock();
          await requireBtcPrice(api,config.contracts,account,head);
          if(BigInt(head.timestamp)>plan.deadline) throw new Error("Quote expired.");
          const now=await api.readCall({...plan.transaction,from:account},head.number);
          const amounts=decodePair(now,plan.floors.length);
          if(amounts.some((n,i)=>n<plan.floors[i])) throw new Error("Minimum output changed.");
          await checkContext();
        };
        await check();
        const result = await api.executePlan({...plan,checkContext:check},account,update);
        if (!same()) return;
        form = fresh(current.deposit);
        form.message = (current.deposit ? "Deposit" : "Withdrawal") + " confirmed · " + result.hash;
        render();
        const settled = form;
        try {
          const details = await loadSettlement(api,config,account,plan,result);
          if (form === settled && state.wallet.account === account && state.wallet.chainId === config.chainId)
            settled.message += " · " + settlementText(details,current.deposit,units);
        } catch {
          if (form === settled) settled.message += " · Fee details unavailable.";
        }
        await refresh();
      }
    } catch (e) {
      if (same()) {
        const detail = providerErrorMessage(e);
        current.error = (/0xde5cbb9a/i.test(detail) ? "Pool ratio changed beyond the quote limit." : /0x850c6f76/i.test(detail)
          ? "Minimum output not met. The amounts have changed or are too small." : detail) + " Request a fresh quote.";
        current.message = "";
        if (/BTC price unavailable|0x00bfc921|0x4dfba023|0x032b3d00/i.test(detail)) {
          current.plan=null;
          current.error="BTC price unavailable. Get a new quote when pricing resumes." +
            (form.deposit ? "" : " You can preview separate withdrawals now. JR and SR may need to be held.");
        }
        if (!form.deposit && action==="pair-quote" && /0x07380a2e|OpDisabled/i.test(detail)) {
          current.error="The protocol cannot convert all of these notes now. Preview separate withdrawals. A smaller conversion may round to zero. Do not accept a zero minimum. SR and JR may remain unconverted.";
        }
      }
    } finally {
      lock(false);
      render();
    }
  }
  return {html,act,edit,reset,refreshPreview};
}

function keeperEntry(r, c) {
  if (r.kind !== "protocol" || !c) return null;
  // Each tuple identifies the argument index, decimals and asset for the
  // submitted input. Never infer the amount received from this argument.
  return [
    [c.pairRouter,PAIR.protected,"Both","Deploy",[[3,6,"USDC"],[4,8,"cbBTC"]]],
    [c.pairRouter,PAIR.redeemProtected,"Both","Recover",[[3,18,"SR notes"],[4,18,"JR notes"]]],
    [c.pairRouter,TX_SELECTORS.juniorProtected,"JR","Recover",[[1,18,"JR notes"]]],
    [c.pairRouter,PAIR.redeem,"Both","Recover",[[3,18,"SR notes"],[4,18,"JR notes"]]],
    [c.usdRouter,TX_SELECTORS.singleAssetDepositUsd,"SR","Deploy",[[2,6,"USDC"]]],
    [c.usdRouter,TX_SELECTORS.baseUsdDeposit,"SR","Deploy",[[2,6,"USDC"]]],
    [c.underlyingRouter,TX_SELECTORS.routerDepositUnderlying,"JR","Deploy",[[1,8,"cbBTC"]]],
    [c.usdVault,TX_SELECTORS.vaultRedeemInKind,"SR","Recover",[[0,18,"SR notes"]]],
    [c.jrVault,TX_SELECTORS.vaultRedeem,"JR","Recover",[[0,18,"JR notes"]]]
  ].find(([to,id]) => to?.toLowerCase() === r.to && id === r.dataSelector);
}

export function keeperRows(records, contracts, esc) {
  return records.flatMap(r => {
    const entry = keeperEntry(r,contracts);
    if (!entry) return [];
    return [`<tr><td>${entry[3]} · ${esc(r.status)}</td><td>${entry[2]}</td><td data-keeper-input="${esc(r.hash)}" title="Submitted input">—</td><td title="${esc(r.hash)}">${esc(r.hash.slice(0,12))}…</td></tr>`];
  }).join("");
}

export async function fillKeeperInputs(element, records, contracts, api, units) {
  // Fetch only the connected wallet's own journal transactions. Keep raw
  // calldata out of persistent browser storage. Old rows can lack RPC history.
  for (const cell of element.querySelectorAll("[data-keeper-input]")) {
    if (!cell.isConnected) return;
    const r = records.find(item => item.hash === cell.dataset.keeperInput);
    const entry = r && keeperEntry(r, contracts);
    if (!entry) continue;
    try {
      const data = await api.journalInput(r);
      if (!data || !cell.isConnected) continue;
      const amounts = entry[4].flatMap(([index,decimals,asset]) => {
        const raw = BigInt("0x"+data.slice(10+64*index,74+64*index));
        return raw ? [units(raw,decimals)+" "+asset] : [];
      });
      if (amounts.length) cell.textContent = amounts.join(" + ");
    } catch { /* Keep the placeholder if this transaction cannot be verified. */ }
  }
}
