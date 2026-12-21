import { createTransactionRecord, normalizeTransactionRecord, summarizeCalldata } from "./transaction-journal.js";

export const BASE_CHAIN = Object.freeze({
  id: 8453,
  hexId: "0x2105",
  name: "Base",
  nativeCurrency: Object.freeze({ name: "Ether", symbol: "ETH", decimals: 18 }),
  rpcUrls: Object.freeze(["https://mainnet.base.org"]),
  blockExplorerUrls: Object.freeze(["https://basescan.org"])
});

export const TX_SELECTORS = Object.freeze({
  allowance: "0xdd62ed3e",
  approve: "0x095ea7b3",
  balanceOf: "0x70a08231",
  controllerFlashMint: "0x00a9fae0",
  controllerFlashRedeem: "0x6366884c",
  bondsManagerRedeemAll: "0x43027cbf",
  vaultDeposit: "0xe2bbb158",
  vaultRedeem: "0xdb006a75",
  juniorProtected: "0x3b0b8ad8",
  vaultRedeemInKind: "0x439de382",
  routerDepositUnderlying: "0x13297e55",
  routerRedeemUnderlying: "0x62c73c62",
  baseUsdDeposit: "0xad550cf2",
  baseUsdRedeem: "0xee31b016",
  singleAssetDepositUsd: "0xce999bb0",
  singleAssetRedeemUsd: "0xbc944eae",
  pairRouterDeposit: "0x04d4c70c",
  pairRouterRedeem: "0x1666f5e8"
});

const MAX_UINT256 = (1n << 256n) - 1n;

function requireAddress(value, label) {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new Error(`${label} is not a valid address`);
  }
  return value;
}

function requireUint(value, label) {
  const amount = BigInt(value);
  if (amount < 0n || amount > MAX_UINT256) throw new Error(`${label} is outside uint256`);
  return amount;
}

export function encodeUintWord(value) {
  return requireUint(value, "uint256").toString(16).padStart(64, "0");
}

export function encodeAddressWord(value) {
  return requireAddress(value, "address").slice(2).toLowerCase().padStart(64, "0");
}

export function encodeCall(selector, words = []) {
  if (!/^0x[0-9a-fA-F]{8}$/.test(selector)) throw new Error("invalid function selector");
  return `${selector.toLowerCase()}${words.join("")}`;
}

function encodeBytes32Word(value, label) {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error(`${label} is not a valid bytes32`);
  }
  return value.slice(2).toLowerCase();
}

export function encodeFixedTermRedeemAll(redeemOps) {
  if (!Array.isArray(redeemOps) || redeemOps.length === 0) {
    throw new Error("at least one fixed-term bond is required");
  }
  const body = redeemOps.flatMap((op, index) => {
    const bondID = encodeBytes32Word(op?.bondID, `bond ${index} id`);
    const srAmtAvail = requireUint(op?.srAmtAvail ?? 0, `bond ${index} senior amount`);
    const jrAmtAvail = requireUint(op?.jrAmtAvail ?? 0, `bond ${index} junior amount`);
    if (srAmtAvail === 0n && jrAmtAvail === 0n) {
      throw new Error(`bond ${index} has no tranche balance to redeem`);
    }
    return [bondID, encodeUintWord(srAmtAvail), encodeUintWord(jrAmtAvail)];
  });
  return encodeCall(TX_SELECTORS.bondsManagerRedeemAll, [
    encodeUintWord(32),
    encodeUintWord(redeemOps.length),
    ...body
  ]);
}

export function buildFixedTermRedemptionPlan({ config, redeemOps, expectedUnderlying = 0 }) {
  if (config?.transactionMode !== "enabled") throw new Error("transaction mode is disabled");
  const manager = requireAddress(config?.contracts?.manager, "BondsManager");
  const expectedOut = requireUint(expectedUnderlying, "expected underlying output");
  return {
    chainId: Number(config.chainId),
    product: "fixed-term",
    path: "portfolio",
    operation: "redeem",
    amount: redeemOps.reduce(
      (total, op) => total + requireUint(op?.srAmtAvail ?? 0, "senior amount") + requireUint(op?.jrAmtAvail ?? 0, "junior amount"),
      0n
    ).toString(),
    expectedOut: expectedOut.toString(),
    minOut: "0",
    slippageBps: 0,
    protection: "FINAL_SIMULATION_NO_ONCHAIN_MIN_OUT",
    approvals: [],
    transaction: { to: manager, data: encodeFixedTermRedeemAll(redeemOps), value: "0x0" }
  };
}

function decodeUintResult(value) {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{64,}$/.test(value)) {
    throw new Error("wallet returned an invalid uint256 result");
  }
  return BigInt(`0x${value.slice(2, 66)}`);
}

export function applySlippageBps(value, slippageBps) {
  const amount = requireUint(value, "quoted output");
  const bps = Number(slippageBps);
  if (!Number.isInteger(bps) || bps < 0 || bps > 5_000) {
    throw new Error("slippage must be between 0 and 5000 bps");
  }
  return amount * BigInt(10_000 - bps) / 10_000n;
}

function productConfig(config, product) {
  const value = config?.products?.[product];
  if (!value) throw new Error("unsupported product");
  return {
    side: product,
    vault: requireAddress(value.vault, `${product} vault`),
    perp: requireAddress(value.perp, `${product} perp`)
  };
}

function outputFromQuote(product, path, operation, quote) {
  const fields = quote?.fields;
  if (!fields) throw new Error("a successful quote is required");
  if (operation === "redeem") return requireUint(fields.underlyingOut, "underlying output");
  if (path === "direct") {
    return requireUint(product.side === "senior" ? fields.srOut : fields.jrOut, "perp output");
  }
  return requireUint(fields.notesOut, "notes output");
}

function approval(token, spender, amount, symbol) {
  const required = requireUint(amount, `${symbol} approval`);
  if (required === 0n) return null;
  return {
    token: requireAddress(token, `${symbol} token`),
    spender: requireAddress(spender, `${symbol} spender`),
    amount: required.toString(),
    symbol
  };
}

function requireBoolean(value, label) {
  if (typeof value !== "boolean") throw new Error(`${label} must be boolean`);
  return value;
}

function requireIterations(value) {
  const iterations = Number(value);
  if (!Number.isInteger(iterations) || iterations < 0 || iterations > 32) {
    throw new Error("max iterations must be between 0 and 32");
  }
  return iterations;
}

export function buildExecutionPlan({
  config,
  product,
  path,
  operation,
  amount,
  quote,
  slippageBps = 50,
  maxIters = 1
}) {
  if (config?.transactionMode !== "enabled") throw new Error("transaction mode is disabled");
  if (!quote || quote.product !== product || quote.path !== path || quote.operation !== operation) {
    throw new Error("quote does not match the selected trade");
  }
  if (!["direct", "vault", "router"].includes(path)) throw new Error("unsupported trade path");
  if (!["mint", "redeem"].includes(operation)) throw new Error("unsupported operation");

  const selected = productConfig(config, product);
  const contracts = config.contracts || {};
  const controller = requireAddress(contracts.controller, "controller");
  const underlying = requireAddress(contracts.underlying, "underlying");
  const router = requireAddress(contracts.underlyingRouter, "underlying router");
  const input = requireUint(amount, "trade amount");
  if (input === 0n) throw new Error("trade amount must be positive");
  if (quote.amount !== undefined && requireUint(quote.amount, "quoted input") !== input) {
    throw new Error("quote input differs from the selected amount");
  }
  const expectedOut = outputFromQuote(selected, path, operation, quote);
  const minOut = applySlippageBps(expectedOut, slippageBps);
  if (path === "direct" && operation === "redeem" && minOut === 0n) {
    throw new Error("direct redemption needs a positive minimum cbBTC output");
  }
  const approvals = [];
  let target;
  let data;
  let juniorExit;
  let protection = "ONCHAIN_MIN_OUT";

  if (path === "direct") {
    target = controller;
    if (operation === "mint") {
      approvals.push(approval(underlying, controller, input, "cbBTC"));
      data = encodeCall(TX_SELECTORS.controllerFlashMint, selected.side === "senior"
        ? [encodeUintWord(input), encodeUintWord(0), encodeUintWord(minOut), encodeUintWord(0)]
        : [encodeUintWord(0), encodeUintWord(input), encodeUintWord(0), encodeUintWord(minOut)]);
    } else {
      approvals.push(approval(selected.perp, controller, input, selected.side === "senior" ? "cbBTC-Sr" : "cbBTC-Jr"));
      data = encodeCall(TX_SELECTORS.controllerFlashRedeem, selected.side === "senior"
        ? [encodeUintWord(input), encodeUintWord(0), encodeUintWord(minOut)]
        : [encodeUintWord(0), encodeUintWord(input), encodeUintWord(minOut)]);
    }
  } else if (path === "vault") {
    target = selected.vault;
    protection = "SIMULATION_ONLY_NO_ONCHAIN_MIN_OUT";
    if (operation === "mint") {
      const underlyingIn = requireUint(quote.fields.underlyingIn, "quoted underlying input");
      const perpIn = requireUint(quote.fields.perpIn, "quoted perp input");
      approvals.push(approval(underlying, selected.vault, underlyingIn, "cbBTC"));
      approvals.push(approval(selected.perp, selected.vault, perpIn, selected.side === "senior" ? "cbBTC-Sr" : "cbBTC-Jr"));
      data = encodeCall(TX_SELECTORS.vaultDeposit, [encodeUintWord(underlyingIn), encodeUintWord(perpIn)]);
    } else {
      const srOut = requireUint(quote.fields.perpOut, "quoted perp output");
      const inKind = product === "usd" && quote.fields.btcOut !== undefined;
      const btcOut = inKind ? requireUint(quote.fields.btcOut, "quoted cbBTC output") : 0n;
      if (expectedOut + srOut + btcOut === 0n) throw new Error("redemption would return zero assets");
      if (inKind) {
        protection = "ONCHAIN_MIN_PER_ASSET";
        data = encodeCall(TX_SELECTORS.vaultRedeemInKind, [
          encodeUintWord(input), encodeUintWord(minOut),
          encodeUintWord(applySlippageBps(srOut, slippageBps)), encodeUintWord(applySlippageBps(btcOut, slippageBps))
        ]);
      } else if (product === "junior" && (contracts.pairRouter || Number(config.chainId) === 8453)) {
        target = requireAddress(contracts.pairRouter, "Protected JR exit router");
        if (!quote.quoteTimestamp || BigInt(quote.quoteTimestamp) <= 0n)
          throw new Error("JR exit requires a fresh timestamped quote.");
        const deadline = requireUint(quote.quoteTimestamp,"quote timestamp") + 300n;
        const minimum = x => x === 0n ? 0n : (applySlippageBps(x,slippageBps) || 1n);
        const minBtc = minimum(expectedOut), minJr = minimum(srOut);
        juniorExit = {deadline:deadline.toString(),minOut:minBtc.toString(),minJr:minJr.toString()};
        protection = "ONCHAIN_MIN_PER_ASSET";
        approvals.push(approval(selected.vault,target,input,"JR notes"));
        data = encodeCall(TX_SELECTORS.juniorProtected, [
          encodeAddressWord(selected.vault),encodeUintWord(input),encodeUintWord(minBtc),encodeUintWord(minJr),encodeUintWord(deadline)
        ]);
      } else {
        data = encodeCall(TX_SELECTORS.vaultRedeem, [encodeUintWord(input)]);
      }
    }
  } else {
    target = router;
    if (operation === "mint") {
      const iterations = Number(maxIters);
      if (!Number.isInteger(iterations) || iterations < 0 || iterations > 32) {
        throw new Error("max iterations must be between 0 and 32");
      }
      approvals.push(approval(underlying, router, input, "cbBTC"));
      data = encodeCall(TX_SELECTORS.routerDepositUnderlying, [
        encodeAddressWord(selected.vault),
        encodeUintWord(input),
        encodeUintWord(minOut),
        encodeUintWord(iterations)
      ]);
    } else {
      approvals.push(approval(selected.vault, router, input, "Vault notes"));
      data = encodeCall(TX_SELECTORS.routerRedeemUnderlying, [
        encodeAddressWord(selected.vault),
        encodeUintWord(input),
        encodeUintWord(minOut)
      ]);
    }
  }

  const feePrefix = selected.side === "senior" ? "sr" : "jr";
  const hasRedeemFees = quote.fields[feePrefix + "TotalFee"] != null && quote.fields[feePrefix + "ProtocolFee"] != null;
  return {
    chainId: Number(config.chainId),
    product,
    path,
    operation,
    amount: input.toString(),
    ...(path === "direct" && operation === "redeem" && hasRedeemFees ? {
      quotedFeeWad: requireUint(quote.fields[selected.side === "senior" ? "srTotalFee" : "jrTotalFee"], "quoted redeem fee").toString(),
      quotedProtocolFeeWad: requireUint(quote.fields[selected.side === "senior" ? "srProtocolFee" : "jrProtocolFee"], "quoted protocol fee").toString()
    } : {}),
    expectedOut: expectedOut.toString(),
    minOut: minOut.toString(),
    slippageBps: Number(slippageBps),
    protection,
    ...juniorExit,
    approvals: approvals.filter(Boolean),
    transaction: { to: target, data, value: "0x0" }
  };
}

// A legacy manifest has no DR field. Never retry a bounded order without its limits.
export function usdRouterLimits(raw) {
  if (raw === undefined) return null;
  if (!Array.isArray(raw) || raw.length !== 4 || raw.some(x => typeof x !== "string" || !/^\d{1,78}$/.test(x)))
    throw new Error("Expected four integer strings for USD router limits");
  const [a,b,c,d] = raw.map(x => requireUint(x, "USD router limit"));
  if (a > b || c > d) throw new Error("Invalid USD router deviation range");
  return [a,b,c,d].map(String);
}

export function buildSingleAssetUsdPlan({
  config,
  operation,
  amount,
  expectedOut,
  minOut,
  slippageBps = 50,
  maxIters = 0,
  runUpkeep = false,
  healthCheck = true
}) {
  if (config?.transactionMode !== "enabled") throw new Error("transaction mode is disabled");
  if (!["deposit", "redeem"].includes(operation)) throw new Error("unsupported USD Router operation");

  const contracts = config.contracts || {};
  const router = requireAddress(contracts.usdRouter, "USD Router");
  const vault = requireAddress(contracts.usdVault, "USD Vault");
  const strategy = requireAddress(contracts.dexStrategy, "DEX Strategy");
  const usd = requireAddress(contracts.usd, "USD token");
  const input = requireUint(amount, "trade amount");
  if (input === 0n) throw new Error("trade amount must be positive");
  const expected = requireUint(expectedOut, "quoted output");
  const minimum = minOut === undefined || minOut === null
    ? applySlippageBps(expected, slippageBps)
    : requireUint(minOut, "minimum output");
  const healthy = requireBoolean(healthCheck, "health check");
  const dr = usdRouterLimits(config.usdRouterDrLimits);
  const bounds = dr ? dr.map(encodeUintWord) : [];

  let data;
  let approvals;
  if (operation === "deposit") {
    const iterations = requireIterations(maxIters);
    approvals = [approval(usd, router, input, "USDC")].filter(Boolean);
    data = encodeCall(dr ? TX_SELECTORS.baseUsdDeposit : TX_SELECTORS.singleAssetDepositUsd, [
      encodeAddressWord(vault),
      encodeAddressWord(strategy),
      encodeUintWord(input),
      encodeUintWord(minimum),
      encodeUintWord(iterations),
      encodeUintWord(healthy ? 1 : 0), ...bounds
    ]);
  } else {
    const upkeep = requireBoolean(runUpkeep, "run upkeep");
    approvals = [approval(vault, router, input, "USD Vault notes")].filter(Boolean);
    data = encodeCall(dr ? TX_SELECTORS.baseUsdRedeem : TX_SELECTORS.singleAssetRedeemUsd, [
      encodeAddressWord(vault),
      encodeAddressWord(strategy),
      encodeUintWord(input),
      encodeUintWord(minimum),
      encodeUintWord(upkeep ? 1 : 0),
      encodeUintWord(healthy ? 1 : 0), ...bounds
    ]);
  }

  return {
    chainId: Number(config.chainId),
    product: "usd",
    path: "single-asset-router",
    operation,
    amount: input.toString(),
    expectedOut: expected.toString(),
    minOut: minimum.toString(),
    slippageBps: Number(slippageBps),
    protection: "ONCHAIN_MIN_OUT_AND_FINAL_SIMULATION",
    approvals,
    transaction: { to: router, data, value: "0x0" }
  };
}

export function buildPairRouterDepositPlan({
  config,
  recipient,
  underlyingIn,
  underlyingToTrade,
  srUnderlyingIn = 0,
  jrUnderlyingIn,
  minUsdFromTrade = 0,
  minUsdNotes = 0,
  minUnderlyingNotes = 0,
  minSubDr = 0,
  maxSubDr = MAX_UINT256,
  minVmDr = 0,
  maxVmDr = MAX_UINT256,
  healthCheck = true
}) {
  if (config?.transactionMode !== "enabled") throw new Error("transaction mode is disabled");
  const contracts = config.contracts || {};
  const router = requireAddress(contracts.pairRouter, "Pair Router");
  const usdVault = requireAddress(contracts.usdVault, "USD Vault");
  const underlyingVault = requireAddress(contracts.jrVault, "Junior Vault");
  const strategy = requireAddress(contracts.dexStrategy, "DEX Strategy");
  const underlying = requireAddress(contracts.underlying, "underlying");
  const receiver = requireAddress(recipient, "recipient");
  const input = requireUint(underlyingIn, "underlying input");
  if (input === 0n) throw new Error("underlying input must be positive");
  const trade = requireUint(underlyingToTrade, "underlying to trade");
  const seniorInput = requireUint(srUnderlyingIn, "senior underlying input");
  const juniorInput = requireUint(jrUnderlyingIn, "junior underlying input");
  if (trade + seniorInput + juniorInput > input) throw new Error("Pair Router allocations exceed input");
  const healthy = requireBoolean(healthCheck, "health check");

  const data = encodeCall(TX_SELECTORS.pairRouterDeposit, [
    encodeAddressWord(usdVault),
    encodeAddressWord(underlyingVault),
    encodeAddressWord(strategy),
    encodeAddressWord(receiver),
    encodeUintWord(input),
    encodeUintWord(minUsdFromTrade),
    encodeUintWord(trade),
    encodeUintWord(seniorInput),
    encodeUintWord(juniorInput),
    encodeUintWord(minUsdNotes),
    encodeUintWord(minUnderlyingNotes),
    encodeUintWord(minSubDr),
    encodeUintWord(maxSubDr),
    encodeUintWord(minVmDr),
    encodeUintWord(maxVmDr),
    encodeUintWord(healthy ? 1 : 0)
  ]);

  return {
    chainId: Number(config.chainId),
    product: "junior-pair",
    path: "pair-router",
    operation: "deposit",
    amount: input.toString(),
    minOut: {
      usdNotes: requireUint(minUsdNotes, "minimum USD notes").toString(),
      underlyingNotes: requireUint(minUnderlyingNotes, "minimum Junior notes").toString()
    },
    protection: "ONCHAIN_MULTI_MIN_OUT_POST_STATE_AND_FINAL_SIMULATION",
    approvals: [approval(underlying, router, input, "cbBTC")].filter(Boolean),
    transaction: { to: router, data, value: "0x0" }
  };
}

export function buildPairRouterRedeemPlan({
  config,
  usdNotes,
  underlyingNotes,
  maxUsdRetained = MAX_UINT256,
  underlyingToTrade = 0,
  runUpkeep = false,
  minUsdOut = 0,
  minUnderlyingOut = 0,
  minSubDr = 0,
  maxSubDr = MAX_UINT256,
  minVmDr = 0,
  maxVmDr = MAX_UINT256,
  healthCheck = true
}) {
  if (config?.transactionMode !== "enabled") throw new Error("transaction mode is disabled");
  const contracts = config.contracts || {};
  const router = requireAddress(contracts.pairRouter, "Pair Router");
  const usdVault = requireAddress(contracts.usdVault, "USD Vault");
  const underlyingVault = requireAddress(contracts.jrVault, "Junior Vault");
  const strategy = requireAddress(contracts.dexStrategy, "DEX Strategy");
  const usdNoteAmount = requireUint(usdNotes, "USD notes");
  const underlyingNoteAmount = requireUint(underlyingNotes, "Junior notes");
  if (usdNoteAmount === 0n && underlyingNoteAmount === 0n) throw new Error("at least one note amount is required");
  const upkeep = requireBoolean(runUpkeep, "run upkeep");
  const healthy = requireBoolean(healthCheck, "health check");

  const data = encodeCall(TX_SELECTORS.pairRouterRedeem, [
    encodeAddressWord(usdVault),
    encodeAddressWord(underlyingVault),
    encodeAddressWord(strategy),
    encodeUintWord(usdNoteAmount),
    encodeUintWord(underlyingNoteAmount),
    encodeUintWord(maxUsdRetained),
    encodeUintWord(underlyingToTrade),
    encodeUintWord(upkeep ? 1 : 0),
    encodeUintWord(minUsdOut),
    encodeUintWord(minUnderlyingOut),
    encodeUintWord(minSubDr),
    encodeUintWord(maxSubDr),
    encodeUintWord(minVmDr),
    encodeUintWord(maxVmDr),
    encodeUintWord(healthy ? 1 : 0)
  ]);

  return {
    chainId: Number(config.chainId),
    product: "junior-pair",
    path: "pair-router",
    operation: "redeem",
    amount: (usdNoteAmount + underlyingNoteAmount).toString(),
    minOut: {
      usd: requireUint(minUsdOut, "minimum USD output").toString(),
      underlying: requireUint(minUnderlyingOut, "minimum underlying output").toString()
    },
    protection: "ONCHAIN_MULTI_MIN_OUT_POST_STATE_AND_FINAL_SIMULATION",
    approvals: [
      approval(usdVault, router, usdNoteAmount, "USD Vault notes"),
      approval(underlyingVault, router, underlyingNoteAmount, "Junior Vault notes")
    ].filter(Boolean),
    transaction: { to: router, data, value: "0x0" }
  };
}

export function providerErrorMessage(error) {
  const code = error?.code ?? error?.error?.code;
  const message = error?.shortMessage || error?.message || error?.error?.message || String(error);
  const data = error?.data || error?.error?.data;
  const selector = typeof data === "string" && data.startsWith("0x") && data.length >= 10 ? data.slice(0, 10) : null;
  if (code === 4001) return "Wallet request rejected by user";
  if (code === 4902) return "The configured network is not available in this wallet";
  return selector ? `${message} (${selector})` : message;
}

function bumpGas(value) {
  const gas = BigInt(value);
  return `0x${(gas * 12n / 10n).toString(16)}`;
}

export function createWalletClient(provider = globalThis?.ethereum, chain = BASE_CHAIN) {
  if (!provider || typeof provider.request !== "function") return null;
  const targetChain = chain || BASE_CHAIN;
  const request = (method, params = []) => provider.request({ method, params });

  async function accountState({ requestAccounts = false } = {}) {
    const [accounts, chainHex] = await Promise.all([
      request(requestAccounts ? "eth_requestAccounts" : "eth_accounts"),
      request("eth_chainId")
    ]);
    return {
      account: Array.isArray(accounts) && accounts[0] ? requireAddress(accounts[0], "wallet account") : null,
      chainId: Number(BigInt(chainHex)),
      connected: Boolean(Array.isArray(accounts) && accounts[0])
    };
  }

  async function switchToChain() {
    try {
      await request("wallet_switchEthereumChain", [{ chainId: targetChain.hexId }]);
    } catch (error) {
      if (error?.code !== 4902) throw error;
      const network = {
        chainId: targetChain.hexId,
        chainName: targetChain.name,
        nativeCurrency: targetChain.nativeCurrency,
        rpcUrls: [...targetChain.rpcUrls]
      };
      if (targetChain.blockExplorerUrls?.length) {
        network.blockExplorerUrls = [...targetChain.blockExplorerUrls];
      }
      await request("wallet_addEthereumChain", [network]);
    }
    return accountState();
  }

  async function readBalance(token, account) {
    const result = await request("eth_call", [{
      to: requireAddress(token, "balance token"),
      data: encodeCall(TX_SELECTORS.balanceOf, [encodeAddressWord(account)])
    }, "latest"]);
    return decodeUintResult(result);
  }

  async function readAllowance(token, owner, spender) {
    const result = await request("eth_call", [{
      to: requireAddress(token, "allowance token"),
      data: encodeCall(TX_SELECTORS.allowance, [encodeAddressWord(owner), encodeAddressWord(spender)])
    }, "latest"]);
    return decodeUintResult(result);
  }

  async function prepareTransaction(account, transaction) {
    const tx = { from: requireAddress(account, "transaction account"), ...transaction };
    try {
      await request("eth_call", [tx, "latest"]);
    } catch (error) {
      throw new Error(`transaction simulation failed: ${providerErrorMessage(error)}`);
    }
    try {
      tx.gas = bumpGas(await request("eth_estimateGas", [tx]));
    } catch (error) {
      throw new Error(`transaction gas estimation failed: ${providerErrorMessage(error)}`);
    }
    return tx;
  }

  function transactionMatchesRecord(transaction, record) {
    if (!transaction) return true;
    const summary = summarizeCalldata(transaction.input ?? transaction.data ?? "0x");
    return String(transaction.hash || record.hash).toLowerCase() === record.hash &&
      requireAddress(transaction.from, "observed transaction sender").toLowerCase() === record.account &&
      requireAddress(transaction.to, "observed transaction target").toLowerCase() === record.to &&
      summary.dataSelector === record.dataSelector &&
      summary.dataBytes === record.dataBytes &&
      BigInt(transaction.value || "0x0") === BigInt(record.value);
  }

  async function inspectTransaction(inputRecord, { requiredConfirmations = 2, finalityConfirmations = 12, now = Date.now() } = {}) {
    const record = normalizeTransactionRecord(inputRecord);
    if (!Number.isSafeInteger(requiredConfirmations) || requiredConfirmations < 1) throw new Error("required confirmations are invalid");
    if (!Number.isSafeInteger(finalityConfirmations) || finalityConfirmations < requiredConfirmations) {
      throw new Error("finality confirmations are invalid");
    }
    let activeChain;
    try {
      activeChain = Number(BigInt(await request("eth_chainId")));
    } catch (error) {
      return normalizeTransactionRecord({
        ...record,
        status: "RPC_UNAVAILABLE",
        resumeStatus: record.status === "RPC_UNAVAILABLE" ? record.resumeStatus : record.status,
        updatedAt: now,
        error: providerErrorMessage(error)
      });
    }
    if (activeChain !== record.chainId) throw new Error(`wallet must be on chain ${record.chainId}`);
    const previousStatus = record.status === "RPC_UNAVAILABLE" ? record.resumeStatus || "SUBMITTED" : record.status;
    try {
      const [headHex, receipt, transaction] = await Promise.all([
        request("eth_blockNumber"),
        request("eth_getTransactionReceipt", [record.hash]),
        request("eth_getTransactionByHash", [record.hash])
      ]);
      if (transaction && !transactionMatchesRecord(transaction, record)) throw new Error("observed transaction metadata mismatch");
      const nonce = transaction?.nonce === undefined || transaction?.nonce === null
        ? record.nonce
        : BigInt(transaction.nonce).toString();
      if (receipt) {
        if (receipt.transactionHash && String(receipt.transactionHash).toLowerCase() !== record.hash) {
          throw new Error("receipt transaction hash mismatch");
        }
        const blockHash = String(receipt.blockHash || "").toLowerCase();
        const blockNumber = BigInt(receipt.blockNumber);
        const canonical = await request("eth_getBlockByHash", [blockHash, false]);
        if (
          !canonical ||
          String(canonical.hash || "").toLowerCase() !== blockHash ||
          BigInt(canonical.number) !== blockNumber
        ) {
          return normalizeTransactionRecord({
            ...record,
            nonce,
            status: "REORGED",
            resumeStatus: null,
            confirmations: 0,
            finalized: false,
            updatedAt: now,
            error: null
          });
        }
        const head = BigInt(headHex);
        const confirmations = head >= blockNumber ? Number(head - blockNumber + 1n) : 0;
        const successful = BigInt(receipt.status ?? "0x0") === 1n;
        const status = confirmations >= requiredConfirmations
          ? successful ? "CONFIRMED" : "REVERTED"
          : "PENDING";
        return normalizeTransactionRecord({
          ...record,
          nonce,
          status,
          resumeStatus: null,
          confirmations,
          finalized: confirmations >= finalityConfirmations,
          receipt: {
            blockNumber: blockNumber.toString(),
            blockHash,
            status: BigInt(receipt.status ?? "0x0").toString()
          },
          updatedAt: now,
          error: null
        });
      }
      if (record.receipt) {
        return normalizeTransactionRecord({
          ...record,
          nonce,
          status: "REORGED",
          resumeStatus: null,
          confirmations: 0,
          finalized: false,
          receipt: null,
          updatedAt: now,
          error: null
        });
      }
      if (transaction) {
        return normalizeTransactionRecord({
          ...record,
          nonce,
          status: "PENDING",
          resumeStatus: null,
          confirmations: 0,
          finalized: false,
          updatedAt: now,
          error: null
        });
      }
      if (nonce !== null) {
        const confirmedNonce = BigInt(await request("eth_getTransactionCount", [record.account, "latest"]));
        if (confirmedNonce > BigInt(nonce)) {
          return normalizeTransactionRecord({
            ...record,
            nonce,
            status: "REPLACED",
            resumeStatus: null,
            confirmations: 0,
            finalized: true,
            updatedAt: now,
            error: null
          });
        }
      }
      return normalizeTransactionRecord({
        ...record,
        nonce,
        status: previousStatus === "REORGED" ? "REORGED" : previousStatus === "SUBMITTED" ? "SUBMITTED" : "PENDING",
        resumeStatus: null,
        confirmations: 0,
        finalized: false,
        updatedAt: now,
        error: null
      });
    } catch (error) {
      return normalizeTransactionRecord({
        ...record,
        status: "RPC_UNAVAILABLE",
        resumeStatus: previousStatus,
        updatedAt: now,
        error: providerErrorMessage(error)
      });
    }
  }

  async function waitForReceipt(hash, { timeoutMs = 180_000, pollMs = 1_200, requiredConfirmations = 2 } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const receipt = await request("eth_getTransactionReceipt", [hash]);
      if (receipt) {
        if (BigInt(receipt.status ?? "0x0") !== 1n) throw new Error(`transaction failed: ${hash}`);
        const [headHex, canonical] = await Promise.all([
          request("eth_blockNumber"),
          request("eth_getBlockByHash", [receipt.blockHash, false])
        ]);
        if (
          canonical &&
          String(canonical.hash || "").toLowerCase() === String(receipt.blockHash || "").toLowerCase() &&
          BigInt(headHex) - BigInt(receipt.blockNumber) + 1n >= BigInt(requiredConfirmations)
        ) return receipt;
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error(`transaction receipt timed out: ${hash}`);
  }

  async function waitForTransaction(record, onStatus, options = {}) {
    const timeoutMs = options.timeoutMs ?? 180_000;
    const pollMs = options.pollMs ?? 1_200;
    const deadline = Date.now() + timeoutMs;
    let current = record;
    while (Date.now() < deadline) {
      current = await inspectTransaction(current, options);
      onStatus(current);
      if (current.status === "CONFIRMED") return current;
      if (current.status === "REVERTED") throw new Error(`transaction failed: ${current.hash}`);
      if (current.status === "REPLACED") throw new Error(`transaction replaced: ${current.hash}`);
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error(`transaction confirmation timed out: ${record.hash}`);
  }

  async function authorizePlan(plan, account, onUpdate = () => {}) {
    if (plan.path === "direct" && plan.operation === "redeem" && plan.quotedFeeWad == null) {
      throw new Error("direct redemption needs a quote with fees before wallet approval");
    }
    const active = await accountState();
    if (!active.connected || active.account.toLowerCase() !== account.toLowerCase()) throw new Error("wallet account changed");
    if (active.chainId !== plan.chainId) throw new Error(`wallet must be on chain ${plan.chainId}`);

    if (plan.minJr != null) {
      const block = await request("eth_getBlockByNumber",["latest",false]);
      if (!block?.timestamp || BigInt(block.timestamp) > BigInt(plan.deadline)) throw new Error("JR quote expired.");
      if (plan.approvals.length !== 1 || await readBalance(plan.approvals[0].token,account) < BigInt(plan.amount))
        throw new Error("Insufficient JR notes. No approval requested.");
      const probe = {...plan.transaction,from:account,data:plan.transaction.data.slice(0,-64)+encodeUintWord(0)};
      let supported = false;
      try { await request("eth_call",[probe,"latest"]); }
      catch (error) {
        const data = error?.data?.data ?? error?.data ?? error?.error?.data;
        supported = data === "0x8727a7f9" || /\b0x8727a7f9\b/i.test(error?.message || "");
      }
      if (!supported) throw new Error("Cannot verify JR exit protection. No approval requested.");
    }
    for (let index = 0; index < plan.approvals.length; index += 1) {
      const item = plan.approvals[index];
      const current = await readAllowance(item.token, account, item.spender);
      if (current >= BigInt(item.amount)) {
        onUpdate({ phase: "approval-skipped", index, symbol: item.symbol });
        continue;
      }
      if (plan.path === "base-pair" && plan.quoted) throw new Error("Allowance changed. Refresh the quote.");
      onUpdate({ phase: "approval-signature", index, symbol: item.symbol });
      const approvalTx = await prepareTransaction(account, {
        to: item.token,
        data: encodeCall(TX_SELECTORS.approve, [encodeAddressWord(item.spender), encodeUintWord(item.amount)]),
        value: "0x0"
      });
      if (plan.checkContext) await plan.checkContext();
      const hash = await request("eth_sendTransaction", [approvalTx]);
      let record = createTransactionRecord({
        chainId: plan.chainId,
        account,
        hash,
        transaction: approvalTx,
        kind: "approval",
        stepIndex: index
      });
      onUpdate({ phase: "approval-pending", index, symbol: item.symbol, hash, record });
      record = await waitForTransaction(record, (next) => {
        record = next;
        onUpdate({ phase: "approval-pending", index, symbol: item.symbol, hash, record });
      });
      onUpdate({ phase: "approval-confirmed", index, symbol: item.symbol, hash, record });
    }

  }

  async function executePlan(plan, account, onUpdate = () => {}) {
    if (plan.path === "base-pair" && !plan.quoted) throw new Error("Review a live pair quote first");
    await authorizePlan(plan, account, onUpdate);
    onUpdate({ phase: "simulation" });
    const prepared = await prepareTransaction(account, plan.transaction);
    if (plan.checkContext) await plan.checkContext();
    onUpdate({ phase: "transaction-signature" });
    const hash = await request("eth_sendTransaction", [prepared]);
    let record = createTransactionRecord({
      chainId: plan.chainId,
      account,
      hash,
      transaction: prepared,
      kind: "protocol"
    });
    onUpdate({ phase: "transaction-pending", hash, record });
    record = await waitForTransaction(record, (next) => {
      record = next;
      onUpdate({ phase: "transaction-pending", hash, record });
    });
    onUpdate({ phase: "confirmed", hash, receipt: record.receipt, record });
    return { hash, receipt: record.receipt, record };
  }

  function on(event, listener) {
    provider.on?.(event, listener);
    return () => provider.removeListener?.(event, listener);
  }

  return {
    accountState,
    authorizePlan,
    async journalInput(record) {
      const tx = await request("eth_getTransactionByHash", [record.hash]);
      if (!tx || !transactionMatchesRecord(tx, record)) return null;
      return tx.input ?? tx.data;
    },
    rawReceipt: hash => request("eth_getTransactionReceipt", [hash]),
    latestBlock: () => request("eth_getBlockByNumber", ["latest", false]),
    blockAt: tag => request("eth_getBlockByNumber", [tag, false]),
    readCall: (tx, tag) => request("eth_call", [tx, tag]),
    executePlan,
    inspectTransaction,
    on,
    readAllowance,
    readBalance,
    switchToBase: switchToChain,
    switchToChain,
    waitForReceipt
  };
}
