import assert from "node:assert/strict";
import { READ_SELECTORS } from "../runtime.mjs";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  TX_SELECTORS,
  buildExecutionPlan,
  createWalletClient,
  encodeAddressWord,
  encodeCall,
  encodeUintWord
} from "../src/wallet.js";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const repositoryRoot = resolve(frontendRoot, "..");
const manifestPath = resolve(
  process.env.FRONTEND_DEPLOYMENT_MANIFEST || resolve(repositoryRoot, ".keeper/research-devnet/deployment.json")
);
const rpcUrl = process.env.FRONTEND_RPC_URL || "http://127.0.0.1:8545";
const expectedChainId = Number(process.env.FRONTEND_EXPECTED_CHAIN_ID || 8453);
const evidenceDir = resolve(process.env.FRONTEND_EVIDENCE_DIR || resolve(frontendRoot, "fixtures"));
const reportPath = resolve(evidenceDir, "local-direct-vault-wallet-matrix.json");
const normalizeAddress = (value) => String(value).toLowerCase();
const addressWord = (value) => normalizeAddress(value).slice(2).padStart(64, "0");
const balanceOfData = (account) => `${TX_SELECTORS.balanceOf}${addressWord(account)}`;
const allowanceData = (owner, spender) => `${TX_SELECTORS.allowance}${addressWord(owner)}${addressWord(spender)}`;

if (!existsSync(manifestPath)) throw new Error(`deployment manifest not found: ${manifestPath}`);
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
assert(String(manifest.classification || "").includes("LOCAL-CLEANROOM"));
assert.equal(manifest.chainId, expectedChainId);
const account = manifest.roles.admin;
const contracts = manifest.contracts;
const config = {
  transactionMode: "enabled",
  chainId: manifest.chainId,
  contracts,
  products: {
    junior: { vault: contracts.jrVault, perp: contracts.perpJr },
    senior: { vault: contracts.srVault, perp: contracts.perpSr },
    usd: { vault: contracts.usdVault, perp: contracts.perpSr }
  }
};

async function rpc(method, params = []) {
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  });
  if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
  const payload = await response.json();
  if (payload.error) {
    const error = new Error(payload.error.message || `RPC ${method} failed`);
    error.code = payload.error.code;
    error.data = payload.error.data;
    throw error;
  }
  return payload.result;
}

function decodeWords(value) {
  if (typeof value !== "string" || !value.startsWith("0x") || (value.length - 2) % 64 !== 0) {
    throw new Error("invalid ABI word response");
  }
  const words = [];
  for (let offset = 2; offset < value.length; offset += 64) {
    words.push(BigInt(`0x${value.slice(offset, offset + 64)}`));
  }
  return words;
}

function revertSelector(value) {
  const queue = [value];
  while (queue.length) {
    const item = queue.shift();
    if (typeof item === "string") {
      const matches = [...item.matchAll(/0x[0-9a-fA-F]{8,}/g)];
      if (matches.length) return matches.at(-1)[0].slice(0, 10).toLowerCase();
    } else if (item && typeof item === "object") {
      queue.push(...Object.values(item));
    }
  }
  return null;
}

const serialize = (value) => {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(serialize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, serialize(item)]));
  }
  return value;
};

async function tokenBalance(token, owner = account) {
  return BigInt(await rpc("eth_call", [{ to: token, data: balanceOfData(owner) }, "latest"]));
}

async function allowance(token, spender) {
  return BigInt(await rpc("eth_call", [{ to: token, data: allowanceData(account, spender) }, "latest"]));
}

async function balances(product) {
  const selected = config.products[product];
  return {
    underlying: await tokenBalance(contracts.underlying),
    perp: await tokenBalance(selected.perp),
    notes: await tokenBalance(selected.vault)
  };
}

const sentTransactions = [];
const provider = {
  async request({ method, params = [] }) {
    if (method === "eth_accounts" || method === "eth_requestAccounts") return [account];
    if (method === "wallet_switchEthereumChain" || method === "wallet_addEthereumChain") return null;
    const result = await rpc(method, params);
    if (method === "eth_sendTransaction") {
      sentTransactions.push({ hash: result, transaction: params[0] });
      await rpc("evm_mine");
    }
    return result;
  },
  on() {},
  removeListener() {}
};
const wallet = createWalletClient(provider);

async function execute(plan) {
  const updates = [];
  const result = await wallet.executePlan(plan, account, (update) => updates.push({
    phase: update.phase,
    status: update.record?.status ?? null,
    hash: update.hash ?? null
  }));
  assert.equal(result.receipt.status, "1");
  assert(updates.some(({ phase }) => phase === "confirmed"));
  return { hash: result.hash, updates };
}

async function approveExact(token, spender, amount) {
  const transaction = {
    from: account,
    to: token,
    data: encodeCall(TX_SELECTORS.approve, [encodeAddressWord(spender), encodeUintWord(amount)]),
    value: "0x0"
  };
  const hash = await provider.request({ method: "eth_sendTransaction", params: [transaction] });
  const receipt = await rpc("eth_getTransactionReceipt", [hash]);
  assert.equal(receipt?.status, "0x1");
  return hash;
}

async function rawRevertSelector(transaction) {
  try {
    await rpc("eth_call", [{ from: account, ...transaction }, "latest"]);
    return null;
  } catch (error) {
    return revertSelector(error.data ?? error);
  }
}

function directQuote(product, operation, output, fees) {
  return {
    product,
    path: "direct",
    operation,
    fields: operation === "mint"
      ? { srOut: product === "senior" ? String(output) : "0", jrOut: product === "junior" ? String(output) : "0" }
      : { underlyingOut: String(output), ...fees }
  };
}

async function vaultQuote(product,operation,amount,perpMax) {
  const mint = operation === "mint";
  const data = mint
    ? encodeCall(READ_SELECTORS.computeMintAmt,[amount,perpMax].map(encodeUintWord))
    : encodeCall(READ_SELECTORS.computeRedemptionAmts,[encodeUintWord(amount)]);
  const to = config.products[product].vault;
  const block = await rpc("eth_getBlockByNumber",["latest",false]);
  const raw = decodeWords(await rpc("eth_call",[{to,data},block.number]));
  assert.equal(raw.length,mint ? 3 : 2);
  const [a,b,c] = raw.map(String);
  const fields = mint ? {notesOut:a,underlyingIn:b,perpIn:c} : {underlyingOut:a,perpOut:b};
  return { product,path:"vault",operation,amount:String(amount),fields,quoteTimestamp:BigInt(block.timestamp).toString() };
}

async function runDirect(product, amount) {
  const selected = config.products[product];
  const snapshot = await rpc("evm_snapshot");
  try {
    const initial = await balances(product);
    const underlyingAllowanceBefore = await allowance(contracts.underlying, contracts.controller);
    const mintPlan = buildExecutionPlan({
      config,
      product,
      path: "direct",
      operation: "mint",
      amount,
      quote: directQuote(product, "mint", 0n),
      slippageBps: 0
    });
    const mint = await execute(mintPlan);
    const afterMint = await balances(product);
    const perpOut = afterMint.perp - initial.perp;
    assert(perpOut > 0n, `${product} direct mint produced no Perp`);
    assert.equal(initial.underlying - afterMint.underlying, amount);
    const underlyingAllowanceAfterMint = await allowance(contracts.underlying, contracts.controller);
    assert(
      underlyingAllowanceAfterMint <= underlyingAllowanceBefore,
      `${product} direct mint must not increase a pre-existing Controller allowance`
    );

    const approvalHash = await approveExact(selected.perp, contracts.controller, perpOut);
    const previewData = encodeCall(TX_SELECTORS.controllerFlashRedeem, [
      encodeUintWord(product === "senior" ? perpOut : 0n),
      encodeUintWord(product === "junior" ? perpOut : 0n),
      encodeUintWord(0n)
    ]);
    const [expectedUnderlying, srTotalFee, srProtocolFee, jrTotalFee, jrProtocolFee] = decodeWords(await rpc(
      "eth_call", [{ from: account, to: contracts.controller, data: previewData }, "latest"]
    ));
    const fees = { srTotalFee, srProtocolFee, jrTotalFee, jrProtocolFee };
    assert(expectedUnderlying > 0n, `${product} direct redeem preview produced no underlying`);

    const boundaryPlan = buildExecutionPlan({
      config,
      product,
      path: "direct",
      operation: "redeem",
      amount: perpOut,
      quote: directQuote(product, "redeem", expectedUnderlying + 1n, fees),
      slippageBps: 0
    });
    const boundaryBefore = await balances(product);
    const sendsBeforeBoundary = sentTransactions.length;
    const boundarySelector = await rawRevertSelector(boundaryPlan.transaction);
    assert(boundarySelector, `${product} direct boundary must expose a revert selector`);
    let boundaryError;
    try {
      await execute(boundaryPlan);
    } catch (error) {
      boundaryError = error;
    }
    assert(boundaryError, `${product} minOut + 1 must fail`);
    assert.equal(sentTransactions.length, sendsBeforeBoundary, `${product} boundary must fail before broadcast`);
    assert.deepEqual(await balances(product), boundaryBefore, `${product} boundary failure must be atomic`);

    const redeemPlan = buildExecutionPlan({
      config,
      product,
      path: "direct",
      operation: "redeem",
      amount: perpOut,
      quote: directQuote(product, "redeem", expectedUnderlying, fees),
      slippageBps: 0
    });
    const redeem = await execute(redeemPlan);
    const final = await balances(product);
    assert.equal(final.perp, initial.perp, `${product} user Perp balance must round-trip`);
    const perpAllowanceAfterRedeem = await allowance(selected.perp, contracts.controller);
    assert(
      perpAllowanceAfterRedeem <= perpOut,
      `${product} direct redeem must not leave more allowance than the approved redeem amount`
    );
    assert.equal(final.underlying - afterMint.underlying, expectedUnderlying);

    return {
      product,
      amount,
      perpOut,
      expectedUnderlying,
      roundTripCost: initial.underlying - final.underlying,
      mintHash: mint.hash,
      approvalHash,
      redeemHash: redeem.hash,
      boundary: {
        attemptedMinOut: expectedUnderlying + 1n,
        selector: boundarySelector,
        broadcastDelta: 0,
        balancesUnchanged: true
      },
      underlyingAllowance: {
        before: underlyingAllowanceBefore,
        afterMint: underlyingAllowanceAfterMint
      },
      perpAllowanceAfterRedeem,
      balances: { initial, afterMint, final }
    };
  } finally {
    await rpc("evm_revert", [snapshot]);
  }
}

async function runVault(product, underlyingMax, perpMax) {
  const selected = config.products[product];
  const snapshot = await rpc("evm_snapshot");
  try {
    const initial = await balances(product);
    const depositPlan = buildExecutionPlan({
      config,
      product,
      path: "vault",
      operation: "mint",
      amount: underlyingMax,
      quote: await vaultQuote(product, "mint", underlyingMax, perpMax),
      slippageBps: 0
    });
    const deposit = await execute(depositPlan);
    const afterDeposit = await balances(product);
    const notesOut = afterDeposit.notes - initial.notes;
    const underlyingUsed = initial.underlying - afterDeposit.underlying;
    const perpUsed = initial.perp - afterDeposit.perp;
    assert(notesOut > 0n, `${product} vault deposit produced no notes`);
    assert(underlyingUsed > 0n && underlyingUsed <= underlyingMax);
    assert(perpUsed > 0n && perpUsed <= perpMax);

    const boundaryPlan = buildExecutionPlan({
      config,
      product,
      path: "vault",
      operation: "redeem",
      amount: afterDeposit.notes + 1n,
      quote: await vaultQuote(product, "redeem", afterDeposit.notes + 1n),
      slippageBps: 0
    });
    const boundaryBefore = await balances(product);
    const sendsBeforeBoundary = sentTransactions.length;
    const boundarySelector = await rawRevertSelector(boundaryPlan.transaction);
    assert(boundarySelector, `${product} vault boundary must expose a revert selector`);
    let boundaryError;
    try {
      await execute(boundaryPlan);
    } catch (error) {
      boundaryError = error;
    }
    assert(boundaryError, `${product} vault over-redeem must fail`);
    assert.equal(sentTransactions.length, sendsBeforeBoundary);
    assert.deepEqual(await balances(product), boundaryBefore);

    const exitQuote = await vaultQuote(product, "redeem", notesOut);
    const redeemPlan = buildExecutionPlan({
      config,
      product,
      path: "vault",
      operation: "redeem",
      amount: notesOut,
      quote: exitQuote,
      slippageBps: 0
    });
    const redeem = await execute(redeemPlan);
    if (product === "junior") {
      assert.equal(redeemPlan.transaction.data.slice(0,10), TX_SELECTORS.juniorProtected);
      assert.equal(await allowance(selected.vault,contracts.pairRouter),0n);
      assert.equal(await tokenBalance(selected.vault,contracts.pairRouter),0n);
    }
    const final = await balances(product);
    assert.equal(final.underlying-afterDeposit.underlying,BigInt(exitQuote.fields.underlyingOut));
    assert.equal(final.perp-afterDeposit.perp,BigInt(exitQuote.fields.perpOut));
    assert.equal(final.notes, initial.notes, `${product} vault notes must round-trip`);
    assert(final.underlying <= initial.underlying && initial.underlying - final.underlying <= 1n);
    assert(final.perp <= initial.perp && initial.perp - final.perp <= 1n);

    return {
      product,
      inputs: { underlyingMax, perpMax },
      used: { underlying: underlyingUsed, perp: perpUsed },
      notesOut,
      depositHash: deposit.hash,
      redeemHash: redeem.hash,
      remainingAllowance: {
        underlying: await allowance(contracts.underlying, selected.vault),
        perp: await allowance(selected.perp, selected.vault)
      },
      boundary: {
        attemptedNotes: afterDeposit.notes + 1n,
        selector: boundarySelector,
        broadcastDelta: 0,
        balancesUnchanged: true
      },
      roundTripLoss: {
        underlying: initial.underlying - final.underlying,
        perp: initial.perp - final.perp
      },
      balances: { initial, afterDeposit, final }
    };
  } finally {
    await rpc("evm_revert", [snapshot]);
  }
}

const outerSnapshot = await rpc("evm_snapshot");
try {
  const direct = [
    await runDirect("junior", 100_000n),
    await runDirect("senior", 100_000n)
  ];
  const vault = [
    await runVault("junior", 100_000_000n, 100_000_000n),
    await runVault("senior", 100_000_000n, 100_000_000n)
  ];
  const report = serialize({
    schemaVersion: 1,
    classification: "LOCAL-CLEANROOM/BNB-DESIGN/REAL-ANVIL-EXECUTION",
    chainId: manifest.chainId,
    account,
    deployment: { blockNumber: manifest.blockNumber, blockHash: manifest.blockHash },
    direct,
    vault,
    sentTransactions: sentTransactions.map(({ hash, transaction }) => ({
      hash,
      to: transaction.to,
      selector: String(transaction.data || "0x").slice(0, 10)
    }))
  });
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log("local direct/vault wallet matrix: Junior/Senior direct and pair-vault round-trips passed");
} finally {
  await rpc("evm_revert", [outerSnapshot]).catch(() => false);
}
