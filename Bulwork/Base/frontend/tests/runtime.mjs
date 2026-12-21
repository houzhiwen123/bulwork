import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeReserveTokens, decodeWords, previewLocalQuote, readFrontendConfig, readHistorySnapshot, readRuntimeSnapshot, requireLoopbackRpc } from "../runtime.mjs";

const word = (value) => BigInt(value).toString(16).padStart(64, "0");
const blockQuantity = (value) => `0x${BigInt(value).toString(16)}`;
const temp = await mkdtemp(join(tmpdir(), "twofactor-frontend-runtime-"));
const manifestPath = join(temp, "deployment.json");
const localManifestPath = join(temp, "deployment-local.json");
const historyPath = join(temp, "history.json");
const contracts = {
  usdRouter: "0x0000000000000000000000000000000000000010",
  dexStrategy: "0x0000000000000000000000000000000000000011",
  controller: "0x0000000000000000000000000000000000000001",
  perpSr: "0x0000000000000000000000000000000000000002",
  perpJr: "0x0000000000000000000000000000000000000003",
  jrVault: "0x0000000000000000000000000000000000000004",
  srVault: "0x0000000000000000000000000000000000000005",
  usdVault: "0x0000000000000000000000000000000000000006",
  underlyingRouter: "0x0000000000000000000000000000000000000007",
  underlying: "0x0000000000000000000000000000000000000008",
  underlyingOracle: "0x0000000000000000000000000000000000000009",
  usd: "0x000000000000000000000000000000000000000a",
  manager: "0x000000000000000000000000000000000000000b",
  firstBondSr: "0x000000000000000000000000000000000000000c",
  firstBondJr: "0x000000000000000000000000000000000000000d",
  secondBondSr: "0x000000000000000000000000000000000000000e",
  secondBondJr: "0x000000000000000000000000000000000000000f"
};
const keeper = "0x00000000000000000000000000000000000000a1";
const bondID = 0x1234n;
const secondBondID = 0x5678n;
const bondCreatedTopic = "0xfac2dd8c87748a58b4fff414cd12defff6d76fc0dfca0af352480a0c5a8190c9";
const headHash = `0x${"ab".repeat(32)}`;
const longCursorHash = `0x${"cd".repeat(32)}`;
const longHeadHash = `0x${"ef".repeat(32)}`;
const reorgHeadHash = `0x${"12".repeat(32)}`;
const reserveResult = `0x${word(32)}${word(100_000_000)}${word(64)}${word(1)}${word(BigInt(contracts.srVault))}${word(50_000_000)}`;
const trancheDataResult = (isSenior, id = bondID, senior = contracts.firstBondSr, junior = contracts.firstBondJr) => `0x${[
  1_000n,
  isSenior ? 600n : 400n,
  1_000n,
  isSenior ? 0n : 2_000_000_000_000_000_000n,
  82_000n * 10n ** 18n,
  1n,
  0n,
  600_000_000_000_000_000n,
  isSenior ? 600_000_000_000_000_000n : 400_000_000_000_000_000n,
  id,
  isSenior ? 1n : 0n,
  BigInt(isSenior ? senior : junior),
  BigInt(isSenior ? junior : senior),
  BigInt(contracts.manager)
].map(word).join("")}`;
const secondBondLog = {
  address: contracts.manager,
  topics: [bondCreatedTopic, `0x${word(secondBondID)}`],
  data: `0x${[
    BigInt(contracts.underlying),
    600_000_000_000_000_000n,
    1_900_000_000n,
    BigInt(contracts.secondBondSr),
    BigInt(contracts.secondBondJr),
    82_000n * 10n ** 18n
  ].map(word).join("")}`,
  blockNumber: "0x6e",
  transactionIndex: "0x1",
  logIndex: "0x2",
  removed: false
};
const calldataWord = (data, index) => BigInt(`0x${data.slice(10 + index * 64, 10 + (index + 1) * 64)}`);
const revert = (selector) => ({ code: 3, message: "execution reverted", data: selector });

await writeFile(manifestPath, JSON.stringify({
  schemaVersion: 2,
  classification: "LOCAL-CLEANROOM/BNB-DESIGN",
  chainId: 8453,
  blockNumber: 100,
  rpcUrl: "http://127.0.0.1:8545",
  roles: { admin: keeper, keeper },
  preview: { classification: "SYNTHETIC-LOCAL", quoteActor: keeper, persistentTransactionsDisabled: true },
  contracts
}));
await writeFile(localManifestPath, JSON.stringify({
  schemaVersion: 2,
  classification: "LOCAL-CLEANROOM/RESEARCH-DEVNET",
  chainId: 31337,
  blockNumber: 100,
  rpcUrl: "http://127.0.0.1:8546",
  roles: { admin: keeper, keeper },
  preview: { classification: "SYNTHETIC-LOCAL", quoteActor: keeper, persistentTransactionsDisabled: true },
  contracts
}));
await writeFile(historyPath, JSON.stringify({
  schemaVersion: 1,
  classification: "LOCAL-CLEANROOM/HISTORY-FIXTURE",
  asOfTimestamp: "200",
  events: ["100", "200"].map((blockTimestamp, index) => ({
    blockTimestamp,
    subDR: "1000000000000000000",
    vmDR: "1000000000000000000",
    perpJrVM: String(1_330_000_000_000_000_000n + BigInt(index)),
    perpSrReserveValue: "100000000",
    perpJrReserveValue: "300000000",
    perpSrPrice: String(10_000_000_000_000n + BigInt(index)),
    perpJrPrice: "10000000000000",
    underlyingPrice: "82000000000000000000000",
    rebalanceValue: "25000",
    isPerpSrPayer: false
  }))
}));

const fetchImpl = async (_url, options) => {
  const request = JSON.parse(options.body);
  let result;
  let error;
  if (request.method === "eth_chainId") result = "0x2105";
  if (request.method === "eth_blockNumber") result = "0x7b";
  if (request.method === "eth_getBlockByNumber") {
    assert.equal(request.params[0], "0x7b");
    assert.equal(request.params[1], false);
    result = { number: "0x7b", hash: headHash };
  }
  if (request.method === "eth_getLogs") {
    assert.deepEqual(request.params[0], {
      address: contracts.manager,
      fromBlock: "0x65",
      toBlock: "0x7b",
      topics: [bondCreatedTopic]
    });
    result = [secondBondLog];
  }
  if (request.method === "eth_call") {
    const { to, data } = request.params[0];
    if (to === contracts.controller && data === "0xf44cd123") result = `0x${word(1_053_565_000_000_000_000n)}${word(1_000_000_000_000_000_000n)}`;
    if (to === contracts.controller && data === "0x917b7b42") result = `0x${word(0)}`;
    if (to === contracts.controller && data === "0x282e21b1") result = `0x${word(0)}`;
    if (to === contracts.controller && data === "0xf1238945") result = `0x${word(123_000_000n)}${word(246_000_000n)}${word(0n)}${word(456_000_000n)}${word(912_000_000n)}${word(1_333_333_333_333_333_333n)}${word(224n)}${word(288n)}`;
    if (to === contracts.underlyingOracle && data === "0x27c17194") result = `0x${word(82_000n * 10n ** 18n)}`;
    if (to === contracts.firstBondSr && data === "0x73d4a13a") result = trancheDataResult(true);
    if (to === contracts.firstBondJr && data === "0x73d4a13a") result = trancheDataResult(false);
    if (to === contracts.secondBondSr && data === "0x73d4a13a") {
      result = trancheDataResult(true, secondBondID, contracts.secondBondSr, contracts.secondBondJr);
    }
    if (to === contracts.secondBondJr && data === "0x73d4a13a") {
      result = trancheDataResult(false, secondBondID, contracts.secondBondSr, contracts.secondBondJr);
    }
    if (to === contracts.manager && data.startsWith("0x065dad8f")) {
      result = `0x${word(calldataWord(data, 0) === secondBondID ? 1_900_000_000n : 1_800_000_000n)}`;
    }
    if (to === contracts.manager && (data.startsWith("0x11220719") || data.startsWith("0x1e917fba"))) {
      result = `0x${word(1)}`;
    }
    if (to === contracts.perpSr && data === "0x18160ddd") result = `0x${word(123_000_000n)}`;
    if (to === contracts.perpJr && data === "0x18160ddd") result = `0x${word(456_000_000n)}`;
    if ((to === contracts.perpSr || to === contracts.perpJr) && data === "0x75172a8b") result = reserveResult;
    if ([contracts.jrVault, contracts.srVault, contracts.usdVault].includes(to) && data === "0x97b3fcaa") result = `0x${word(800_000_000n)}`;
    if ([contracts.jrVault, contracts.srVault, contracts.usdVault].includes(to) && data === "0x18160ddd") result = `0x${word(700_000_000n)}`;
    if ([contracts.jrVault, contracts.srVault, contracts.usdVault].includes(to) && data === "0x5c975abb") result = `0x${word(0)}`;
    if ([contracts.jrVault, contracts.srVault, contracts.usdVault].includes(to) && data === "0xaced1661") result = `0x${word(BigInt(keeper))}`;
    if ([contracts.jrVault, contracts.srVault, contracts.usdVault].includes(to) && data.startsWith("0x33bce7f7")) {
      const underlyingMax = calldataWord(data, 0);
      const perpMax = calldataWord(data, 1);
      const used = underlyingMax < perpMax ? underlyingMax : perpMax;
      result = `0x${word(used * 9n)}${word(used)}${word(used)}`;
    }
    if ([contracts.jrVault, contracts.srVault, contracts.usdVault].includes(to) && data.startsWith("0xef98f884")) {
      result = `0x${word(300n)}${word(400n)}`;
    }
    if (to === contracts.usdVault && data.startsWith("0x4369b4a8")) result = `0x${word(300n)}${word(400n)}${word(17n)}`;
    if (to === contracts.controller && data.startsWith("0x00a9fae0")) {
      const senior = calldataWord(data, 0) > 0n;
      const selectedOutput = senior ? 500n : 600n;
      const minOut = calldataWord(data, senior ? 2 : 3);
      if (minOut > selectedOutput) error = revert("0xbc3944e7");
      else result = `0x${word(500n)}${word(600n)}${word(1n)}${word(2n)}${word(3n)}${word(4n)}`;
    }
    if (to === contracts.controller && data.startsWith("0x6366884c")) {
      if (calldataWord(data, 2) > 700n) error = revert("0xbc3944e7");
      else result = `0x${word(700n)}${word(1n)}${word(2n)}${word(3n)}${word(4n)}`;
    }
    if (to === contracts.usdRouter && data.startsWith("0xce999bb0")) {
      const args = data.slice(10).match(/.{64}/g);
      assert.equal(BigInt("0x" + args[0]), BigInt(contracts.usdVault));
      assert.equal(BigInt("0x" + args[1]), BigInt(contracts.dexStrategy));
      assert.equal(BigInt("0x" + args[4]), 1n);
      assert.equal(BigInt("0x" + args[5]), 1n);
      if (BigInt("0x" + args[3]) > 800n) error = { code: 3, data: "0x850c6f76" };
      else result = "0x" + word(800n);
    }
    if (to === contracts.underlyingRouter && (data.startsWith("0x13297e55") || data.startsWith("0x62c73c62"))) {
      if (calldataWord(data, 2) > 800n) error = revert("0x850c6f76");
      else result = `0x${word(800n)}`;
    }
    if ([contracts.underlying, contracts.usd, contracts.perpSr, contracts.perpJr].includes(to) && data.startsWith("0x70a08231")) {
      result = `0x${word(150n)}`;
    }
  }
  return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, ...(error ? { error } : { result }) }) };
};

try {
  assert.deepEqual(decodeWords(`0x${word(1)}${word(2)}`), [1n, 2n]);
  assert.deepEqual(decodeReserveTokens(reserveResult), {
    underlyingBal: "100000000",
    tranches: [{ token: contracts.srVault, balance: "50000000" }]
  });
  assert.throws(() => requireLoopbackRpc("https://mainnet.base.org"), /loopback/);

  const previewConfig = await readFrontendConfig({ manifestPath });
  assert.equal(previewConfig.transactionMode, "preview");
  assert.equal(previewConfig.products.junior.vault, contracts.jrVault);
  assert.equal(previewConfig.products.usd.vault, contracts.usdVault);
  assert.equal(previewConfig.contracts.usd, contracts.usd);
  assert.equal(previewConfig.contracts.underlyingRouter, contracts.underlyingRouter);
  assert.equal(previewConfig.contracts.manager, contracts.manager);
  assert.equal(previewConfig.deploymentId, `${contracts.controller.toLowerCase()}-block-100`);
  assert.deepEqual(previewConfig.walletConnect, {
    enabled: false,
    configured: false,
    projectId: null,
    status: "DISABLED",
    provider: "@walletconnect/universal-provider",
    version: "2.26.1",
    license: "WalletConnect Community License"
  });
  assert.deepEqual(previewConfig.fixedTermBonds, [{ senior: contracts.firstBondSr, junior: contracts.firstBondJr, inventoryIndex: 0 }]);
  const transactionConfig = await readFrontendConfig({ manifestPath, transactionMode: "enabled" });
  assert.equal(transactionConfig.transactionMode, "enabled");
  assert.equal(transactionConfig.chainId, 8453);
  assert.equal(transactionConfig.walletChain.name, "Base");
  const localConfig = await readFrontendConfig({
    manifestPath: localManifestPath,
    transactionMode: "enabled",
    walletConnectMode: "enabled",
    walletConnectProjectId: "project-id"
  });
  assert.equal(localConfig.chainId, 31337);
  assert.equal(localConfig.chainHex, "0x7a69");
  assert.equal(localConfig.walletChain.name, "Factor Cleanroom Local");
  assert.deepEqual(localConfig.walletChain.rpcUrls, ["http://127.0.0.1:8546/"]);
  assert.equal(localConfig.walletConnect.enabled, false);
  assert.equal(localConfig.walletConnect.status, "UNSUPPORTED_LOCAL_CHAIN");
  const walletConnectConfig = await readFrontendConfig({
    manifestPath,
    transactionMode: "enabled",
    walletConnectMode: "enabled",
    walletConnectProjectId: " project-id "
  });
  assert.equal(walletConnectConfig.walletConnect.enabled, true);
  assert.equal(walletConnectConfig.walletConnect.projectId, "project-id");
  const missingWalletConnectProject = await readFrontendConfig({ manifestPath, walletConnectMode: "enabled" });
  assert.equal(missingWalletConnectProject.walletConnect.enabled, false);
  assert.equal(missingWalletConnectProject.walletConnect.status, "PROJECT_ID_MISSING");

  const history = await readHistorySnapshot({ historyPath });
  assert.equal(history.connected, true);
  assert.equal(history.events.length, 2);
  assert.equal(history.asOfTimestamp, "200");
  assert.deepEqual(await readHistorySnapshot(), { connected: false, classification: "LOCAL-CLEANROOM", reason: "HISTORY_NOT_CONFIGURED" });
  await writeFile(historyPath, JSON.stringify({
    schemaVersion: 1,
    classification: "TARGET-PUBLIC/NOT-LOCAL-CLEANROOM",
    events: history.events
  }));
  await assert.rejects(readHistorySnapshot({ historyPath }), /refusing history not classified LOCAL-CLEANROOM/);

  let storedCheckpoint;
  const snapshot = await readRuntimeSnapshot({
    manifestPath,
    fetchImpl: (url, options) => {
      const request = JSON.parse(options.body);
      if (request.method === "eth_call") assert.equal(request.params[1], "0x7b", "all reads use the advertised block");
      return fetchImpl(url, options);
    },
    persistInventoryCheckpoint: async (checkpoint) => { storedCheckpoint = checkpoint; }
  });
  assert.equal(snapshot.connected, true);
  assert.equal(snapshot.chainId, 8453);
  assert.equal(snapshot.blockNumber, 123);
  assert.equal(snapshot.blockHash, headHash);
  assert.equal(snapshot.state.subDrWad, "1053565000000000000");
  assert.equal(snapshot.state.vmDrWad, "1000000000000000000");
  assert.equal(snapshot.state.userOpsPaused, false);
  assert.equal(snapshot.state.systemOpsPaused, false);
  assert.equal(snapshot.state.srTotalSupply, "123000000");
  assert.equal(snapshot.state.jrTotalSupply, "456000000");
  assert.equal(snapshot.state.srReserveValue, "246000000");
  assert.equal(snapshot.state.jrReserveValue, "912000000");
  assert.equal(snapshot.state.underlyingPriceWad, "82000000000000000000000");
  assert.equal(snapshot.reserves.senior.underlyingBal, "100000000");
  assert.equal(snapshot.vaults.junior.tvl, "800000000");
  assert.equal(snapshot.vaults.usd.keeper, null);
  assert.equal(snapshot.vaults.usd.paused, null);
  assert.equal(snapshot.fixedTermBonds.length, 2);
  assert.equal(snapshot.fixedTermBonds[0].bondID, `0x${word(bondID)}`);
  assert.equal(snapshot.fixedTermBonds[0].maturityDate, "1800000000");
  assert.equal(snapshot.fixedTermBonds[0].source, "MANIFEST_SEED");
  assert.equal(snapshot.fixedTermBonds[0].senior.trancheClaim, "600");
  assert.equal(snapshot.fixedTermBonds[0].junior.trancheClaim, "400");
  assert.equal(snapshot.fixedTermBonds[1].bondID, `0x${word(secondBondID)}`);
  assert.equal(snapshot.fixedTermBonds[1].maturityDate, "1900000000");
  assert.equal(snapshot.fixedTermBonds[1].source, "BOND_CREATED_LOG");
  assert.equal(snapshot.fixedTermBonds[1].observedBlockNumber, 110);
  assert.deepEqual(snapshot.fixedTermInventory, {
    classification: "LOCAL-CLEANROOM/EVENT-BACKED",
    fromBlock: 101,
    toBlock: 123,
    scanFromBlock: 101,
    scannedBlocks: 23,
    logPageBlocks: 5000,
    checkpointStatus: "COLD_START",
    checkpointCursorBlock: 123,
    manifestSeeds: 1,
    eventCandidates: 1,
    verifiedBonds: 2
  });
  assert.equal(storedCheckpoint.cursor.blockNumber, 123);
  assert.equal(storedCheckpoint.cursor.blockHash, headHash);
  assert.equal(storedCheckpoint.candidates.length, 1);

  let resumedLogCalls = 0;
  const resumedFetch = async (url, options) => {
    const request = JSON.parse(options.body);
    if (request.method === "eth_getLogs") {
      resumedLogCalls += 1;
      throw new Error("a current checkpoint must not rescan logs");
    }
    return fetchImpl(url, options);
  };
  const resumedSnapshot = await readRuntimeSnapshot({
    manifestPath,
    fetchImpl: resumedFetch,
    inventoryCheckpoint: storedCheckpoint,
    inventoryCheckpointLoadStatus: "LOADED"
  });
  assert.equal(resumedLogCalls, 0);
  assert.equal(resumedSnapshot.fixedTermBonds.length, 2);
  assert.equal(resumedSnapshot.fixedTermInventory.checkpointStatus, "RESUMED");
  assert.equal(resumedSnapshot.fixedTermInventory.scannedBlocks, 0);

  const longCursorBlock = 300_000;
  const longHeadBlock = 300_010;
  let longScanRange;
  const longFetch = async (url, options) => {
    const request = JSON.parse(options.body);
    if (request.method === "eth_blockNumber") {
      return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result: blockQuantity(longHeadBlock) }) };
    }
    if (request.method === "eth_getBlockByNumber") {
      const number = request.params[0] === blockQuantity(longCursorBlock) ? longCursorBlock : longHeadBlock;
      const hash = number === longCursorBlock ? longCursorHash : longHeadHash;
      return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result: { number: blockQuantity(number), hash } }) };
    }
    if (request.method === "eth_getLogs") {
      longScanRange = request.params[0];
      return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result: [] }) };
    }
    return fetchImpl(url, options);
  };
  const longCheckpoint = {
    ...storedCheckpoint,
    cursor: { blockNumber: longCursorBlock, blockHash: longCursorHash }
  };
  const longSnapshot = await readRuntimeSnapshot({
    manifestPath,
    fetchImpl: longFetch,
    inventoryCheckpoint: longCheckpoint,
    inventoryCheckpointLoadStatus: "LOADED"
  });
  assert.deepEqual(longScanRange, {
    address: contracts.manager,
    fromBlock: blockQuantity(longCursorBlock + 1),
    toBlock: blockQuantity(longHeadBlock),
    topics: [bondCreatedTopic]
  });
  assert.equal(longSnapshot.fixedTermInventory.checkpointStatus, "RESUMED");
  assert.equal(longSnapshot.fixedTermInventory.scannedBlocks, 10);
  assert.equal(longSnapshot.fixedTermBonds.length, 2);

  const reorgFetch = async (url, options) => {
    const request = JSON.parse(options.body);
    if (request.method === "eth_getBlockByNumber") {
      return { ok: true, status: 200, json: async () => ({
        jsonrpc: "2.0",
        id: 1,
        result: { number: "0x7b", hash: reorgHeadHash }
      }) };
    }
    return fetchImpl(url, options);
  };
  const reorgSnapshot = await readRuntimeSnapshot({
    manifestPath,
    fetchImpl: reorgFetch,
    inventoryCheckpoint: storedCheckpoint,
    inventoryCheckpointLoadStatus: "LOADED"
  });
  assert.equal(reorgSnapshot.fixedTermInventory.checkpointStatus, "REORG_REBUILT");
  assert.equal(reorgSnapshot.fixedTermInventory.scanFromBlock, 101);
  assert.equal(reorgSnapshot.fixedTermBonds.length, 2);

  const bindingSnapshot = await readRuntimeSnapshot({
    manifestPath,
    fetchImpl,
    inventoryCheckpoint: { ...storedCheckpoint, manager: contracts.controller },
    inventoryCheckpointLoadStatus: "LOADED"
  });
  assert.equal(bindingSnapshot.fixedTermInventory.checkpointStatus, "BINDING_MISMATCH_REBUILT");
  assert.equal(bindingSnapshot.fixedTermBonds.length, 2);

  const wrongChainSnapshot = await readRuntimeSnapshot({
    manifestPath,
    fetchImpl,
    inventoryCheckpoint: { ...storedCheckpoint, chainId: 31337 },
    inventoryCheckpointLoadStatus: "LOADED"
  });
  assert.equal(wrongChainSnapshot.fixedTermInventory.checkpointStatus, "BINDING_MISMATCH_REBUILT");
  assert.equal(wrongChainSnapshot.fixedTermInventory.scanFromBlock, 101);
  assert.equal(wrongChainSnapshot.fixedTermBonds.length, 2);

  const corruptSnapshot = await readRuntimeSnapshot({
    manifestPath,
    fetchImpl,
    inventoryCheckpoint: null,
    inventoryCheckpointLoadStatus: "CORRUPT"
  });
  assert.equal(corruptSnapshot.fixedTermInventory.checkpointStatus, "CORRUPT_REBUILT");
  assert.equal(corruptSnapshot.fixedTermInventory.scanFromBlock, 101);
  assert.equal(corruptSnapshot.fixedTermBonds.length, 2);
  const withInventoryLogs = (logs) => async (url, options) => {
    const request = JSON.parse(options.body);
    if (request.method !== "eth_getLogs") return fetchImpl(url, options);
    return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result: logs }) };
  };
  const oversizedCandidateSet = Array.from({ length: 4_097 }, (_, index) => ({
    ...secondBondLog,
    topics: [bondCreatedTopic, `0x${word(BigInt(index + 1))}`],
    logIndex: blockQuantity(index)
  }));
  await assert.rejects(
    readRuntimeSnapshot({ manifestPath, fetchImpl: withInventoryLogs(oversizedCandidateSet) }),
    /candidate limit exceeded/
  );
  const removedSnapshot = await readRuntimeSnapshot({
    manifestPath,
    fetchImpl: withInventoryLogs([{ ...secondBondLog, removed: true }])
  });
  assert.equal(removedSnapshot.fixedTermBonds.length, 1);
  assert.equal(removedSnapshot.fixedTermInventory.eventCandidates, 0);
  const duplicateSeedLog = {
    ...secondBondLog,
    topics: [bondCreatedTopic, `0x${word(bondID)}`],
    data: `0x${[
      BigInt(contracts.underlying),
      600_000_000_000_000_000n,
      1_800_000_000n,
      BigInt(contracts.firstBondSr),
      BigInt(contracts.firstBondJr),
      82_000n * 10n ** 18n
    ].map(word).join("")}`
  };
  const duplicateSnapshot = await readRuntimeSnapshot({
    manifestPath,
    fetchImpl: withInventoryLogs([duplicateSeedLog])
  });
  assert.equal(duplicateSnapshot.fixedTermBonds.length, 1);
  assert.equal(duplicateSnapshot.fixedTermInventory.eventCandidates, 1);
  await assert.rejects(
    readRuntimeSnapshot({
      manifestPath,
      fetchImpl: withInventoryLogs([{ ...secondBondLog, address: contracts.controller }])
    }),
    /wrong manager/
  );
  assert.equal(snapshot.keeperTasks.length, 7);
  assert.equal(snapshot.keeperTasks[0].status, "EXECUTABLE");

  const vaultMint = await previewLocalQuote({
    manifestPath,
    fetchImpl,
    request: { product: "junior", path: "vault", operation: "mint", amount: "100" }
  });
  assert.equal(vaultMint.fields.notesOut, "900");
  assert.equal(vaultMint.fields.perpIn, "100");
  assert.equal(vaultMint.calldata.slice(0, 10), "0x33bce7f7");
  assert.equal(vaultMint.simulation.status, "VIEW");
  assert.equal(vaultMint.limits.perpUnlimited, true);
  assert.equal(vaultMint.limits.limitingLeg, "UNDERLYING");
  assert.equal(vaultMint.availability.status, "SUFFICIENT");

  const seniorVaultPairMint = await previewLocalQuote({
    manifestPath,
    fetchImpl,
    request: { product: "senior", path: "vault", operation: "mint", amount: "100", perpAmount: "250" }
  });
  assert.equal(seniorVaultPairMint.target, contracts.srVault);
  assert.equal(seniorVaultPairMint.fields.notesOut, "900");
  assert.equal(seniorVaultPairMint.limits.underlyingMax, "100");
  assert.equal(seniorVaultPairMint.limits.perpMax, "250");
  assert.equal(seniorVaultPairMint.limits.perpUnlimited, false);
  assert.equal(seniorVaultPairMint.limits.limitingLeg, "UNDERLYING");
  assert.equal(seniorVaultPairMint.calldata, `0x33bce7f7${word(100n)}${word(250n)}`);

  const usdKeeperRedeem = await previewLocalQuote({
    manifestPath,
    fetchImpl,
    request: { product: "usd", path: "vault", operation: "redeem", amount: "100" }
  });
  assert.equal(usdKeeperRedeem.target, contracts.usdVault);
  assert.equal(usdKeeperRedeem.fields.underlyingOut, "300");
  assert.equal(usdKeeperRedeem.fields.perpOut, "400");
  assert.equal(usdKeeperRedeem.fields.btcOut, "17");
  assert.equal(usdKeeperRedeem.calldata.slice(0, 10), "0x4369b4a8");

  const seniorVaultExactMint = await previewLocalQuote({
    manifestPath,
    fetchImpl,
    request: { product: "senior", path: "vault", operation: "mint", amount: "100", perpAmount: "100" }
  });
  assert.equal(seniorVaultExactMint.limits.limitingLeg, "BOTH");
  assert.equal(seniorVaultExactMint.fields.notesOut, "900");

  const juniorVaultPerpLimitedMint = await previewLocalQuote({
    manifestPath,
    fetchImpl,
    request: { product: "junior", path: "vault", operation: "mint", amount: "250", perpAmount: "100" }
  });
  assert.equal(juniorVaultPerpLimitedMint.limits.limitingLeg, "PERP");
  assert.equal(juniorVaultPerpLimitedMint.fields.underlyingIn, "100");
  assert.equal(juniorVaultPerpLimitedMint.fields.perpIn, "100");

  for (const request of [
    { product: "junior", path: "vault", operation: "mint", amount: "0", perpAmount: "0" },
    { product: "junior", path: "vault", operation: "mint", amount: "0", perpAmount: "100" },
    { product: "senior", path: "vault", operation: "mint", amount: "100", perpAmount: "0" }
  ]) {
    const zeroQuote = await previewLocalQuote({ manifestPath, fetchImpl, request });
    assert.equal(zeroQuote.limits.limitingLeg, "ZERO");
    assert.deepEqual(zeroQuote.fields, { notesOut: "0", underlyingIn: "0", perpIn: "0" });
  }

  const insufficientPair = await previewLocalQuote({
    manifestPath,
    fetchImpl,
    request: { product: "senior", path: "vault", operation: "mint", amount: "200", perpAmount: "200" }
  });
  assert.equal(insufficientPair.availability.status, "INSUFFICIENT_BOTH");
  assert.equal(insufficientPair.availability.classification, "SYNTHETIC-LOCAL");

  await assert.rejects(
    previewLocalQuote({
      manifestPath,
      fetchImpl,
      request: { product: "senior", path: "direct", operation: "mint", amount: "0" }
    }),
    /must be positive/
  );

  const seniorVaultRedeem = await previewLocalQuote({
    manifestPath,
    fetchImpl,
    request: { product: "senior", path: "vault", operation: "redeem", amount: "100" }
  });
  assert.equal(seniorVaultRedeem.fields.underlyingOut, "300");
  assert.equal(seniorVaultRedeem.fields.perpOut, "400");
  assert.equal(seniorVaultRedeem.target, contracts.srVault);

  const seniorDirectMint = await previewLocalQuote({
    manifestPath,
    fetchImpl,
    request: { product: "senior", path: "direct", operation: "mint", amount: "100" }
  });
  assert.equal(seniorDirectMint.fields.srOut, "500");
  assert.equal(seniorDirectMint.boundary.exact.status, "SUCCESS");
  assert.equal(seniorDirectMint.boundary.plusOne.status, "REVERT");
  assert.equal(seniorDirectMint.boundary.plusOne.selector, "0xbc3944e7");

  const directRedeem = await previewLocalQuote({
    manifestPath,
    fetchImpl,
    request: { product: "senior", path: "direct", operation: "redeem", amount: "100" }
  });
  assert.equal(directRedeem.fields.underlyingOut, "700");
  assert.equal(directRedeem.calldata.slice(0, 10), "0x6366884c");
  assert.equal(directRedeem.simulation.status, "SUCCESS");
  assert.equal(directRedeem.classification, "SYNTHETIC-LOCAL ETH_CALL");
  assert.equal(directRedeem.boundary.minOut, "700");
  assert.equal(directRedeem.boundary.exact.status, "SUCCESS");
  assert.equal(directRedeem.boundary.plusOne.status, "REVERT");

  const routerMint = await previewLocalQuote({
    manifestPath,
    fetchImpl,
    request: { product: "junior", path: "router", operation: "mint", amount: "100" }
  });
  assert.equal(routerMint.fields.notesOut, "800");
  assert.equal(routerMint.target, contracts.underlyingRouter);
  assert.equal(routerMint.calldata.slice(0, 10), "0x13297e55");
  assert.equal(routerMint.boundary.minOut, "800");
  assert.equal(routerMint.boundary.plusOne.status, "REVERT");

  const usdKeeperDeposit = await previewLocalQuote({
    manifestPath, fetchImpl, request: { product: "usd", path: "router", operation: "mint", amount: "1000000" }
  });
  assert.equal(usdKeeperDeposit.target, contracts.usdRouter);
  assert.equal(usdKeeperDeposit.fields.notesOut, "800");
  assert.equal(usdKeeperDeposit.boundary.exact.status, "SUCCESS");
  assert.equal(usdKeeperDeposit.boundary.plusOne.status, "REVERT");

  const seniorRouterMint = await previewLocalQuote({
    manifestPath,
    fetchImpl,
    request: { product: "senior", path: "router", operation: "mint", amount: "100" }
  });
  assert.equal(seniorRouterMint.fields.notesOut, "800");
  assert.equal(`0x${seniorRouterMint.calldata.slice(10, 74).slice(-40)}`.toLowerCase(), contracts.srVault.toLowerCase());
  assert.equal(seniorRouterMint.boundary.plusOne.selector, "0x850c6f76");

  const seniorRouterRedeem = await previewLocalQuote({
    manifestPath,
    fetchImpl,
    request: { product: "senior", path: "router", operation: "redeem", amount: "100" }
  });
  assert.equal(seniorRouterRedeem.fields.underlyingOut, "800");
  assert.equal(seniorRouterRedeem.calldata.slice(0, 10), "0x62c73c62");
  assert.equal(seniorRouterRedeem.boundary.exact.status, "SUCCESS");
  assert.equal(seniorRouterRedeem.boundary.plusOne.status, "REVERT");

  const missing = await readRuntimeSnapshot({ manifestPath: join(temp, "missing.json"), fetchImpl });
  assert.equal(missing.connected, false);
  assert.equal(missing.reason, "DEPLOYMENT_MANIFEST_NOT_FOUND");
} finally {
  await rm(temp, { recursive: true, force: true });
}

console.log("frontend runtime checks: ok");
