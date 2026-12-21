import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { previewLocalQuote } from "../runtime.mjs";

const manifestPath = resolve(
  process.cwd(),
  process.env.FRONTEND_DEPLOYMENT_MANIFEST || "../.keeper/research-devnet/deployment.json"
);
const outputPath = resolve(
  process.cwd(),
  process.env.FRONTEND_QUOTE_FIXTURE || "fixtures/local-vault-pair-quotes.json"
);

const manifestText = await readFile(manifestPath, "utf8");
const manifest = JSON.parse(manifestText);
if (!String(manifest.classification || "").includes("LOCAL-CLEANROOM")) {
  throw new Error("fixture generation requires a LOCAL-CLEANROOM manifest");
}
if (manifest.preview?.vaultPairSeed?.classification !== "SYNTHETIC-LOCAL") {
  throw new Error("manifest is missing the SYNTHETIC-LOCAL Vault pair seed");
}

const vectorDefinitions = [
  { id: "both-zero", amount: "0", perpAmount: "0", expectedLeg: "ZERO" },
  { id: "underlying-zero", amount: "0", perpAmount: "100000", expectedLeg: "ZERO" },
  { id: "perp-zero", amount: "100000", perpAmount: "0", expectedLeg: "ZERO" },
  { id: "exact-both", amount: "100000", perpAmount: "100000", expectedLeg: "BOTH" },
  { id: "underlying-limited", amount: "100000", perpAmount: "200000", expectedLeg: "UNDERLYING" },
  { id: "perp-limited", amount: "200000", perpAmount: "100000", expectedLeg: "PERP" },
  { id: "perp-limited-plus-one", amount: "100001", perpAmount: "100000", expectedLeg: "PERP" },
  { id: "unlimited-perp", amount: "100000", expectedLeg: "UNDERLYING" },
  {
    id: "insufficient-both",
    amount: "20000000000000",
    perpAmount: "20000000000000",
    expectedLeg: "BOTH",
    expectedAvailability: "INSUFFICIENT_BOTH"
  }
];

const vectors = [];
for (const product of ["junior", "senior"]) {
  for (const definition of vectorDefinitions) {
    const request = {
      product,
      path: "vault",
      operation: "mint",
      amount: definition.amount,
      ...(definition.perpAmount === undefined ? {} : { perpAmount: definition.perpAmount })
    };
    const quote = await previewLocalQuote({ manifestPath, request });
    if (quote.limits?.limitingLeg !== definition.expectedLeg) {
      throw new Error(`${product}/${definition.id}: expected ${definition.expectedLeg}, got ${quote.limits?.limitingLeg}`);
    }
    if (
      definition.expectedAvailability &&
      quote.availability?.status !== definition.expectedAvailability
    ) {
      throw new Error(
        `${product}/${definition.id}: expected ${definition.expectedAvailability}, got ${quote.availability?.status}`
      );
    }
    vectors.push({
      id: `${product}-${definition.id}`,
      expectedLeg: definition.expectedLeg,
      expectedAvailability: definition.expectedAvailability || "SUFFICIENT",
      request,
      response: quote
    });
  }
}

const fixture = {
  schemaVersion: 1,
  classification: "LOCAL-CLEANROOM/BNB-DESIGN",
  evidenceClass: "SYNTHETIC-LOCAL",
  purpose: "Version-locked read-only UnderlyingPerpVault pair-limit quote transcript",
  manifest: {
    sha256: createHash("sha256").update(manifestText).digest("hex"),
    schemaVersion: manifest.schemaVersion,
    chainId: manifest.chainId,
    blockNumber: manifest.blockNumber,
    blockHash: manifest.blockHash,
    preview: manifest.preview,
    contracts: {
      underlying: manifest.contracts.underlying,
      perpJr: manifest.contracts.perpJr,
      perpSr: manifest.contracts.perpSr,
      jrVault: manifest.contracts.jrVault,
      srVault: manifest.contracts.srVault
    }
  },
  vectorCount: vectors.length,
  vectors
};

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(fixture, null, 2)}\n`);
console.log(`wrote ${vectors.length} quote vectors to ${outputPath}`);
