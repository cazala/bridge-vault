# Platåberget Glamsterdam gas report

Chain ID: `7091047534`
Run date: `2026-08-20`

## Deployment

| Contract | Address |
|---|---|
| EntryPoint v0.9 | [`0x71c413Bb5615797878ca8a0994B1A14Fe71C4071`](https://dora.plataberget.ethpandaops.io/address/0x71c413Bb5615797878ca8a0994B1A14Fe71C4071) |
| Simple7702Account | [`0x17D2Ac35aDBA2937509055F0e8cf82Ca2f978d07`](https://dora.plataberget.ethpandaops.io/address/0x17D2Ac35aDBA2937509055F0e8cf82Ca2f978d07) |
| MockUSDT | [`0xf52534062480e6aB51890d1a81c71118B74a1E43`](https://dora.plataberget.ethpandaops.io/address/0xf52534062480e6aB51890d1a81c71118B74a1E43) |
| MuunUSDTVault | [`0x9397F430FAf9aE2760A258579F38F8cC91F9a240`](https://dora.plataberget.ethpandaops.io/address/0x9397F430FAf9aE2760A258579F38F8cC91F9a240) |
| RecoveryPaymaster | [`0xD01F92384cA94EfA95A4D37B9f44b434A3D7Ce95`](https://dora.plataberget.ethpandaops.io/address/0xD01F92384cA94EfA95A4D37B9f44b434A3D7Ce95) |

## Results

| Path | Step | gasUsed | UserOp actual gas | Blocks to confirm | Approx. chain inclusion |
|---|---|---:|---:|---:|---:|
| Happy | lock | 147863 | n/a | 1 | 8.978 |
| Happy | claimBySig | 167633 | n/a | 1 | 8.596 |
| Recovery | lock | 147851 | n/a | 1 | 18.305 |
| Recovery | 7702+4337 claimSelf | 512222 | 374343 | 2 | 7.585 |

- Happy path gas: **315496** (lock + claimBySig)
- Escape-hatch outer gas: **660073** (lock + sponsored 7702/4337 claimSelf)
- Recovery UserOperation actual gas cost: **748686130645707 wei** (**0.000748686130645707 ETH**)
- Happy lock-confirmation to claim-confirmation interval: **72 seconds**

Transactions:

- Happy lock: [`0xe9cd34d55bce849599d928d32fdaec721389ca7155fce5a45c4bad78cf5e2190`](https://dora.plataberget.ethpandaops.io/tx/0xe9cd34d55bce849599d928d32fdaec721389ca7155fce5a45c4bad78cf5e2190)
- Happy claim: [`0xa7b46279d523871a85a997f7a80fc0c7b9c4ae8151c17d8f7e5708ebfa7af76e`](https://dora.plataberget.ethpandaops.io/tx/0xa7b46279d523871a85a997f7a80fc0c7b9c4ae8151c17d8f7e5708ebfa7af76e)
- Recovery lock: [`0x5449049cf99bd2b37ee494a999a691bae315e160d40673fc224fc1d9c7ef4faf`](https://dora.plataberget.ethpandaops.io/tx/0x5449049cf99bd2b37ee494a999a691bae315e160d40673fc224fc1d9c7ef4faf)
- Recovery `handleOps`: [`0x105681df75ccf70263c7084d28cac4fd844ff6892fefc8be81dff1f1939fa011`](https://dora.plataberget.ethpandaops.io/tx/0x105681df75ccf70263c7084d28cac4fd844ff6892fefc8be81dff1f1939fa011)
- Recovery UserOperation hash: `0x42f28ce89adb253cfe6d90caff537418eb679b2fe5d03eadc74820090deba78d`

Validated assertions:

- Both recipients received exactly the requested token amount.
- Both reservations were deleted and aggregate reserved liquidity returned to baseline.
- The recovery claimant held **0 wei before and 0 wei after**.
- Recovery required no prerequisite claimant transaction.
- The paymaster paid gas, the bundler beneficiary received EntryPoint fees, and EIP-7702 delegation was installed.

Approximate chain inclusion is derived from the local submission clock and the inclusion block timestamp, so it remains subject to clock skew. Testnet RPC polling and receipt-observation delays are excluded.

The BTC/adaptor completion in the happy-path run was emulated locally and is not reported as BTC latency. Deployment, initial vault funding, and paymaster funding are excluded from per-swap gas.
