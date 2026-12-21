# PairRouter deposit compatibility closure

## Scope

This report corrects three Phase 1 claims using only public Base state in a local Foundry fork and
one explicitly labelled local deployment of the public target USD Vault implementation. No wallet,
private key, signature, broadcast, target `deal`/`store`, or target source was used.

| Item | Locked reference |
|---|---|
| Chain | Base (`8453`) |
| Natural transaction / pre-state | `0x9332e8818524e3e791f77877df8e1bfca3017483af3aaeaf017ca12c641456f7` |
| Block / transaction index | `52,951,098 / 93` |
| Additional archived natural deposit | `0xb9a6c480839f914adaadc8c879abb0198fad386a7ef54768cecfc8ca9c21925c` at `52,391,821 / 97` |
| Natural direct-USD deposit | `0x32132f8b4bac7260ff0f7948c55b2eb6de167777b07ae946a7b2e8e466ced4ac` at `57,014,359 / 3` |
| PairRouter | `0x97c521D21468022E205d8A57b2fcaeE33d6714d6` |
| USD Vault proxy | `0xe356D1Ed9AD82cCc79E70F50aBCE08057e8d75F3` |
| USD Vault public implementation used in synthetic probe | `0xF85EE52a320F2B8CF4E670cd40D8218519FDaACF` |
| Reproducible probe | `evidence/probe-tests/PairRouterDepositClosureProbe.t.sol` |

## Results

| Question | Result | Evidence class | Clean-room action |
|---|---|---|---|
| Static layout correction | Word 3 is `usdIn`; word 5 is `usdToTrade`. The layout is three addresses, twelve `uint256`, one bool. Earlier positive-word-5 probes had `usdIn=0`, so they tested `usdToTrade > usdIn` and correctly returned `InvalidParamDefn()` (`0xd126d255`). | TARGET-CONFIRMED by natural calldata, receipt and exact pre-state replay | Decode the target selector separately from the local convenience struct. |
| Direct USD path | The target pulls `14,290,000` USDC, trades `13,646,177`, receives `19,821` cbBTC units, mints SR/JR from `3,631` / `16,189`, deposits the remaining `643,823` USDC, and returns exact Notes plus `1` cbBTC and `370` USDC. | TARGET-CONFIRMED natural replay | Implement bidirectional input/trade accounting and actual-balance refunds. |
| PairRouter health priority | With mocked `isHealthy()=false`, `healthCheck=true` reverts with `0xc9f488c6`; `false` passes the Router boundary but later reverts with `OpUnavailable("strategy")` (`0xf0b62b3b`). Both failures are atomic. | TARGET-CONFIRMED target-fork behavior | Preserve Router-level flag semantics; do not interpret it as disabling the Vault’s own guard. |
| Direct USD Vault health | A fresh local proxy of the public target implementation with local mock dependencies rejects both zero and positive `deposit` calls with `OpUnavailable("strategy")` when its strategy is unhealthy. | SYNTHETIC-FORK / target implementation behavior | `UsdVault.deposit` now performs the same configured-strategy guard before quote/token movement in the production `initExecution` path. |
| Settlement recipient | The layout has no recipient parameter. The direct-USD natural replay transfers both Notes and all four possible residual token balances to `msg.sender`; the value `0x...da0c50` is the 14.29 USDC input, not an address. | TARGET-CONFIRMED | Target-selector compatibility path always settles the caller. |

## Corrected boundary

`script/check_pair_router_recipient_vectors.py` retains its historical file name but now re-reads
five bounded successful natural calls and decodes words 3 and 5 as `usdIn` / `usdToTrade`. The
bounded notes-transfer scan covered blocks `52,000,000–58,230,811` and found the direct-USD vector.

The old assertions that word 5 was `minUsdFromTrade` and word 3 was `recipient` were invalid. They
are superseded by the natural dual-input transaction, its receipt, its full trace and the exact
transaction-index replay. Only the original Solidity name/signature remains UNKNOWN.

## Verification commands

```sh
FOUNDRY_TEST=evidence/probe-tests BASE_RPC_URL=https://mainnet.base.org \
  forge test --match-path evidence/probe-tests/PairRouterDepositClosureProbe.t.sol -vv

forge test --match-path test/PairRouter.t.sol -vv
forge test --match-path test/UsdVaultDepositHealth.t.sol -vv
```

The first command is read-only public-chain fork evidence; the latter two are local-cleanroom
regressions.
