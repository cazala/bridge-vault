# TRON Nile energy report

Network: `nile`
Run date: `2026-08-26`
Amount delivered per swap: `10 USDT`

## Deployment

| Contract | Address | `consume_user_resource_percent` |
|---|---|---|
| `MockTetherUSDT` | [`TLEwMdYoAAbS6j6kg7uZGjDaxukUZaY7Qm`](https://nile.tronscan.org/#/address/TLEwMdYoAAbS6j6kg7uZGjDaxukUZaY7Qm) | 100 |
| `MuunUSDTVault` | [`TU2XtWphnjED2o61Q8uxP84p97wvFAhcW5`](https://nile.tronscan.org/#/address/TU2XtWphnjED2o61Q8uxP84p97wvFAhcW5) | 100 |
| `SponsoredClaimGateway` | [`TGQ1dfXt2NadHvzTEPrWpkV8i1mFyrXqpr`](https://nile.tronscan.org/#/address/TGQ1dfXt2NadHvzTEPrWpkV8i1mFyrXqpr) | **0** |

| Role | Address |
|---|---|
| Muun relayer / vault owner | [`TVUhPkrPDqqeE55AE9B6GaoAthr4uchjV1`](https://nile.tronscan.org/#/address/TVUhPkrPDqqeE55AE9B6GaoAthr4uchjV1) |
| Energy sponsor (gateway origin) | [`TJ7sAnmyuM4srwtk7cyocyirQDWPjvykWF`](https://nile.tronscan.org/#/address/TJ7sAnmyuM4srwtk7cyocyirQDWPjvykWF) |
| Zero-TRX relay | [`TSji2TZkmZ1FvaUCPSLbkVVZACY26fKGJe`](https://nile.tronscan.org/#/address/TSji2TZkmZ1FvaUCPSLbkVVZACY26fKGJe) |

## Results

Energy is charged at 100 sun (0.0001 TRX), Bandwidth at 1,000 sun per byte. "Origin paid" is
`receipt.origin_energy_usage` - Energy the contract's deployer covered rather than the caller.
Bandwidth is marked *free* when it came out of the account's 600/day quota and *burned* when
the account had none left and paid TRX for it instead.

| Path | Step | Energy | Origin paid | Caller total fee (TRX) | Bandwidth (bytes) | Approx. inclusion (s) |
|---|---|---:|---:|---:|---:|---:|
| Happy (cold recipient) | `lock` | 29,326 | 0 | 3.3436 | 411 (burned) | 3.5 |
| Happy (cold recipient) | `claimBySig` | 47,335 | 0 | 5.3045 | 571 (burned) | 2 |
| Happy (warm recipient) | `lock` | 29,326 | 0 | 3.3436 | 411 (burned) | 1.8 |
| Happy (warm recipient) | `claimBySig` | 32,335 | 0 | 3.8045 | 571 (burned) | 1.9 |
| Recovery | `lock` | 29,326 | 0 | 3.3436 | 411 (burned) | 1 |
| Recovery | `gateway.claim` | 48,405 | 48,405 | 0 | 571 (free) | 0.8 |

- Happy-path total, warm recipient: **61,661 Energy** (6.1661 TRX if burned).
- Happy-path total, cold recipient: **76,661 Energy** (7.6661 TRX if burned).
- Recovery total including its lock: **77,731 Energy**, of which the claim's 48,405 was paid entirely by the sponsor.
- Recipient state-growth delta: **15,000 Energy**, the cost of initialising the recipient's token balance slot.
- Gateway hop overhead: **1,070 Energy** over calling the vault directly into an equally cold recipient.
- Sponsor Energy before/after the recovery claim: 56,246 -> 7,846.

### The zero-TRX claim

The recovery claim was broadcast by [`TSji2TZkmZ1FvaUCPSLbkVVZACY26fKGJe`](https://nile.tronscan.org/#/address/TSji2TZkmZ1FvaUCPSLbkVVZACY26fKGJe), a freshly activated
account that is **not** the claimant, holding **0 TRX before and 0 TRX after**,
spending 571 of its 600 free daily Bandwidth and **0 TRX in fees**.
The claimant `P` ([`TMTQBfWvcyDdNFBS5x4xtdknG4e35ybYWY`](https://nile.tronscan.org/#/address/TMTQBfWvcyDdNFBS5x4xtdknG4e35ybYWY)) signed the TIP-712 claim and never
transacted at all - it needs no balance and does not even need to be an activated account.

### Cross-check against the real Nile USDT

The vault was measured against `MockTetherUSDT`, a replica of `TetherToken`'s transfer
storage-access pattern, because the Nile faucet did not dispense test USDT. Simulating a
transfer on the real Nile USDT contract ([`TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf`](https://nile.tronscan.org/#/address/TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf), the same
`TetherToken` implementation deployed on mainnet):

| Recipient | Real USDT Energy |
|---|---:|
| Cold (no existing balance) | 29,650 |
| Warm (existing balance) | 14,650 |
| **Delta** | **15,000** |

The real contract's cold/warm delta is 15,000 Energy against the replica's 15,000 - identical, so
the replica reproduces the dominant term. Absolute vault totals still carry the replica's
own overhead and should be re-measured against real USDT before any mainnet claim.

## Transactions

- Happy (cold) lock: [`d76bc2548c3f33d331695cf3452f560e001b8f8b4a4cca8747c688d1a08d8c57`](https://nile.tronscan.org/#/transaction/d76bc2548c3f33d331695cf3452f560e001b8f8b4a4cca8747c688d1a08d8c57)
- Happy (cold) claim: [`a4e8e38248dc61a49008861da8a53911af4cf1f8e7fb6d00b8cdd8923f253405`](https://nile.tronscan.org/#/transaction/a4e8e38248dc61a49008861da8a53911af4cf1f8e7fb6d00b8cdd8923f253405)
- Happy (warm) lock: [`d8e7350b5d7b6df7e25882986f4cb76f11600dc3d77595d936375617df8ee4b1`](https://nile.tronscan.org/#/transaction/d8e7350b5d7b6df7e25882986f4cb76f11600dc3d77595d936375617df8ee4b1)
- Happy (warm) claim: [`cde34c5e91c2d9c7a04f3eae37ca118568a90101730f01b0ba64faf3a10d8db2`](https://nile.tronscan.org/#/transaction/cde34c5e91c2d9c7a04f3eae37ca118568a90101730f01b0ba64faf3a10d8db2)
- Recovery lock: [`02cada3166a9b890d957ce9d88602eb3cbc779ac31db7da5fe77e6833162fe54`](https://nile.tronscan.org/#/transaction/02cada3166a9b890d957ce9d88602eb3cbc779ac31db7da5fe77e6833162fe54)
- Recovery sponsored claim: [`eafbe0a905eb556a9b140bda8fe90f78942100a6f7236e7c2963f96ee2310878`](https://nile.tronscan.org/#/transaction/eafbe0a905eb556a9b140bda8fe90f78942100a6f7236e7c2963f96ee2310878)

## Assertions

- PASS - happy cold delivered exactly the amount
- PASS - happy warm delivered exactly the amount
- PASS - recovery delivered exactly the amount
- PASS - happy recipient slot was cold then warm
- PASS - recovery recipient slot was cold
- PASS - all three reservations cleared
- PASS - reserved() returned to baseline
- PASS - relay held 0 TRX before the recovery
- PASS - relay held 0 TRX after the recovery
- PASS - relay burned no TRX for the recovery
- PASS - recovery Energy was paid by the gateway's origin
- PASS - recovery caller contributed no Energy
- PASS - sponsor Energy was debited
- PASS - claimant P never needed a balance
- PASS - happy path Energy was NOT sponsored

Approximate inclusion is derived from the local submission clock and the block timestamp,
so it is subject to clock skew. The adaptor/BTC completion is emulated locally and is not
reported as BTC latency. Deployment, vault funding and sponsor staking are excluded from
per-swap energy.
