# Fixed-term Portfolio redemption closure

## Classification

- Target request: `TARGET-CONFIRMED/PUBLIC-LIVE/NATURAL-HOLDER/READ-ONLY/PRE-SIGNATURE`.
- Local execution: `LOCAL-CLEANROOM/PRODUCTION-UI` against a manifest-listed local deployment.
- Target post-signature state: `UNKNOWN`.

No private key, target signature, target broadcast, balance mutation, or storage mutation was used.

## Target evidence

The natural holder observation in `frontend/fixtures/target-natural-action-flows.json` shows:

- four eligible fixed-term bonds;
- one already mature bond and three ready to mature;
- a selected displayed claim of `0.00081 cbBTC`;
- one blocked wallet request to the target BondsManager with selector `0x43027cbf`;
- zero signatures and zero broadcasts.

The frozen public-function coverage identifies that selector as the exact ABI
`redeemAll((bytes32,uint256,uint256)[])`. The local BondsManager exposes the same signature and
selector. This corrects the earlier frontend-only assumption that the local batch ABI was missing.

## Local implementation

The local deployment manifest now exposes an explicit list of SR/JR tranche pairs. The frontend
runtime independently validates each pair by reading both Tranche metadata records and requiring:

- the same `bondID`;
- opposite Senior/Junior sides;
- reciprocal counterpart addresses;
- the configured BondsManager address;
- exact tranche-token identity.

For the connected wallet, the browser reads both ERC20 balances and calculates each BTC claim as:

```text
floor(wallet tranche balance * tranche claim / tranche total supply)
```

Only already mature local bonds are selected for the batch redemption plan. Review creates no
wallet request. Explicit confirmation performs a final `eth_call`/gas preflight and then submits one
BondsManager transaction with selector `0x43027cbf`; no ERC20 approval is required.

## Regression result

The synthetic production-wallet vector uses one mature Junior tranche:

| Field | Value |
|---|---:|
| Wallet tranche balance | `7,081,000,000` |
| Tranche total supply | `100,000,000,000` |
| Tranche claim | `1,143,907` |
| Quoted wallet claim | `81,000` underlying units (`0.00081 cbBTC`) |
| Batch length | `1` |
| Approval count | `0` |
| Protocol selector | `0x43027cbf` |

`npm run production-check`, the transaction unit test, runtime inventory test, natural-action
differential, and release-candidate checks cover this path.

## Remaining boundary

This closes target/local parity only through the observable wallet-request boundary. The target
provider intentionally rejected the transaction, so target receipt events, returned arrays and
post-state are not claimed.

The initial local manifest lists the first issued Bond. Any later local Bond issuance must append
its SR/JR pair to the authoritative inventory (or an event-backed indexer must provide it) before a
wallet holding in that Bond can appear in Portfolio. The UI does not guess or scan arbitrary token
addresses.
