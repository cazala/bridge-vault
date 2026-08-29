# Platåberget Glamsterdam gas report (Ethereum)

Chain ID: `7091047534`
Run date: `2026-08-29`

## Deployment

| Contract | Address |
|---|---|
| EntryPoint v0.9 | [`0x71c413Bb5615797878ca8a0994B1A14Fe71C4071`](https://dora.plataberget.ethpandaops.io/address/0x71c413Bb5615797878ca8a0994B1A14Fe71C4071) |
| Simple7702Account | [`0xdd67D8EDb660FFa8d6F438Ed75aF66762f06664d`](https://dora.plataberget.ethpandaops.io/address/0xdd67D8EDb660FFa8d6F438Ed75aF66762f06664d) |
| MockUSDT | [`0xFe82c60D4ced8cc14E9F63e7f721785f509E8B77`](https://dora.plataberget.ethpandaops.io/address/0xFe82c60D4ced8cc14E9F63e7f721785f509E8B77) |
| MuunUSDTVault (vault + paymaster) | [`0xc50CF870bBdB092CEE5d3675cd82e83df5839964`](https://dora.plataberget.ethpandaops.io/address/0xc50CF870bBdB092CEE5d3675cd82e83df5839964) |

## Results

| Path | Step | gasUsed | UserOp actual gas | Blocks to confirm | Approx. chain inclusion |
|---|---|---:|---:|---:|---:|
| Happy | lock | 157220 | n/a | 2 | 13.845 |
| Happy | claimBySig | 167927 | n/a | 1 | 9.586 |
| Recovery | lock | 157220 | n/a | 1 | 5.685 |
| Recovery | 7702+4337 claimSelf | 577886 | 420185 | 1 | 6.007 |

- Happy path gas: **325147** (lock + claimBySig)
- Escape-hatch outer gas: **735106** (lock + sponsored 7702/4337 claimSelf)
- Recovery UserOperation actual gas cost: **1227302543173270 wei** (**0.00122730254317327 ETH**)
- EMERGENCY_EXIT_COST reserved per in-flight swap: **35000000000000000 wei** (**0.035 ETH**), over an exit gas envelope of **700000**
- Sponsored cost as a share of the reserved budget: **3.5%**
- Happy lock-confirmation to claim-confirmation interval: **12 seconds**
- Happy-path recipient token slot before this run: **new (zero balance)**

Transactions:

- Happy lock: [`0x17e7840d3992cc418835d48a1b9c93b5fcc56c7356b4b4db8ba03688b34b5588`](https://dora.plataberget.ethpandaops.io/tx/0x17e7840d3992cc418835d48a1b9c93b5fcc56c7356b4b4db8ba03688b34b5588)
- Happy claim: [`0xf7fa374dbe4516c7810c7f702edeb31e88332b82a3fac140f0b2eaac2e8b5334`](https://dora.plataberget.ethpandaops.io/tx/0xf7fa374dbe4516c7810c7f702edeb31e88332b82a3fac140f0b2eaac2e8b5334)
- Recovery lock: [`0x2b754fce24fc5c066e8e6e99bcc185b8c245e5cf13347c2757a5e5d1c627b6a8`](https://dora.plataberget.ethpandaops.io/tx/0x2b754fce24fc5c066e8e6e99bcc185b8c245e5cf13347c2757a5e5d1c627b6a8)
- Recovery `handleOps`: [`0x139052b7fa97f4554daa1a3cc289568dacaff67ee29f2d4e6360a8e1b84557d0`](https://dora.plataberget.ethpandaops.io/tx/0x139052b7fa97f4554daa1a3cc289568dacaff67ee29f2d4e6360a8e1b84557d0)
- Recovery UserOperation hash: `0x97f97325a1b17beec0379750de0deca74e7ba7c47929e7c7b36dc4ab275a6523`

## The funding guarantee

Produced by the guarantee verification run against the live deployment.

| Property | Result |
|---|---|
| `lock` fails closed when the deposit cannot cover the swap | reverted `SponsorshipUnderfunded` at 0.034999999999999999 ETH, one wei short of the 0.035 ETH required |
| Anyone can restore it | `0x702A1894BC83Da1ccF3DB5Ac5f836d8B31d1511D` credited the deposit through `EntryPoint.depositTo` and the next `lock` succeeded, with no vault code involved |
| The budget is not extractable | the owner could not withdraw 0.000000000000000001 ETH from the deposit — reverted `SponsorshipUnderfunded` |
| Reservations release without the owner | refunded permissionlessly by `0x702A1894BC83Da1ccF3DB5Ac5f836d8B31d1511D` after expiry |

EMERGENCY_EXIT_COST `0.035 ETH`.

Validated assertions:

- Both recipients received exactly the requested token amount.
- Both reservations were deleted and aggregate reserved liquidity returned to baseline.
- The recovery claimant held **0 wei before and 0 wei after**.
- Recovery required no prerequisite claimant transaction.
- The paymaster paid gas, the bundler beneficiary received EntryPoint fees, and EIP-7702 delegation was installed.

Approximate chain inclusion is derived from the local submission clock and the inclusion block timestamp, so it remains subject to clock skew. Testnet RPC polling and receipt-observation delays are excluded.

The BTC/adaptor completion in the happy-path run was emulated locally and is not reported as BTC latency. Deployment, initial vault funding, and paymaster funding are excluded from per-swap gas.
