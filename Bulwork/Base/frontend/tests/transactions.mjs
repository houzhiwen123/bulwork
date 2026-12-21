import assert from "node:assert/strict";
import {
  TX_SELECTORS,
  applySlippageBps,
  buildExecutionPlan,
  buildFixedTermRedemptionPlan,
  buildPairRouterDepositPlan,
  buildPairRouterRedeemPlan,
  buildSingleAssetUsdPlan,
  createWalletClient,
  encodeAddressWord,
  encodeCall,
  encodeUintWord
} from "../src/wallet.js";
import { createTransactionRecord } from "../src/transaction-journal.js";

const address = (value) => `0x${BigInt(value).toString(16).padStart(40, "0")}`;
const contracts = {
  controller: address(1),
  underlying: address(2),
  usd: address(8),
  perpSr: address(3),
  perpJr: address(4),
  srVault: address(5),
  jrVault: address(6),
  underlyingRouter: address(7),
  usdVault: address(9),
  manager: address(10),
  usdRouter: address(11),
  pairRouter: address(12),
  dexStrategy: address(13)
};
const config = {
  transactionMode: "enabled",
  chainId: 8453,
  contracts,
  products: {
    junior: { vault: contracts.jrVault, perp: contracts.perpJr },
    senior: { vault: contracts.srVault, perp: contracts.perpSr },
    usd: { vault: contracts.usdVault, perp: contracts.perpSr }
  }
};

assert.equal(applySlippageBps(1_000n, 50), 995n);
assert.equal(encodeUintWord(1n).length, 64);
assert.equal(encodeAddressWord(address(8)).length, 64);

const directMint = buildExecutionPlan({
  config,
  product: "junior",
  path: "direct",
  operation: "mint",
  amount: "1000",
  quote: {
    product: "junior",
    path: "direct",
    operation: "mint",
    fields: { srOut: "0", jrOut: "900" }
  },
  slippageBps: 100
});
assert.equal(directMint.minOut, "891");
assert.equal(directMint.transaction.to, contracts.controller);
assert.equal(directMint.transaction.data.slice(0, 10), TX_SELECTORS.controllerFlashMint);
assert.equal(directMint.approvals[0].token, contracts.underlying);
assert.equal(BigInt(`0x${directMint.transaction.data.slice(10 + 3 * 64, 10 + 4 * 64)}`), 891n);

const directRedeem = buildExecutionPlan({
  config,
  product: "senior",
  path: "direct",
  operation: "redeem",
  amount: "200",
  quote: {
    product: "senior",
    path: "direct",
    operation: "redeem",
    fields: { underlyingOut: "150", srTotalFee: "738800000000000000", srProtocolFee: "0" }
  }
});
assert.throws(() => buildExecutionPlan({
  config, product: "senior", path: "direct", operation: "redeem", amount: "200",
  quote: { product: "senior", path: "direct", operation: "redeem", fields: { underlyingOut: "0", srTotalFee: "0" } }
}), /positive minimum/);
assert.equal(directRedeem.quotedFeeWad, "738800000000000000");
assert.equal(directRedeem.transaction.data.slice(0, 10), TX_SELECTORS.controllerFlashRedeem);
assert.equal(directRedeem.approvals[0].token, contracts.perpSr);

const vaultMint = buildExecutionPlan({
  config,
  product: "senior",
  path: "vault",
  operation: "mint",
  amount: "1000",
  quote: {
    product: "senior",
    path: "vault",
    operation: "mint",
    fields: { notesOut: "800", underlyingIn: "600", perpIn: "400" }
  }
});
assert.equal(vaultMint.transaction.data.slice(0, 10), TX_SELECTORS.vaultDeposit);
assert.equal(vaultMint.approvals.length, 2);
assert.equal(vaultMint.protection, "SIMULATION_ONLY_NO_ONCHAIN_MIN_OUT");

const vaultRedeem = buildExecutionPlan({
  config,
  product: "junior",
  path: "vault",
  operation: "redeem",
  amount: "100",
  quote: {
    product: "junior",
    path: "vault",
    operation: "redeem",
    quoteTimestamp:"1770000000",
    fields: { underlyingOut: "30", perpOut: "60" }
  }
});
assert.equal(vaultRedeem.transaction.data.slice(0, 10), TX_SELECTORS.juniorProtected);
assert.equal(vaultRedeem.approvals.length,1);
assert.equal(vaultRedeem.approvals[0].amount,"100");
assert.equal(vaultRedeem.approvals[0].spender,contracts.pairRouter);
assert.equal(vaultRedeem.transaction.to,contracts.pairRouter);
assert.equal(vaultRedeem.deadline,"1770000300");
assert.equal(vaultRedeem.protection,"ONCHAIN_MIN_PER_ASSET");
assert.equal(vaultRedeem.transaction.data.slice(-192),[vaultRedeem.minOut,vaultRedeem.minJr,vaultRedeem.deadline].map(encodeUintWord).join(""));

const usdKeeperRedeem = buildExecutionPlan({
  config,
  product: "usd",
  path: "vault",
  operation: "redeem",
  amount: "1000000000000000000",
  quote: {
    product: "usd",
    path: "vault",
    operation: "redeem",
    fields: { underlyingOut: "4376288", perpOut: "630632100" }
  }
});
assert.equal(usdKeeperRedeem.transaction.to, contracts.usdVault);
assert.equal(usdKeeperRedeem.transaction.data.slice(0, 10), TX_SELECTORS.vaultRedeem);
assert.equal(usdKeeperRedeem.approvals.length, 0);

const inKindPlan = (amounts) => buildExecutionPlan({
  config, product: "usd", path: "vault", operation: "redeem", amount: "100", slippageBps: 0,
  quote: { product: "usd", path: "vault", operation: "redeem", fields: amounts }
});
const inKind = inKindPlan({ underlyingOut: "30", perpOut: "10", btcOut: "2" });
assert.equal(inKind.protection, "ONCHAIN_MIN_PER_ASSET");
assert.equal(inKind.transaction.data, TX_SELECTORS.vaultRedeemInKind + [100, 30, 10, 2].map((n) => BigInt(n).toString(16).padStart(64, "0")).join(""));
assert.throws(() => inKindPlan({ underlyingOut: "0", perpOut: "0", btcOut: "0" }), /zero assets/);

const routerMint = buildExecutionPlan({
  config,
  product: "junior",
  path: "router",
  operation: "mint",
  amount: "1000",
  maxIters: 2,
  quote: {
    product: "junior",
    path: "router",
    operation: "mint",
    fields: { notesOut: "800" }
  }
});
assert.equal(routerMint.transaction.data.slice(0, 10), TX_SELECTORS.routerDepositUnderlying);
assert.equal(routerMint.approvals[0].spender, contracts.underlyingRouter);
assert.equal(BigInt(`0x${routerMint.transaction.data.slice(10 + 3 * 64, 10 + 4 * 64)}`), 2n);

const routerRedeem = buildExecutionPlan({
  config,
  product: "senior",
  path: "router",
  operation: "redeem",
  amount: "100",
  quote: {
    product: "senior",
    path: "router",
    operation: "redeem",
    fields: { underlyingOut: "99" }
  }
});
assert.equal(routerRedeem.transaction.data.slice(0, 10), TX_SELECTORS.routerRedeemUnderlying);
assert.equal(routerRedeem.approvals[0].token, contracts.srVault);

const usdRouterDeposit = buildSingleAssetUsdPlan({
  config,
  operation: "deposit",
  amount: "100000000",
  expectedOut: "100000000000000000000",
  minOut: "99999999999999999999",
  maxIters: 2,
  healthCheck: true
});
assert.equal(usdRouterDeposit.transaction.to, contracts.usdRouter);
assert.equal(usdRouterDeposit.transaction.data.slice(0, 10), TX_SELECTORS.singleAssetDepositUsd);
assert.equal(usdRouterDeposit.approvals[0].token, contracts.usd);
assert.equal(BigInt(`0x${usdRouterDeposit.transaction.data.slice(10 + 4 * 64, 10 + 5 * 64)}`), 2n);
assert.equal(BigInt(`0x${usdRouterDeposit.transaction.data.slice(10 + 5 * 64, 10 + 6 * 64)}`), 1n);

const usdRouterRedeem = buildSingleAssetUsdPlan({
  config,
  operation: "redeem",
  amount: "1000000000000000000",
  expectedOut: "999999",
  minOut: "999999",
  runUpkeep: false,
  healthCheck: true
});
assert.equal(usdRouterRedeem.transaction.data.slice(0, 10), TX_SELECTORS.singleAssetRedeemUsd);
assert.equal(usdRouterRedeem.approvals[0].token, contracts.usdVault);
assert.equal(BigInt(`0x${usdRouterRedeem.transaction.data.slice(10 + 4 * 64, 10 + 5 * 64)}`), 0n);
assert.equal(BigInt(`0x${usdRouterRedeem.transaction.data.slice(10 + 5 * 64, 10 + 6 * 64)}`), 1n);

const pairDeposit = buildPairRouterDepositPlan({
  config,
  recipient: address(99),
  underlyingIn: "60000",
  underlyingToTrade: "10000",
  jrUnderlyingIn: "50000",
  minUsdNotes: "1",
  minUnderlyingNotes: "2",
  healthCheck: false
});
assert.equal(pairDeposit.transaction.to, contracts.pairRouter);
assert.equal(pairDeposit.transaction.data.slice(0, 10), TX_SELECTORS.pairRouterDeposit);
assert.equal(pairDeposit.approvals[0].token, contracts.underlying);
assert.equal(BigInt(`0x${pairDeposit.transaction.data.slice(10 + 4 * 64, 10 + 5 * 64)}`), 60000n);
assert.equal(BigInt(`0x${pairDeposit.transaction.data.slice(10 + 15 * 64, 10 + 16 * 64)}`), 0n);

const pairRedeem = buildPairRouterRedeemPlan({
  config,
  usdNotes: "100",
  underlyingNotes: "200",
  minUsdOut: "3",
  minUnderlyingOut: "4",
  runUpkeep: false,
  healthCheck: true
});
assert.equal(pairRedeem.transaction.data.slice(0, 10), TX_SELECTORS.pairRouterRedeem);
assert.equal(pairRedeem.approvals.length, 2);
assert.equal(BigInt(`0x${pairRedeem.transaction.data.slice(10 + 8 * 64, 10 + 9 * 64)}`), 3n);
assert.equal(BigInt(`0x${pairRedeem.transaction.data.slice(10 + 9 * 64, 10 + 10 * 64)}`), 4n);
assert.equal(BigInt(`0x${pairRedeem.transaction.data.slice(10 + 14 * 64, 10 + 15 * 64)}`), 1n);
assert.throws(() => buildPairRouterDepositPlan({
  config,
  recipient: address(99),
  underlyingIn: "10",
  underlyingToTrade: "6",
  jrUnderlyingIn: "5"
}), /allocations exceed input/);

const fixedTermRedeem = buildFixedTermRedemptionPlan({
  config,
  redeemOps: [
    { bondID: `0x${encodeUintWord(0x1234n)}`, srAmtAvail: "100", jrAmtAvail: "200" },
    { bondID: `0x${encodeUintWord(0x5678n)}`, srAmtAvail: "0", jrAmtAvail: "300" }
  ],
  expectedUnderlying: "450"
});
assert.equal(fixedTermRedeem.transaction.to, contracts.manager);
assert.equal(fixedTermRedeem.transaction.data.slice(0, 10), TX_SELECTORS.bondsManagerRedeemAll);
assert.equal(fixedTermRedeem.approvals.length, 0);
assert.equal(fixedTermRedeem.expectedOut, "450");
assert.equal(fixedTermRedeem.protection, "FINAL_SIMULATION_NO_ONCHAIN_MIN_OUT");
assert.equal(BigInt(`0x${fixedTermRedeem.transaction.data.slice(10, 74)}`), 32n);
assert.equal(BigInt(`0x${fixedTermRedeem.transaction.data.slice(74, 138)}`), 2n);
assert.equal(BigInt(`0x${fixedTermRedeem.transaction.data.slice(138, 202)}`), 0x1234n);
assert.equal(BigInt(`0x${fixedTermRedeem.transaction.data.slice(202, 266)}`), 100n);
assert.equal(BigInt(`0x${fixedTermRedeem.transaction.data.slice(266, 330)}`), 200n);
assert.throws(() => buildFixedTermRedemptionPlan({ config, redeemOps: [] }), /at least one/);

const account = address(99);
const calls = [];
let sendIndex = 0;
const sentTransactions = new Map();
const blockHash = `0x${"ab".repeat(32)}`;
const provider = {
  request: async ({ method, params }) => {
    calls.push({ method, params });
    if (method === "eth_accounts" || method === "eth_requestAccounts") return [account];
    if (method === "eth_chainId") return "0x2105";
    if (method === "eth_call") {
      const data = params[0].data;
      if (data.startsWith(TX_SELECTORS.allowance)) return `0x${encodeUintWord(0)}`;
      if (data.startsWith(TX_SELECTORS.balanceOf)) return `0x${encodeUintWord(123)}`;
      return "0x";
    }
    if (method === "eth_estimateGas") return "0x5208";
    if (method === "eth_sendTransaction") {
      sendIndex += 1;
      const hash = `0x${sendIndex.toString(16).padStart(64, "0")}`;
      sentTransactions.set(hash, { ...params[0], hash, nonce: `0x${(sendIndex - 1).toString(16)}`, input: params[0].data });
      return hash;
    }
    if (method === "eth_blockNumber") return "0x2";
    if (method === "eth_getTransactionByHash") return sentTransactions.get(params[0]) || null;
    if (method === "eth_getTransactionReceipt") return {
      transactionHash: params[0],
      status: "0x1",
      blockNumber: "0x1",
      blockHash
    };
    if (method === "eth_getBlockByHash") return { number: "0x1", hash: blockHash };
    if (method === "eth_getTransactionCount") return "0x0";
    throw new Error(`unexpected method ${method}`);
  },
  on: () => {},
  removeListener: () => {}
};
const client = createWalletClient(provider);
assert.equal((await client.readBalance(contracts.underlying, account)).toString(), "123");
const updates = [];
const result = await client.executePlan(directMint, account, (update) => updates.push(update.phase));
assert.equal(result.receipt.status, "1");
assert.deepEqual(updates, [
  "approval-signature",
  "approval-pending",
  "approval-pending",
  "approval-confirmed",
  "simulation",
  "transaction-signature",
  "transaction-pending",
  "transaction-pending",
  "confirmed"
]);
assert.equal(calls.filter((call) => call.method === "eth_sendTransaction").length, 2);
assert.equal(calls.find((call) => call.method === "eth_sendTransaction").params[0].data.slice(0, 10), TX_SELECTORS.approve);

const simulationFailureClient = createWalletClient({
  request: async ({ method }) => {
    if (method === "eth_accounts") return [account];
    if (method === "eth_chainId") return "0x2105";
    if (method === "eth_call") throw new Error("simulation denied");
    throw new Error(`unexpected simulation-failure method ${method}`);
  }
});
await assert.rejects(
  simulationFailureClient.executePlan(fixedTermRedeem, account),
  /transaction simulation failed: simulation denied/
);

const gasFailureClient = createWalletClient({
  request: async ({ method }) => {
    if (method === "eth_accounts") return [account];
    if (method === "eth_chainId") return "0x2105";
    if (method === "eth_call") return "0x";
    if (method === "eth_estimateGas") throw new Error("gas denied");
    throw new Error(`unexpected gas-failure method ${method}`);
  }
});
await assert.rejects(
  gasFailureClient.executePlan(fixedTermRedeem, account),
  /transaction gas estimation failed: gas denied/
);

const localChain = {
  id: 31337,
  hexId: "0x7a69",
  name: "Factor Cleanroom Local",
  nativeCurrency: { name: "Local Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: ["http://127.0.0.1:8546/"],
  blockExplorerUrls: []
};
const localSwitchCalls = [];
const localProvider = {
  request: async ({ method, params }) => {
    localSwitchCalls.push({ method, params });
    if (method === "wallet_switchEthereumChain") {
      const error = new Error("unknown chain");
      error.code = 4902;
      throw error;
    }
    if (method === "wallet_addEthereumChain") return null;
    if (method === "eth_accounts") return [account];
    if (method === "eth_chainId") return "0x7a69";
    throw new Error(`unexpected local wallet method ${method}`);
  }
};
const localClient = createWalletClient(localProvider, localChain);
const localState = await localClient.switchToChain();
assert.equal(localState.chainId, 31337);
assert.equal(localState.account, account);
assert.deepEqual(localSwitchCalls[1], {
  method: "wallet_addEthereumChain",
  params: [{
    chainId: "0x7a69",
    chainName: "Factor Cleanroom Local",
    nativeCurrency: localChain.nativeCurrency,
    rpcUrls: localChain.rpcUrls
  }]
});

const trackedHash = `0x${"cd".repeat(32)}`;
const trackedBlockHash = `0x${"ef".repeat(32)}`;
const trackedTransaction = {
  from: account,
  to: contracts.controller,
  data: directMint.transaction.data,
  value: "0x0"
};
const scenario = {
  chainId: "0x2105",
  head: "0x10",
  transaction: { ...trackedTransaction, input: trackedTransaction.data, hash: trackedHash, nonce: "0x5" },
  receipt: null,
  block: { number: "0xf", hash: trackedBlockHash },
  confirmedNonce: "0x5",
  rpcUnavailable: false
};
const trackingProvider = {
  request: async ({ method }) => {
    if (method === "eth_chainId") return scenario.chainId;
    if (scenario.rpcUnavailable) throw new Error("rpc offline");
    if (method === "eth_blockNumber") return scenario.head;
    if (method === "eth_getTransactionReceipt") return scenario.receipt;
    if (method === "eth_getTransactionByHash") return scenario.transaction;
    if (method === "eth_getBlockByHash") return scenario.block;
    if (method === "eth_getTransactionCount") return scenario.confirmedNonce;
    throw new Error(`unexpected tracking method ${method}`);
  }
};
const trackingClient = createWalletClient(trackingProvider);
let tracked = createTransactionRecord({
  chainId: 8453,
  account,
  hash: trackedHash,
  transaction: trackedTransaction,
  kind: "protocol",
  now: 1
});
tracked = await trackingClient.inspectTransaction(tracked, { now: 2 });
assert.equal(tracked.status, "PENDING");
assert.equal(tracked.nonce, "5");

scenario.receipt = {
  transactionHash: trackedHash,
  status: "0x1",
  blockNumber: "0xf",
  blockHash: trackedBlockHash
};
tracked = await trackingClient.inspectTransaction(tracked, { now: 3 });
assert.equal(tracked.status, "CONFIRMED");
assert.equal(tracked.confirmations, 2);
assert.equal(tracked.finalized, false);

scenario.receipt = null;
scenario.transaction = null;
tracked = await trackingClient.inspectTransaction(tracked, { now: 4 });
assert.equal(tracked.status, "REORGED");
assert.equal(tracked.receipt, null);

scenario.rpcUnavailable = true;
tracked = await trackingClient.inspectTransaction(tracked, { now: 5 });
assert.equal(tracked.status, "RPC_UNAVAILABLE");
assert.equal(tracked.resumeStatus, "REORGED");

scenario.rpcUnavailable = false;
scenario.transaction = { ...trackedTransaction, input: trackedTransaction.data, hash: trackedHash, nonce: "0x5" };
tracked = await trackingClient.inspectTransaction(tracked, { now: 6 });
assert.equal(tracked.status, "PENDING");

scenario.transaction = null;
scenario.confirmedNonce = "0x6";
tracked = await trackingClient.inspectTransaction(tracked, { now: 7 });
assert.equal(tracked.status, "REPLACED");
assert.equal(tracked.finalized, true);

scenario.head = "0x20";
scenario.confirmedNonce = "0x5";
scenario.transaction = { ...trackedTransaction, input: trackedTransaction.data, hash: trackedHash, nonce: "0x5" };
scenario.receipt = {
  transactionHash: trackedHash,
  status: "0x0",
  blockNumber: "0xf",
  blockHash: trackedBlockHash
};
const reverted = await trackingClient.inspectTransaction({ ...tracked, status: "PENDING", finalized: false }, { now: 8 });
assert.equal(reverted.status, "REVERTED");
assert.equal(reverted.finalized, true);

scenario.chainId = "0x7a69";
await assert.rejects(trackingClient.inspectTransaction(reverted, { now: 9 }), /wallet must be on chain/);

assert.throws(() => buildExecutionPlan({ ...directMint, config: { ...config, transactionMode: "preview" } }), /disabled/);
assert.equal(encodeCall(TX_SELECTORS.approve, [encodeAddressWord(address(9)), encodeUintWord(10)]).slice(0, 10), TX_SELECTORS.approve);

console.log("frontend transaction orchestration checks: ok");

{
  const make = quoteTimestamp=>buildExecutionPlan({
    config,product:"junior",path:"vault",operation:"redeem",amount:1n,
    quote:{product:"junior",path:"vault",operation:"redeem",quoteTimestamp,
      fields:{underlyingOut:"0",perpOut:"1"}}
  });
  assert.throws(()=>make(undefined),/timestamped/);
  const guarded = make(100n);
  assert.equal(guarded.minJr,"1");
  assert.equal(guarded.minOut,"0");
  for(const scenario of ["no balance","expired","legacy"]) {
    const calls=[];
    const who=address(45);
    const client=createWalletClient({request:async({method,params})=>{
      calls.push(method);
      if (method==="eth_accounts") return [who];
      if (method==="eth_chainId") return "0x2105";
      if (method==="eth_getBlockByNumber") return {timestamp:scenario==="expired"?"0x191":"0x18f"};
      if (method==="eth_call" && params[0].to===contracts.jrVault)
        return "0x"+encodeUintWord(scenario==="no balance"?0n:1n);
      throw new Error("no matching method");
    }});
    await assert.rejects(client.executePlan(guarded,who),/Insufficient JR notes|JR quote expired|Cannot verify JR exit/);
    assert(!calls.includes("eth_sendTransaction"));
  }
}
console.log("PASS JR exit stops before approval on insufficient notes, expiry, or an incompatible router");
