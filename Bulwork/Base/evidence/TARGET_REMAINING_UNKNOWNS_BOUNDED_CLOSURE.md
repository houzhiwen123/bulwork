# Target remaining UNKNOWNs — bounded evidence closure

## Scope and current result

This evidence round started from local commit
`9a7a57c16464c9bc5b4e051cea11ebda5dbbb012` and was extended after
`3f244ab63cce627fc159e1a1a49462155f2d6949`. It used only public Base read-only
RPC data, local forks, repository evidence and the public metadata pointer embedded in PairRouter
bytecode. It used no wallet, private key, signature, broadcast transaction, target storage mutation,
manufactured target balance or target source.

| Item | Bounded result | Status |
|---|---|---|
| Natural top-level Controller `mint2` | The completed OpFees subset contains 235 transactions over blocks `52,900,000–58,230,811`: eight top-level `flashMint2` and zero top-level `mint2`. The full tranche-transfer route remains incomplete. | UNKNOWN |
| PairRouter deposit selector `0x0176cb45` | A completed notes-transfer scan over `52,000,000–58,230,811` found five successful natural deposits. An exact transaction-index replay proves three addresses + twelve uint256 + bool, direct USD input/trade, six returns and caller settlement. | RUNTIME CLOSED; ORIGINAL SIGNATURE UNKNOWN |
| PairRouter redeem selector `0xb2a72016` | The 15-word layout and observed behavior remain target-confirmed. | ORIGINAL SIGNATURE UNKNOWN |

The earlier “nonzero PairRouter recipient” unknown was based on a wrong ABI-word interpretation and
is now contradicted and closed. Word 3 is `usdIn`, not an address.

## PairRouter public metadata pointer

At Base block `54,990,962`, the direct PairRouter runtime at
`0x97c521D21468022E205d8A57b2fcaeE33d6714d6` ends with:

```text
a2646970667358221220f0c14121d0f6a697abbd033d134ffb820a7e62d02a4ef42121df63657d1c00be64736f6c63430008230033
```

The trailer identifies compiler marker `0.8.35` and IPFS CIDv0
`QmeYTULhppG2wuCD88zEWmVgLBCo5eXV2eY9epfk9UnmEd`. Six bounded public-gateway
attempts (IPFS.io, dweb.link, w3s.link, Pinata, Filebase and NFT.Storage) timed out. Sourcify v2
returned no match. The ABI was therefore not recovered and no original function name is claimed.

## Natural PairRouter deposit vectors

`script/check_pair_router_recipient_vectors.py` retains its historical filename for reproducibility,
but now decodes the corrected layout.

| Transaction | Block / index | Calldata bytes | `usdIn` | Status |
|---|---:|---:|---:|---:|
| `0xb9a6c480839f914adaadc8c879abb0198fad386a7ef54768cecfc8ca9c21925c` | `52,391,821 / 97` | `516` | `0` | `1` |
| `0x9332e8818524e3e791f77877df8e1bfca3017483af3aaeaf017ca12c641456f7` | `52,951,098 / 93` | `516` | `0` | `1` |
| `0x0207d15ffae77295be006823bea466e5679bf989811ca86857561e766316b0da` | `54,157,868 / 11` | `516` | `0` | `1` |
| `0x4bbc45acaac6617d28c7c13feaa79b14aa8243c9a611ca224ed853e2d80640fa` | `54,159,138 / 6` | `516` | `0` | `1` |
| `0x32132f8b4bac7260ff0f7948c55b2eb6de167777b07ae946a7b2e8e466ced4ac` | `57,014,359 / 3` | `516` | `14,290,000` | `1` |

The last transaction transfers `14,290,000` USDC from the caller to Router, sells `13,646,177`
USDC for `19,821` cbBTC units, flash-mints from `3,631` / `16,189` units, then returns both Notes,
`1` cbBTC and `370` USDC to that caller. No transfer goes to `0x…da0c50`; that value is the USD
input. `PairRouterDepositClosureProbe.t.sol` reproduces the exact pre-state and outputs.

## Direct `mint2` boundary

The target selector is `0x4ae1f92d`. Synthetic fork probes already constrain ABI, rounding, fee
guard, value-cap and registered-tranche behavior. Natural top-level use remains unobserved in the
completed subset:

```text
blocks: 52,900,000–58,230,811
OpFees-bearing transactions: 235
top-level flashMint2: 8
top-level mint2: 0
RPC calls: 343
```

The correct statement remains “not observed in the completed bounded subset,” not “never used.”

## Stop rule

Further work must remain bounded. Material new evidence would be:

1. successful retrieval of the bytecode-anchored metadata ABI only;
2. a public natural Controller transaction whose top-level selector is `0x4ae1f92d`;
3. completion of the predeclared tranche-transfer route using a public archive RPC.

Until then, the two original PairRouter Solidity names/signatures and natural direct-`mint2` use
remain UNKNOWN. Runtime deposit behavior is implemented from target-confirmed evidence.
