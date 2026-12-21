import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const frontendRoot = resolve(new URL("..", import.meta.url).pathname);
const outputPath = resolve(frontendRoot, "fixtures/target-natural-portfolio-scan.json");
const apiRoot = "https://api.2factor.finance/2factor/base";
const rpcUrl = "https://api.2factor.finance/rpc/base";
const BALANCE_OF = "0x70a08231";
const PERPS = [
  { kind: "perp", class: "SR", symbol: "cbBTC-SR", token: "0x4be28E7597A928835245a10E9161E0c44687b70b" },
  { kind: "perp", class: "JR", symbol: "cbBTC-JR", token: "0x8cd04668292dC32F519972495C179E4f02C0e8AB" }
];
const candidates = [
  { address: "0xd7dAAA0648d72AFd2470e5B68B3Cf1c9Fd88c92b", source: "target real-holder exit and PairRouter history" },
  { address: "0x5A42a1667D2e9656e364385fB1B982faD805cdCa", source: "underlying single-asset natural holder" },
  { address: "0x11649A794F918508027765f6280c1b396ee59F8f", source: "router/DEX natural holder" },
  { address: "0xf582fC610600836534f59e641c808ab1810866eB", source: "senior vault natural holder" },
  { address: "0x5d13C850F3E8eB925B8aB73155b8d8b610e16E5a", source: "PairRouter natural deposit/redeem" },
  { address: "0x24D02e64D4A2580D570666546aC937aDab2B3e08", source: "PairRouter natural deposit history" },
  { address: "0xba887c8e396F24e0817BE13839850De454aC7e45", source: "public keeper/vault history" }
];

function encodeBalanceOf(account) {
  return `${BALANCE_OF}${account.toLowerCase().slice(2).padStart(64, "0")}`;
}

async function readJson(url) {
  const response = await fetch(url, { headers: { accept: "application/json" } });
  assert.equal(response.ok, true, `HTTP ${response.status} from ${url}`);
  return await response.json();
}

async function rpcBatch(calls) {
  const output = [];
  for (let offset = 0; offset < calls.length; offset += 20) {
    const chunk = calls.slice(offset, offset + 20);
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(chunk.map((call, index) => ({
        jsonrpc: "2.0",
        id: offset + index + 1,
        method: "eth_call",
        params: [{ to: call.token, data: encodeBalanceOf(call.account) }, "latest"]
      })))
    });
    if (!response.ok) throw new Error(`RPC HTTP ${response.status}: ${(await response.text()).slice(0, 500)}`);
    const payload = await response.json();
    const byId = new Map(payload.map((entry) => [entry.id, entry]));
    for (let index = 0; index < chunk.length; index++) {
      const entry = byId.get(offset + index + 1);
      assert(entry && !entry.error && typeof entry.result === "string", `RPC failed for call ${offset + index}`);
      output.push(BigInt(entry.result));
    }
  }
  return output;
}

function trancheRows(bonds) {
  return bonds.flatMap((bond) => [
    {
      kind: "tranche", class: "SR", token: bond.seniorTranche?.id, symbol: bond.seniorTranche?.symbol,
      bondId: bond.id, maturityDate: bond.maturityDate, isMature: bond.isMature,
      supply: bond.srSupply, claim: bond.srClaim, underlyingBalance: bond.underlyingBalance,
      openPrice: bond.openPrice, closePrice: bond.closePrice, srTrancheRatio: bond.srTrancheRatio
    },
    {
      kind: "tranche", class: "JR", token: bond.juniorTranche?.id, symbol: bond.juniorTranche?.symbol,
      bondId: bond.id, maturityDate: bond.maturityDate, isMature: bond.isMature,
      supply: bond.jrSupply, claim: bond.jrClaim, underlyingBalance: bond.underlyingBalance,
      openPrice: bond.openPrice, closePrice: bond.closePrice, srTrancheRatio: bond.srTrancheRatio
    }
  ]).filter((entry) => /^0x[0-9a-f]{40}$/i.test(entry.token || ""));
}

const [current, older] = await Promise.all([
  readJson(`${apiRoot}/bonds`),
  readJson(`${apiRoot}/bonds-older`)
]);
const bonds = [...(current.data?.bonds || []), ...(older.data?.bonds || [])];
const tokenMap = new Map([...PERPS, ...trancheRows(bonds)].map((entry) => [entry.token.toLowerCase(), entry]));
const tokens = [...tokenMap.values()];
const calls = candidates.flatMap((candidate) => tokens.map((token) => ({ account: candidate.address, token: token.token })));
const balances = await rpcBatch(calls);
const rows = candidates.map((candidate, candidateIndex) => {
  const positions = tokens.map((token, tokenIndex) => ({
    ...token,
    balance: balances[candidateIndex * tokens.length + tokenIndex].toString()
  })).filter((entry) => BigInt(entry.balance) > 0n);
  return {
    ...candidate,
    positions,
    perpPositionCount: positions.filter((entry) => entry.kind === "perp").length,
    tranchePositionCount: positions.filter((entry) => entry.kind === "tranche").length
  };
});
const ranked = [...rows].sort((left, right) =>
  right.tranchePositionCount - left.tranchePositionCount || right.perpPositionCount - left.perpPositionCount
);
const report = {
  schemaVersion: 1,
  classification: "TARGET-PUBLIC-READ-ONLY/BOUNDED-NATURAL-HOLDER-SCAN",
  observedAt: new Date().toISOString(),
  blockTag: "latest",
  boundaries: {
    candidates: candidates.length,
    candidateSource: "existing repository natural-history evidence only",
    tokenCount: tokens.length,
    currentBondCount: current.data?.bonds?.length || 0,
    olderBondCount: older.data?.bonds?.length || 0,
    storageMutation: false,
    signatures: false,
    transactionBroadcast: false
  },
  selected: ranked[0]?.positions.length ? ranked[0].address : null,
  candidates: rows
};
assert(report.selected, "no bounded natural holder has a current target position");
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(`target natural portfolio scan: ${rows.length} holders, ${tokens.length} tokens, selected ${report.selected}`);
