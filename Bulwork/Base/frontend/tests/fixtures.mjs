import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const fixtureUrl = new URL("../fixtures/local-vault-pair-quotes.json", import.meta.url);
const fixture = JSON.parse(await readFile(fixtureUrl, "utf8"));

assert.equal(fixture.schemaVersion, 1);
assert.equal(fixture.classification, "LOCAL-CLEANROOM/BNB-DESIGN");
assert.equal(fixture.evidenceClass, "SYNTHETIC-LOCAL");
assert.equal(fixture.manifest.chainId, 8453);
assert.equal(fixture.manifest.preview.vaultPairSeed.classification, "SYNTHETIC-LOCAL");
assert.equal(fixture.vectorCount, 18);
assert.equal(fixture.vectors.length, 18);

const expectedSuffixes = new Set([
  "both-zero",
  "underlying-zero",
  "perp-zero",
  "exact-both",
  "underlying-limited",
  "perp-limited",
  "perp-limited-plus-one",
  "unlimited-perp",
  "insufficient-both"
]);

for (const product of ["junior", "senior"]) {
  const productVectors = fixture.vectors.filter((vector) => vector.request.product === product);
  assert.equal(productVectors.length, expectedSuffixes.size);
  assert.deepEqual(
    new Set(productVectors.map((vector) => vector.id.slice(product.length + 1))),
    expectedSuffixes
  );
}

for (const vector of fixture.vectors) {
  const { request, response } = vector;
  assert.equal(request.path, "vault");
  assert.equal(request.operation, "mint");
  assert.equal(response.chainId, 8453);
  assert.equal(response.classification, "LOCAL-CLEANROOM VIEW");
  assert.equal(response.calldata.slice(0, 10), "0x33bce7f7");
  assert.match(response.target, /^0x[0-9a-fA-F]{40}$/);
  assert.equal(response.limits.limitingLeg, vector.expectedLeg);
  assert.equal(response.availability.classification, "SYNTHETIC-LOCAL");
  assert.equal(response.availability.status, vector.expectedAvailability);
  assert.equal(response.simulation.status, "VIEW");

  const underlyingMax = BigInt(response.limits.underlyingMax);
  const perpMax = BigInt(response.limits.perpMax);
  const underlyingIn = BigInt(response.fields.underlyingIn);
  const perpIn = BigInt(response.fields.perpIn);
  assert(underlyingIn <= underlyingMax);
  assert(perpIn <= perpMax);
  assert.equal(underlyingIn, perpIn);

  if (vector.expectedLeg === "ZERO") {
    assert.deepEqual(response.fields, { notesOut: "0", underlyingIn: "0", perpIn: "0" });
  }
  if (vector.expectedLeg === "UNDERLYING") {
    assert.equal(underlyingIn, underlyingMax);
  }
  if (vector.expectedLeg === "PERP") {
    assert.equal(perpIn, perpMax);
  }
  if (vector.expectedLeg === "BOTH" && vector.expectedAvailability === "SUFFICIENT") {
    assert.equal(underlyingIn, underlyingMax);
    assert.equal(perpIn, perpMax);
  }
}

const serialized = JSON.stringify(fixture);
for (const forbidden of ["privateKey", "mnemonic", "signature", "rawTransaction"]) {
  assert.equal(serialized.includes(forbidden), false);
}

console.log("frontend quote fixture checks: ok");
