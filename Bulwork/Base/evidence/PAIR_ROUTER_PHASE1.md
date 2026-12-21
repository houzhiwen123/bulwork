# PairRouter Phase 1 — two-sided deposit entry point

## Scope and evidence boundary

This phase adds only the two-sided deposit path that is supported by the locked historical
transaction evidence. It does not claim that redeem, zero-genesis, or every unsupported-pair
branch has been reconstructed. The work uses public Base calldata/receipts, existing local fork
probe records, and clean-room mocks. No target source or frontend bundle was read; no wallet,
private key, signature, `deal`, `store`, or broadcast transaction was used.

Evidence labels:

- **TARGET-CONFIRMED** — observed in the fixed historical transaction and existing fork probe.
- **LOCAL-CLEANROOM** — independently implemented and tested against local mocks.
- **UNKNOWN** — not established and intentionally not guessed.

## Version lock

| Field | Value |
|---|---|
| Chain | Base (`8453`) |
| Historical transaction | `0x9332e8818524e3e791f77877df8e1bfca3017483af3aaeaf017ca12c641456f7` |
| Block / transaction index | `52,951,098` / `93` |
| Natural direct-USD transaction | `0x32132f8b4bac7260ff0f7948c55b2eb6de167777b07ae946a7b2e8e466ced4ac` |
| Direct-USD block / transaction index | `57,014,359` / `3` |
| Target router | `0x97c521D21468022E205d8A57b2fcaeE33d6714d6` |
| Target selector | `0x0176cb45` |
| Target USD Vault | `0xe356D1Ed9AD82cCc79E70F50aBCE08057e8d75F3` |
| Target JR Vault | `0xebEe489B84C1b3408838A87A691A4370aED139DB` |
| Target Strategy | `0xE0fC0566ADCD6b83149874619A1FAFdF3345144f` |
| Target Controller | `0x682F3a053B0260daD4EbEee3924B1618B330A200` |

The public selector database did not provide a signature for `0x0176cb45`; therefore the clean-room
router preserves the selector in a compatibility fallback while exposing a typed local interface.
The exact Solidity function name and parameter types remain **UNKNOWN**.

## Target-confirmed observations

The calldata contains three addresses, twelve `uint256` values and one boolean. The observed logical
inputs are:

```text
usdVault, underlyingVault, strategy,
usdIn, underlyingIn, usdToTrade, underlyingToTrade,
srUnderlyingIn, jrUnderlyingIn,
minUsdNotes, minUnderlyingNotes,
minSubDr, maxSubDr, minVmDr, maxVmDr,
healthCheck
```

The historical vector used `underlyingIn=60,000`, traded `6` units, flash-minted `13,194` SR and
`46,799` JR underlying units, and supplied broad minimum/maximum bounds. The call returned six
words in this order:

```text
usdNotes, jrNotes, underlyingRefund, usdRefund, srRefund, jrRefund
```

Observed values were:

| Output | Value |
|---|---:|
| USD notes | `10,672,407,599,351,449,815` |
| JR notes | `474,271,839,185,754` |
| underlying refund | `1` |
| USD refund | `388` |
| SR refund | `0` |
| JR refund | `0` |

The original Phase 1 interpretation is superseded by
`PAIR_ROUTER_DEPOSIT_COMPATIBILITY_CLOSURE.md`. The corrected target observations are:

- ABI word 3 is `usdIn`, not an address-valued recipient. ABI word 5 is `usdToTrade`, not
  `minUsdFromTrade`. Earlier probes changed word 5 while `usdIn=0`, so the bounded positive
  values correctly reverted because the requested USD sale exceeded the supplied USD.
- The natural direct-USD vector pulls `14,290,000` USDC, trades `13,646,177` USDC for `19,821`
  cbBTC units, flash-mints from `3,631` / `16,189` cbBTC units, and returns both Notes plus all
  residual assets to `msg.sender`.
- DR bounds and final-note minima remain inclusive in the observed ranges; a one-unit tighter
  bound reverts atomically.
- There is no recipient word in the observed deposit layout. All five bounded natural deposits
  settle Notes/refunds to the caller; the exact transaction-index replay fixes this behavior.
- `healthCheck=true` fails at the Router-level health boundary (`0xc9f488c6`) when health is
  false. `healthCheck=false` skips that Router-level check, but a positive route later reaches
  USD Vault, which independently rejects the unhealthy strategy with
  `OpUnavailable("strategy")` (`0xf0b62b3b`).
- A synthetic, local proxy of the public target USD Vault implementation also rejects both
  `deposit(0,0)` and `deposit(1,1)` with that exact `OpUnavailable("strategy")` result when
  its configured strategy reports false. This proves the direct-Vault guard, but is not a
  natural user-balance vector.

The previous “nonzero recipient” question was based on a wrong type interpretation and is closed,
not left UNKNOWN. The original Solidity function name and tuple-vs-flat signature remain UNKNOWN.

## Local clean-room implementation

The target-selector compatibility fallback in `src/router/PairRouter.sol` implements the proven
deposit flow:

1. Validate the shared Controller/Vault dependencies and optionally check health before asset pull.
2. Pull caller USD and/or underlying; trade `usdToTrade` and/or `underlyingToTrade` in the stated direction.
3. Flash-mint SR/JR from the controller for the two requested underlying amounts.
4. Deposit the remaining USD + SR into the USD Vault and the remaining underlying + JR into the JR Vault.
5. Enforce minimum note outputs and inclusive post-operation `subDR`/`vmDR` bounds.
6. Transfer actual Notes and residual token balances to `msg.sender`, leaving no router dust.
7. Revert the whole transaction on any failed check, so inputs, notes, vault balances and refunds
   roll back together.

The typed `deposit(DepositParams)` entry point remains a local-only convenience extension with its
legacy recipient/minimum field names. Calls using the locked target selector are handled by the
fallback and decoded with the corrected target layout. The implementation deliberately
does not add an admin role, persistent session, or new storage layout; the separately evidenced
redeem selector path is unchanged by this deposit correction.

## Regression coverage

`test/PairRouter.t.sol` is a local-clean-room suite with recording mocks. It covers:

- six-word selector return and zero router dust;
- inclusive final-note minimum and DR-bound success;
- minimum-output plus one atomic rollback;
- exact target-selector direct-USD layout and caller settlement;
- Router-level health selector propagation; and
- invalid allocation rollback.

Run:

```sh
forge test --match-path test/PairRouter.t.sol -vv
```

The focused local suite passes **21/21**. The natural direct-USD target replay passes **1/1** on
an archive-capable public Base endpoint.

## Explicit unknowns and next probe

- exact target Solidity signature behind `0x0176cb45`;
- whether the original ABI used one static tuple or flat parameters;
- zero-supply/zero-reserve behavior;
- unsupported vault/strategy/token combinations;
- exact fee and session accounting outside the observed deposit vector.

The remaining PairRouter ABI task is metadata-only recovery of the original function names and
tuple-vs-flat signatures. Runtime recipient semantics are no longer an open item because the
observed target layout has no recipient field.
