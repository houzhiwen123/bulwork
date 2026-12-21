# Target frontend natural-holder action flows

## Scope

This report freezes public, rendered behavior observed from `app.2factor.finance` on
2026-11-30 at 10:10 CST. It uses two public addresses that naturally hold non-zero target assets.
A synthetic EIP-1193 provider exposes those addresses but has no private key and rejects every
transaction and signature request.

Classification:

- rendered controls, quotes, confirmation text, request destination and selector:
  `TARGET-CONFIRMED/PUBLIC-LIVE/NATURAL-HOLDER/READ-ONLY/PRE-SIGNATURE`;
- state after a wallet would approve, sign or broadcast: `UNKNOWN`.

No target source, bundle, source map, private API, wallet secret, `deal`, storage mutation,
signature or transaction broadcast was used.

## Observed flows

| Flow | Natural position and rendered result | Last observable target action |
|---|---|---|
| Fixed-term tranche redeem | Portfolio shows four eligible bonds: one already mature and three ready to mature. The selected mature tranche quotes `0.00081 cbBTC`. | `REDEEM SELECTED` requests `eth_sendTransaction` to `0xe8c1…fde3`, selector `0x43027cbf`; the read-only provider rejects it and the UI shows `User rejected the request.` |
| Junior Keeper withdraw | `Max` selects 100% of `0.000474` notes. Review quotes approximately `0 cbBTC + 39.928789 cbBTC-Jr`, explicitly labelled proportional, no DEX and no slippage. | `WITHDRAW` requests `eth_sendTransaction` to `0xebEe…39DB`, selector `0xdb006a75`; the UI reports `Signature declined` and `Nothing was sent and nothing was spent.` |
| Senior Keeper withdraw | `Max` selects 100% of `10.672407` notes. Review quotes approximately `4.376288 USDC + 6.306321 cbBTC-Sr`, also proportional with no DEX/slippage. | `WITHDRAW` requests `eth_sendTransaction` to `0xe356…75F3`, selector `0xdb006a75`; the same atomic rejection message is rendered. |
| Junior Perp redeem | Direction toggle changes SEND to `cbBTC-Jr`. `MAX` uses `85.241061` displayed units. Confirmation renders underlying output, protocol/flash fee split, 0.50% slippage tolerance and minimum cbBTC output. | `APPROVE FUNDS` requests ERC20 `approve`, selector `0x095ea7b3`, on `0x8cd0…e8AB`; approval is rejected locally. The later Controller redeem transaction is therefore `UNKNOWN`. |
| Senior Perp redeem | Direction toggle changes SEND to `cbBTC-Sr`. `MAX` uses `80.796985` displayed units. Confirmation renders the same fee/slippage/minimum-output structure. | `APPROVE FUNDS` requests ERC20 `approve`, selector `0x095ea7b3`, on `0x4be2…b70b`; approval is rejected locally. The later Controller redeem transaction is therefore `UNKNOWN`. |

The precise cbBTC and USD quotes are live-state values and can move. The frozen JSON is the
version-locked observation; regression assertions focus on the action sequence, natural balances,
fee/minimum-output fields, request destinations/selectors and the no-sign/no-broadcast boundary.

## Safety result

Across the five flows:

- blocked `eth_sendTransaction` attempts: **5**;
- signature requests: **0**;
- raw transaction broadcasts: **0**;
- successful target state mutation: **0**.

The provider's rejection was surfaced by the target UI rather than hidden. Fixed-term redeem uses
the generic `User rejected the request.` message. Keeper withdraw uses the more specific
`Signature declined` message and explicitly states that nothing was sent or spent.

## Reproduction and regression

Live observation (network access and installed Chrome required):

```sh
cd frontend
npm run target-natural-actions
```

Offline evidence validation:

```sh
cd frontend
node tests/target-natural-action-evidence.mjs
npm run check
```

Machine evidence:

- `frontend/fixtures/target-natural-action-flows.json`
- `frontend/scripts/probe-target-natural-action-flows.mjs`
- `frontend/tests/target-natural-action-evidence.mjs`

## Remaining unknowns

The probe intentionally stops at the wallet boundary. It does not establish:

1. target state transitions, receipt events or post-transaction balances after a signed broadcast;
2. the Controller calldata issued after the Perp approval succeeds;
3. retry behavior after the user accepts a wallet request.

Those states require a naturally occurring public historical transaction or explicit user signing.
They must remain `UNKNOWN`; this report does not infer them from local implementation.
