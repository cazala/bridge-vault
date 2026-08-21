# Muun bridge vault PoC

Minimal Foundry PoC for measuring two USDT delivery paths on Platåberget Glamsterdam:

1. Happy path: `lock` followed by a relayed EIP-712 `claimBySig`.
2. Emergency path: `lock` followed by a zero-ETH EIP-7702 + ERC-4337 `claimSelf`, sponsored by `RecoveryPaymaster`.

The adaptor-signature protocol itself is emulated. The report does not present that step as BTC latency.

The last-leg design and security rationale are documented in [`ADAPTOR_LAST_LEG.md`](ADAPTOR_LAST_LEG.md).

## Live PoC deployment

The deployment below was verified on Platåberget on 2026-08-20 (chain ID `7091047534`). Platåberget did not have code at the canonical ERC-4337 v0.9 EntryPoint address, so the deployment includes the pinned v0.9.0 EntryPoint used by this PoC.

| Contract | Address |
|---|---|
| EntryPoint v0.9 | [`0x71c413Bb5615797878ca8a0994B1A14Fe71C4071`](https://dora.plataberget.ethpandaops.io/address/0x71c413Bb5615797878ca8a0994B1A14Fe71C4071) |
| `Simple7702Account` | [`0x17D2Ac35aDBA2937509055F0e8cf82Ca2f978d07`](https://dora.plataberget.ethpandaops.io/address/0x17D2Ac35aDBA2937509055F0e8cf82Ca2f978d07) |
| `MockUSDT` | [`0xf52534062480e6aB51890d1a81c71118B74a1E43`](https://dora.plataberget.ethpandaops.io/address/0xf52534062480e6aB51890d1a81c71118B74a1E43) |
| `MuunUSDTVault` | [`0x9397F430FAf9aE2760A258579F38F8cC91F9a240`](https://dora.plataberget.ethpandaops.io/address/0x9397F430FAf9aE2760A258579F38F8cC91F9a240) |
| `RecoveryPaymaster` | [`0xD01F92384cA94EfA95A4D37B9f44b434A3D7Ce95`](https://dora.plataberget.ethpandaops.io/address/0xD01F92384cA94EfA95A4D37B9f44b434A3D7Ce95) |

At deployment, the vault received `1,000,000` 6-decimal mUSDT and the paymaster received a `0.1 ETH` EntryPoint deposit.

## Measured results

These are observed receipt and EntryPoint-event values from one live run, not estimates:

| Path | Step | Gas used | UserOp actual gas | Blocks | Approx. chain inclusion |
|---|---|---:|---:|---:|---:|
| Happy | `lock` | 147,863 | n/a | 1 | 8.978 s |
| Happy | `claimBySig` | 167,633 | n/a | 1 | 8.596 s |
| Recovery | `lock` | 147,851 | n/a | 1 | 18.305 s |
| Recovery | EIP-7702 + ERC-4337 `claimSelf` | 512,222 | 374,343 | 2 | 7.585 s |

- Happy-path total: **315,496 gas**.
- Emergency-path total, including its lock: **660,073 outer transaction gas**.
- Paymaster charge for the recovery UserOperation: **748,686,130,645,707 wei** (`0.000748686130645707 ETH`).
- Happy lock-confirmation to claim-confirmation interval: **72 seconds**.
- The emergency claimant held **0 ETH before and after**, while the paymaster paid gas and the bundler beneficiary received the EntryPoint fees.
- Both paths delivered exactly `10 mUSDT`, deleted the reservation and returned aggregate reserved liquidity to its baseline.

The transactions were included in the expected one or two blocks, approximately 8–18 seconds after submission according to the blocks' timestamps. Approximate inclusion uses the local submission clock and block timestamp and is therefore subject to clock skew. Testnet RPC polling and receipt-observation delays are excluded from the results.

See [`reports/GAS_REPORT.md`](reports/GAS_REPORT.md) for the generated summary.

## Setup

Install the pinned dependencies:

```sh
npm ci
cp .env.example .env
```

The example environment contains the public addresses for the live PoC deployment. To run against it, provide the private key controlling its configured Muun owner and a faucet-funded test bundler. To deploy a fresh instance, provide faucet-funded deployer, Muun owner/relayer and test-bundler accounts, then replace the example deployment addresses with the new output. Never commit `.env`.

The deployment script checks the canonical v0.9 EntryPoint address for code. If it is empty, it deploys the pinned `eth-infinitism/account-abstraction` v0.9.0 EntryPoint instead.

```sh
npm run deploy:plataberget
```

Copy the five printed deployment addresses into `.env`. In particular, replace `ENTRY_POINT_ADDRESS` when the script deploys a non-canonical EntryPoint.

## Run both measurements

Set `RECIPIENT_ADDRESS` and `RECOVERY_RECIPIENT_ADDRESS`, then run:

```sh
npm run poc
```

The runner:

- generates fresh aggregate claimants in memory unless claimant keys are explicitly supplied;
- asserts the recovery claimant has zero ETH;
- submits and times `lock` and `claimBySig`;
- creates the EIP-7702 authorization and signed packed UserOperation;
- submits `EntryPoint.handleOps` from the faucet-funded test bundler;
- verifies token delivery, reservation deletion, zero claimant ETH, paymaster debit, bundler reimbursement, and installed delegation;
- writes raw results to ignored JSON files in `reports/` and the final table to `reports/GAS_REPORT.md`.

Deployment, initial vault funding, and paymaster funding are kept separate from per-swap gas.

## Pinned stack

- Solidity 0.8.28
- Foundry 1.7.1, Prague EVM
- OpenZeppelin Contracts 5.4.0
- `eth-infinitism/account-abstraction` v0.9.0
- viem 2.33.3

These contracts are reference/PoC code and are not audited for production use.
