# Platåberget Glamsterdam gas report

Chain ID: `7091047534`
Run date: `2026-08-21`

## Deployment

| Contract | Address |
|---|---|
| EntryPoint v0.9 | [`0x71c413Bb5615797878ca8a0994B1A14Fe71C4071`](https://dora.plataberget.ethpandaops.io/address/0x71c413Bb5615797878ca8a0994B1A14Fe71C4071) |
| Simple7702Account | [`0x17D2Ac35aDBA2937509055F0e8cf82Ca2f978d07`](https://dora.plataberget.ethpandaops.io/address/0x17D2Ac35aDBA2937509055F0e8cf82Ca2f978d07) |
| MockUSDT | [`0xf52534062480e6aB51890d1a81c71118B74a1E43`](https://dora.plataberget.ethpandaops.io/address/0xf52534062480e6aB51890d1a81c71118B74a1E43) |
| MuunUSDTVault | [`0x9397F430FAf9aE2760A258579F38F8cC91F9a240`](https://dora.plataberget.ethpandaops.io/address/0x9397F430FAf9aE2760A258579F38F8cC91F9a240) |
| RecoveryPaymaster | [`0xa2C846b9979a7144a9cFB0CCAC787BCc0923000E`](https://dora.plataberget.ethpandaops.io/address/0xa2C846b9979a7144a9cFB0CCAC787BCc0923000E) |

## Results

| Path | Step | gasUsed | UserOp actual gas | Blocks to confirm | Approx. chain inclusion |
|---|---|---:|---:|---:|---:|
| Happy | lock | 147863 | n/a | 2 | 15.871 |
| Happy | claimBySig | 69713 | n/a | 1 | 9.318 |
| Recovery | lock | 147863 | n/a | 2 | 10.803 |
| Recovery | 7702+4337 claimSelf | 512222 | 374343 | 1 | 8.169 |

- Happy path gas: **217576** (lock + claimBySig)
- Escape-hatch outer gas: **660085** (lock + sponsored 7702/4337 claimSelf)
- Recovery UserOperation actual gas cost: **8099502074902041 wei** (**0.008099502074902041 ETH**)
- Happy lock-confirmation to claim-confirmation interval: **12 seconds**
- Happy-path recipient token slot before this run: **already initialized (non-zero balance)**

Transactions:

- Happy lock: [`0xf7c54a387dcb9753f0b9be7165cdda25c5ea1f18f500aaac7cbb716d43aed091`](https://dora.plataberget.ethpandaops.io/tx/0xf7c54a387dcb9753f0b9be7165cdda25c5ea1f18f500aaac7cbb716d43aed091)
- Happy claim: [`0xd67f584931e441267361bf3624f35ce66f030456eb37eae5f312e2ddee58b679`](https://dora.plataberget.ethpandaops.io/tx/0xd67f584931e441267361bf3624f35ce66f030456eb37eae5f312e2ddee58b679)
- Recovery lock: [`0xa5e6e204e7196f0206c4ff69c2907fd47c3c078fa5b7a3601e5b17d6dd57c011`](https://dora.plataberget.ethpandaops.io/tx/0xa5e6e204e7196f0206c4ff69c2907fd47c3c078fa5b7a3601e5b17d6dd57c011)
- Recovery `handleOps`: [`0x330e4f9b30286ed91325fdfc81d4f6ee54689defeaf5a577225c9a47076cd6f1`](https://dora.plataberget.ethpandaops.io/tx/0x330e4f9b30286ed91325fdfc81d4f6ee54689defeaf5a577225c9a47076cd6f1)
- Recovery UserOperation hash: `0x15c0004f25805d7a0e5b2867429d3d63bd554640b05c6dbf197aacc08a0cf06c`

Validated assertions:

- Both recipients received exactly the requested token amount.
- Both reservations were deleted and aggregate reserved liquidity returned to baseline.
- The recovery claimant held **0 wei before and 0 wei after**.
- Recovery required no prerequisite claimant transaction.
- The paymaster paid gas, the bundler beneficiary received EntryPoint fees, and EIP-7702 delegation was installed.

Approximate chain inclusion is derived from the local submission clock and the inclusion block timestamp, so it remains subject to clock skew. Testnet RPC polling and receipt-observation delays are excluded.

The BTC/adaptor completion in the happy-path run was emulated locally and is not reported as BTC latency. Deployment, initial vault funding, and paymaster funding are excluded from per-swap gas.
