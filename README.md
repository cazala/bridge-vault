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
| `RecoveryPaymaster` | [`0xa2C846b9979a7144a9cFB0CCAC787BCc0923000E`](https://dora.plataberget.ethpandaops.io/address/0xa2C846b9979a7144a9cFB0CCAC787BCc0923000E) |

At deployment, the vault received `1,000,000` 6-decimal mUSDT. The current paymaster has a `0.1 ETH` EntryPoint deposit and a `0.05 ETH` maximum declared cost per UserOperation.

## Measured results

These are observed receipt and EntryPoint-event values from one live run, not estimates:

| Path | Step | Gas used | UserOp actual gas | Blocks | Approx. chain inclusion |
|---|---|---:|---:|---:|---:|
| Happy | `lock` | 147,863 | n/a | 2 | 15.871 s |
| Happy | `claimBySig` | 69,713 | n/a | 1 | 9.318 s |
| Recovery | `lock` | 147,863 | n/a | 2 | 10.803 s |
| Recovery | EIP-7702 + ERC-4337 `claimSelf` | 512,222 | 374,343 | 1 | 8.169 s |

- Happy-path total with an already-initialized recipient token balance: **217,576 gas**.
- Emergency-path total, including its lock: **660,085 outer transaction gas**.
- Paymaster charge for the recovery UserOperation: **8,099,502,074,902,041 wei** (`0.008099502074902041 ETH`).
- Happy lock-confirmation to claim-confirmation interval: **12 seconds**.
- The emergency claimant held **0 ETH before and after**, while the paymaster paid gas and the bundler beneficiary received the EntryPoint fees.
- Both paths delivered exactly `10 mUSDT`, deleted the reservation and returned aggregate reserved liquidity to its baseline.

The first run into a zero-balance recipient used `167,633` gas for `claimBySig`; this repeat run used `69,713`. The exact `97,920` gas difference is the Glamsterdam state-growth charge avoided when the recipient's token balance slot is already initialized. The `lock` cost remained essentially unchanged because each swap still creates a fresh reservation slot.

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
