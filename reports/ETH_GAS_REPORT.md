# Platåberget Glamsterdam gas report (Ethereum)

Chain ID: `7091047534`
Run date: `2026-08-25`

## Deployment

| Contract | Address |
|---|---|
| EntryPoint v0.9 | [`0x71c413Bb5615797878ca8a0994B1A14Fe71C4071`](https://dora.plataberget.ethpandaops.io/address/0x71c413Bb5615797878ca8a0994B1A14Fe71C4071) |
| Simple7702Account | [`0x68fAF36a043b0f20c9f0Ba625EDC4B5193b4Ebd8`](https://dora.plataberget.ethpandaops.io/address/0x68fAF36a043b0f20c9f0Ba625EDC4B5193b4Ebd8) |
| MockUSDT | [`0xa6456Bc88de7e42eF0605dCf648Bd8A8F6eDD52F`](https://dora.plataberget.ethpandaops.io/address/0xa6456Bc88de7e42eF0605dCf648Bd8A8F6eDD52F) |
| MuunUSDTVault | [`0x328F9219Ea7Ea4D9590dceA11192c4dC249FCb7A`](https://dora.plataberget.ethpandaops.io/address/0x328F9219Ea7Ea4D9590dceA11192c4dC249FCb7A) |
| RecoveryPaymaster | [`0x4Eb033D1EbaC24a36977E94b74dfD8291837E4DF`](https://dora.plataberget.ethpandaops.io/address/0x4Eb033D1EbaC24a36977E94b74dfD8291837E4DF) |

## Results

| Path | Step | gasUsed | UserOp actual gas | Blocks to confirm | Approx. chain inclusion |
|---|---|---:|---:|---:|---:|
| Happy | lock | 147863 | n/a | 2 | 12.302 |
| Happy | claimBySig | 69701 | n/a | 1 | 9.432 |
| Recovery | lock | 147863 | n/a | 1 | 6.299 |
| Recovery | 7702+4337 claimSelf | 512222 | 374343 | 2 | 7.117 |

- Happy path gas: **217564** (lock + claimBySig)
- Escape-hatch outer gas: **660085** (lock + sponsored 7702/4337 claimSelf)
- Recovery UserOperation actual gas cost: **1273753668543753 wei** (**0.001273753668543753 ETH**)
- Happy lock-confirmation to claim-confirmation interval: **12 seconds**
- Happy-path recipient token slot before this run: **already initialized (non-zero balance)**

Transactions:

- Happy lock: [`0xfb331c82e7486d0fa86188521c5c34e79035395114d6d00dcdfdc12ed51c62b9`](https://dora.plataberget.ethpandaops.io/tx/0xfb331c82e7486d0fa86188521c5c34e79035395114d6d00dcdfdc12ed51c62b9)
- Happy claim: [`0xdf4a299fb5b4931661d6b6b11610cf2f3a9cfcf3e62c2e050ae7c86b14c0368b`](https://dora.plataberget.ethpandaops.io/tx/0xdf4a299fb5b4931661d6b6b11610cf2f3a9cfcf3e62c2e050ae7c86b14c0368b)
- Recovery lock: [`0x1c763b3f3ce6a353e1de1f3581d483a34da438527a92ec70428f14e36e71e0b7`](https://dora.plataberget.ethpandaops.io/tx/0x1c763b3f3ce6a353e1de1f3581d483a34da438527a92ec70428f14e36e71e0b7)
- Recovery `handleOps`: [`0xd471368ea2b14a208932a0b87b9d97f7f36d2ced2276f5b6c303515b7a7e1233`](https://dora.plataberget.ethpandaops.io/tx/0xd471368ea2b14a208932a0b87b9d97f7f36d2ced2276f5b6c303515b7a7e1233)
- Recovery UserOperation hash: `0x288d9a8d7413fd86f0da2ed91230213af0b5033c5b1176d0fafcf31e7bce02f8`

Validated assertions:

- Both recipients received exactly the requested token amount.
- Both reservations were deleted and aggregate reserved liquidity returned to baseline.
- The recovery claimant held **0 wei before and 0 wei after**.
- Recovery required no prerequisite claimant transaction.
- The paymaster paid gas, the bundler beneficiary received EntryPoint fees, and EIP-7702 delegation was installed.

Approximate chain inclusion is derived from the local submission clock and the inclusion block timestamp, so it remains subject to clock skew. Testnet RPC polling and receipt-observation delays are excluded.

The BTC/adaptor completion in the happy-path run was emulated locally and is not reported as BTC latency. Deployment, initial vault funding, and paymaster funding are excluded from per-swap gas.
