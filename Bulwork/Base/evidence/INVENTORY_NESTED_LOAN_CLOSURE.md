# Inventory nested-loan compatibility closure

## Scope

This phase closes the last `UNKNOWN` target function in Inventory: the active-loan branch of
`flashLoanAndCallBack(address,address,uint256,bytes)`. It used public Base state at a fixed block,
stateless callback drivers on a local fork, and the independently written clean-room Inventory.
No wallet, private key, signature, broadcast transaction, target storage write, fabricated target
balance, `deal`, or `store` was used.

The nested state is labelled **SYNTHETIC-FORK**. The target Inventory bytecode was unchanged. Only
the public Morpho and CoW callback addresses were temporarily replaced on the local fork with
stateless drivers so the already-active branch could be reached deterministically. Target and local
Inventory then received identical caller identities and calldata.

## Version lock

| Field | Exact value |
|---|---|
| Chain / block | Base `8453` / `54,990,962` |
| Target Inventory | `0x7f3D9cA062371429666018E949FbCB39fa602e25` |
| Target codehash | `0x54114081a8b03124f3fd4e408aa34da7ae1e567fb99c78cc89640a4760cf3081` |
| Morpho codehash before local-fork replacement | `0xaa76348c0b91e5dfcece228ef6847b0c5081656d2def05c5617bcab659f0b819` |
| CoW router codehash before local-fork replacement | `0x36818dfe449cc81ffa4be896e54fb01763f35305b4c0a602193673920272d81d` |
| Clean-room starting commit | `b2e2b6e2d9dc6e587137026218f263610ca47f77` |
| Target probe | `evidence/probe-tests/InventoryNestedLoanTargetProbe.t.sol` |
| Permanent differential | `test/differential/InventoryNestedLoanTarget.t.sol` |

## Exact target/local matrix

Each row begins a valid outer request from the configured CoW router. During the Morpho callback,
the driver attempts a second `flashLoanAndCallBack` while the first loan is active.

| Nested request | Target | Clean-room after fix | Result |
|---|---|---|---|
| configured caller + configured lender | `LoanInFlight()` / `0xaa3a2c7c` | exact bytes | `MATCH` |
| configured caller + wrong lender | `UnauthorizedCall()` / `0x7bf6a16f` | exact bytes | `MATCH` |
| wrong caller + configured lender | `UnauthorizedCall()` / `0x7bf6a16f` | exact bytes | `MATCH` |

This establishes the guard order: caller/lender authorization is evaluated before the active-loan
guard. A fully authorized nested request uses the dedicated `LoanInFlight()` error; it does not use
`NoLoanInFlight()`, which remains the no-active-loan error for `provideInventory`.

## Atomic rollback

For both target and local calls, the outer transaction reverted atomically:

- the Inventory-to-Morpho USDC allowance stayed exactly at its pre-call value;
- an immediate `provideInventory` call from the configured hooks trampoline returned
  `NoLoanInFlight()` (`0x2b24eef8`), proving the transient active flag was rolled back;
- the local unit regression then executed a normal flash loan successfully, proving no transient
  lock remained after the nested failure.

## Minimal compatibility fix

The clean-room change is intentionally narrow:

1. add `LoanInFlight()` to the Inventory error ABI;
2. use it only when `flashLoanAndCallBack` observes an already-active loan.

No storage, constructor, event, interface, balance movement, normal callback, or other production
module changed. Inventory now has exact `7/7` target error signatures and `19/19` target public
functions classified `EXACT_1_TO_1` under the fixed evidence boundary.

## Verification

```sh
BASE_RPC_URL=https://mainnet.base.org forge test \
  --match-path test/differential/InventoryNestedLoanTarget.t.sol -vv

forge test --match-path test/inventory/InventoryUnit.t.sol -vv
```

Observed results:

- target/local nested-loan differential: `3 passed / 0 failed`;
- local Inventory unit suite: `11 passed / 0 failed`.
