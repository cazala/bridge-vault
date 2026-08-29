# Platåberget Glamsterdam gas report (Ethereum)

Chain ID: `7091047534`
Run date: `2026-08-29`

## Deployment

| Contract | Address |
|---|---|
| EntryPoint v0.9 | [`0x71c413Bb5615797878ca8a0994B1A14Fe71C4071`](https://dora.plataberget.ethpandaops.io/address/0x71c413Bb5615797878ca8a0994B1A14Fe71C4071) |
| Simple7702Account | [`0x6c1f93cd1bf9598cb4b3497c1ed3198f74e73d29`](https://dora.plataberget.ethpandaops.io/address/0x6c1f93cd1bf9598cb4b3497c1ed3198f74e73d29) |
| MockUSDT | [`0x5068a761fed4cd8861154dbef3fde5862c551135`](https://dora.plataberget.ethpandaops.io/address/0x5068a761fed4cd8861154dbef3fde5862c551135) |
| MuunUSDTVault (vault + paymaster) | [`0xc7fdd832dda29f96cd89245f772e23f88844d8b0`](https://dora.plataberget.ethpandaops.io/address/0xc7fdd832dda29f96cd89245f772e23f88844d8b0) |

## Results

| Path | Step | gasUsed | UserOp actual gas | Blocks to confirm | Approx. chain inclusion |
|---|---|---:|---:|---:|---:|
| Happy | lock | 157377 | n/a | 2 | 11.142 |
| Happy | claimBySig | 70016 | n/a | 1 | 8.128 |
| Recovery | lock | 157377 | n/a | 1 | 5.268 |
| Recovery | 7702+4337 claimSelf | 480029 | 332127 | 1 | 7.8 |

- Happy path gas: **227393** (lock + claimBySig)
- Escape-hatch outer gas: **637406** (lock + sponsored 7702/4337 claimSelf)
- Recovery UserOperation actual gas cost: **1140108977849112 wei** (**0.001140108977849112 ETH**)
- EMERGENCY_EXIT_COST reserved per in-flight swap: **35000000000000000 wei** (**0.035 ETH**), over an exit gas envelope of **700000**
- Sponsored cost as a share of the reserved budget: **3.3%**
- Happy lock-confirmation to claim-confirmation interval: **12 seconds**
- Happy-path recipient token slot before this run: **already initialized (non-zero balance)**

Transactions:

- Happy lock: [`0xa0014b344df7837aa17f87337042a2212c8811e0dc1a5867a3b0e76f6657ba76`](https://dora.plataberget.ethpandaops.io/tx/0xa0014b344df7837aa17f87337042a2212c8811e0dc1a5867a3b0e76f6657ba76)
- Happy claim: [`0xc02c9824d156d27f0f51a80d6712bbe7a262f598a699ecc3f8f685dcb991207c`](https://dora.plataberget.ethpandaops.io/tx/0xc02c9824d156d27f0f51a80d6712bbe7a262f598a699ecc3f8f685dcb991207c)
- Recovery lock: [`0x4e09495e84a4170590f8ecb5006f6a4c07389a1ea787f65787bb2dc3df36729d`](https://dora.plataberget.ethpandaops.io/tx/0x4e09495e84a4170590f8ecb5006f6a4c07389a1ea787f65787bb2dc3df36729d)
- Recovery `handleOps`: [`0x2244adba8fbed3c9335572c357f99c3e60d9b16f1e828a8b9d82b3192c5a0fcf`](https://dora.plataberget.ethpandaops.io/tx/0x2244adba8fbed3c9335572c357f99c3e60d9b16f1e828a8b9d82b3192c5a0fcf)
- Recovery UserOperation hash: `0xc639682160fb5185237b7e713c9cc22706c9152202c2575c97bd2b278253ef01`

## The funding guarantee

Produced by `npm run verify:eth` against the live deployment.

| Property | Result |
|---|---|
| `lock` fails closed when the exit budget does not exist | reverted `SponsorshipUnderfunded` at 0.069999999999999999 ETH backing, one wei below the 0.07 ETH required |
| One paid top-up funds every live exit after the owner goes silent | 2 swaps locked with the deposit at 0.03381992873998037 ETH; a third party's single `topUp` raised it to 0.07 ETH against 0.07 ETH required |
| The repair is self-motivating | the caller netted **0.005 ETH** against **0.000199532541742912 ETH** of gas |
| Reservations release without the owner | both refunded permissionlessly after expiry |

EMERGENCY_EXIT_COST `0.035 ETH`, top-up interval `120s`, bounty `0.005 ETH`.

Validated assertions:

- Both recipients received exactly the requested token amount.
- Both reservations were deleted and aggregate reserved liquidity returned to baseline.
- The recovery claimant held **0 wei before and 0 wei after**.
- Recovery required no prerequisite claimant transaction.
- The paymaster paid gas, the bundler beneficiary received EntryPoint fees, and EIP-7702 delegation was installed.

Approximate chain inclusion is derived from the local submission clock and the inclusion block timestamp, so it remains subject to clock skew. Testnet RPC polling and receipt-observation delays are excluded.

The BTC/adaptor completion in the happy-path run was emulated locally and is not reported as BTC latency. Deployment, initial vault funding, and paymaster funding are excluded from per-swap gas.
