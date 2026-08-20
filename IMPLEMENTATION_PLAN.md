# Muun Lightning ↔ USDT Bridge: Vault Delivery + ERC-4337 Recovery

## Status

Implementation specification / PoC plan.

The atomic swap uses the existing adaptor-signature protocol. This task does **not** redesign that protocol. It implements only the Ethereum USDT delivery layer: a prefunded vault for the happy path and an EIP-7702 + ERC-4337 recovery path if Muun disappears after the BTC side has resolved.

The contracts are PoC/reference code and require production review/audit.

---

## 1. System

For each swap the adaptor protocol defines fresh secp256k1 points/scalars:

```text
T = tG
U = uG
P = T + U = (t + u)G
p = t + u mod n
```

The BTC-side protocol is arranged so that, once Muun takes the BTC, the user can recover the missing scalar and derive `p`. At that point the user controls aggregate EOA `P`.

Instead of sending USDT to `P` and later sweeping it, Muun keeps working inventory in a prefunded vault.

The vault invariant is:

```text
USDT.balanceOf(vault) >= reserved
```

Muun may withdraw only liquidity above `reserved`.

For each swap Muun creates a reservation keyed by a unique `swapId`:

```text
reservation[swapId] = commitment(P, amount, expiry)
reserved += amount
```

No USDT moves at lock time.

---

## 2. Why the vault

Previous last leg:

```text
Muun treasury
    ↓ USDT transfer
fresh aggregate EOA P
    ↓ sponsored 7702 sweep
final destination
```

Vault last leg:

```text
prefunded vault
    ↓ one USDT transfer
final destination
```

The aggregate EOA `P` becomes an authorization identity rather than an intermediate token holder. This removes the fresh USDT balance at `P`, which is particularly expensive under Glamsterdam state-growth pricing, and removes 7702 from the normal path.

---

## 3. Contract 1: `MuunUSDTVault`

Responsibilities:

- hold prefunded USDT;
- track total `reserved` liquidity;
- bind each `swapId` to claimant `P`, amount and expiry;
- prevent owner withdrawals from touching reserved liquidity;
- support safe relayed claims in normal operation;
- support direct/self claims for recovery;
- release expired reservations without moving USDT.

Conceptual state:

```solidity
IERC20 token;
address owner;
uint256 reservedPlusOne;
mapping(bytes32 swapId => bytes32 commitment) reservations;
```

`reservedPlusOne` keeps the aggregate reservation counter non-zero even when no swaps are live.

### Lock

Muun calls:

```solidity
lock(swapId, claimantP, amount, expiry)
```

The vault verifies sufficient free liquidity and writes:

```text
reservations[swapId] = H(P, amount, expiry)
reserved += amount
```

Once confirmed, Muun cannot withdraw that reserved amount.

### Happy path: `claimBySig`

After the BTC-side resolution, the user derives:

```text
p = t + u
P = pG
```

The user signs an EIP-712 claim with `p`:

```text
Claim {
    swapId,
    amount,
    recipient,
    expiry
}
```

The destination is therefore cryptographically fixed by the user.

The user gives only this signature to Muun. It does **not** reveal `p`, so Muun can safely relay it and sponsor the ETH gas.

Muun calls:

```solidity
claimBySig(swapId, amount, recipient, expiry, signatureP)
```

The vault:

1. recovers signer `P`;
2. verifies `reservations[swapId] == H(P, amount, expiry)`;
3. deletes the reservation;
4. decreases `reserved`;
5. transfers USDT directly to `recipient`.

This is the normal production path. It uses neither EIP-7702 nor ERC-4337.

### Recovery/direct path: `claimSelf`

The reservation may also be consumed directly by `P`:

```solidity
claimSelf(swapId, amount, recipient, expiry)
```

The vault treats `msg.sender` as claimant `P` and verifies the reservation belongs to it.

This enables both:

- ultimate fallback: fund `P` with ETH and call the vault directly;
- zero-ETH recovery: use EIP-7702 + ERC-4337 so the call originates from `P` while a paymaster pays gas.

### Refund

After `expiry`, Muun may call:

```solidity
refund(swapId, claimantP, amount, expiry)
```

The vault deletes the reservation and decreases `reserved`. No USDT transfer is required because the funds never left the vault.

Timeout values must remain consistent with the existing adaptor-swap safety rules.

---

## 4. Contract 2: `RecoveryPaymaster`

The RecoveryPaymaster is a narrow ERC-4337 paymaster used only for emergency vault exits.

Use `eth-infinitism/account-abstraction` **v0.9.0** and inherit `BasePaymaster`.

Muun pre-funds its EntryPoint ETH deposit:

```text
Muun ETH → EntryPoint.depositTo(RecoveryPaymaster)
```

A bundler fronts the outer transaction gas and is reimbursed in ETH by EntryPoint from that deposit. The user needs zero ETH.

The paymaster accepts only a UserOperation shaped as:

```text
sender = P

Simple7702Account.execute(
    target = MuunUSDTVault,
    value = 0,
    data = MuunUSDTVault.claimSelf(
        swapId,
        amount,
        recoveryRecipient,
        expiry
    )
)
```

During validation it must check on-chain:

- target is exactly the configured vault;
- ETH value is zero;
- inner selector is exactly `claimSelf`;
- recipient is non-zero;
- the reservation exists;
- reservation claimant is exactly `userOp.sender`;
- `maxCost` is below a configured emergency cap.

EntryPoint separately asks `Simple7702Account` to validate the UserOperation using private key `p` of EOA `P`.

The paymaster returns empty context: no `postOp`, no USDT fee, no Muun API authorization.

---

## 5. Standard infrastructure

Not custom Muun contracts:

- ERC-4337 EntryPoint v0.9;
- `Simple7702Account` from `eth-infinitism/account-abstraction` v0.9.0;
- production USDT / `MockUSDT` for the PoC.

Canonical v0.9 EntryPoint address:

```text
0x433709009B8330FDa32311DF1C2AFA402eD8D009
```

Do not assume it is deployed on Platåberget. Check `eth_getCode`; if missing, deploy the pinned v0.9 reference EntryPoint and a compatible `Simple7702Account` implementation.

---

## 6. Platåberget Glamsterdam testnet

```text
RPC:      https://rpc.plataberget.ethpandaops.io
Faucet:   https://faucet.plataberget.ethpandaops.io
Explorer: https://dora.plataberget.ethpandaops.io
Chain ID: 7091047534
```

Use this network specifically to measure the design under current Glamsterdam gas rules.

Deploy a 6-decimal `MockUSDT`; do not use a production USDT address.

Pin dependencies:

```text
Solidity:                0.8.28 or compatible
OpenZeppelin contracts:  pinned v5.x
account-abstraction:     v0.9.0
viem:                    pinned version
```

---

## 7. Deployment

Prepare faucet-funded EOAs for:

- deployer;
- Muun/system owner and normal relayer;
- test bundler.

The aggregate EOA `P` used by the recovery test must have **zero ETH**.

Deploy/resolve in this order:

1. EntryPoint v0.9;
2. `Simple7702Account` implementation;
3. `MockUSDT`;
4. `MuunUSDTVault`;
5. `RecoveryPaymaster`.

Fund the vault with mock USDT and fund the RecoveryPaymaster's EntryPoint deposit with faucet ETH.

---

## 8. Test 1 — happy path

### Purpose

Measure the normal vault delivery path after the adaptor swap gives the user control of `p`.

### Flow

1. Generate fresh `t`, `u`, `T`, `U`, `P` and `p` locally, or reuse the existing adaptor-signature PoC and expose its recovered scalar.
2. Generate a random `swapId`.
3. Muun submits:

```solidity
vault.lock(swapId, P, amount, expiry)
```

4. Wait for confirmation.
5. Emulate/execute the BTC-side completion that gives the user `p=t+u`.
6. User signs the EIP-712 claim for the chosen final recipient.
7. Muun relays:

```solidity
vault.claimBySig(swapId, amount, recipient, expiry, signatureP)
```

8. Assert:

```text
recipient USDT increased by amount
reserved decreased by amount
reservations[swapId] == 0
Muun never received p
```

### Metrics

Record for both `lock` and `claimBySig`:

- transaction hash;
- `gasUsed`;
- submission time;
- confirmation block and timestamp;
- observed seconds to inclusion.

Also report the interval from lock confirmation to claim confirmation. If BTC/adaptor completion is emulated, report it separately and do not present it as real BTC latency.

---

## 9. Test 2 — emergency exit with EIP-7702 + ERC-4337

### Purpose

Prove that a user who has recovered `p` can claim reserved USDT even if Muun's normal backend/relayer is unavailable and EOA `P` holds zero ETH.

### Setup

Create a fresh reservation and assert:

```text
eth_getBalance(P) == 0
reservation is live and claimant == P
RecoveryPaymaster EntryPoint deposit > maximum UserOp cost
```

### 7702 + UserOperation

Using private key `p`:

1. sign an EIP-7702 authorization delegating `P` to `Simple7702Account`;
2. build one ERC-4337 UserOperation from sender `P` calling:

```text
Simple7702Account.execute(
    vault,
    0,
    vault.claimSelf(swapId, amount, recoveryRecipient, expiry)
)
```

3. set `RecoveryPaymaster` as paymaster;
4. sign the UserOperation with `p`.

There must be no prerequisite transaction and no ETH funding of `P`.

### Test bundler

A public ERC-4337 bundler may not support Platåberget, so the first PoC should use a faucet-funded `testBundler` EOA and directly submit:

```text
EntryPoint.handleOps([userOp], bundlerBeneficiary)
```

with the required EIP-7702 authorization list attached to the outer transaction.

This tests the actual EntryPoint, account validation, paymaster validation, 7702 delegation and vault recovery. It intentionally does not test public UserOp discovery.

Optionally repeat later using an open-source bundler such as Alto pointed at this chain and EntryPoint.

### Assertions

```text
P ETH before == 0
P ETH after  == 0

recoveryRecipient USDT increased by amount
reserved decreased by amount
reservations[swapId] == 0

RecoveryPaymaster EntryPoint deposit decreased
bundler beneficiary received EntryPoint fees
```

The paymaster must reject at least:

- target other than the configured vault;
- selector other than `claimSelf`;
- reservation belonging to another sender;
- wrong amount / swapId / expiry;
- non-zero ETH value;
- `maxCost` above the configured cap.

### Metrics

Record:

- outer `handleOps` transaction hash and `gasUsed`;
- UserOperation hash;
- `actualGasCost` / `actualGasUsed` from EntryPoint events when available;
- paymaster EntryPoint deposit before and after;
- P ETH before and after;
- submission and confirmation timestamps;
- observed seconds to inclusion.

Use `debug_traceTransaction` if the network exposes it; otherwise report receipt and EntryPoint event data.

---

## 10. Gas report

Produce a final Markdown table:

| Path | Step | gasUsed | UserOp actual gas | Blocks to confirm | Seconds |
|---|---|---:|---:|---:|---:|
| Happy | lock | ... | n/a | ... | ... |
| Happy | claimBySig | ... | n/a | ... | ... |
| Recovery | lock | ... | n/a | ... | ... |
| Recovery | 7702+4337 claimSelf | ... | ... | ... | ... |

Summarize:

```text
happy path gas = lock + claimBySig
escape-hatch gas = lock + sponsored 7702/4337 claimSelf
```

Keep deployment, initial vault funding and paymaster funding/staking separate from per-swap gas.

Do not convert gas to USD unless requested separately.

---

## 11. Possible future optimization: reusable reservation slots

The PoC intentionally uses the simplest model: a fresh `reservations[swapId]` storage entry for every swap, deleted on claim/refund.

If post-Glamsterdam lock cost matters enough, this can later be replaced with a bounded pool of non-zero reusable physical slots. After each slot has been initialized once, subsequent reservations would rewrite existing storage instead of creating a fresh storage location.

Under the current EIP-8037 parameters, creating a new storage slot carries roughly:

```text
64 state bytes × 1,530 gas/byte ≈ 97,920 state gas
```

So a reusable-slot design could save **on the order of ~98k state gas per lock after warm-up**, minus small slot-management overhead. This is an estimate only and does not need to be measured in this PoC.

---

## 12. Acceptance criteria

- [ ] Contracts compile against pinned ERC-4337 v0.9.0 dependencies.
- [ ] Unit tests cover reservation, withdrawal invariant, relayed claim, self-claim, timeout refund and replay/parameter mutation failures.
- [ ] Paymaster tests prove arbitrary calls cannot be sponsored.
- [ ] Contracts are deployed on Platåberget chain ID `7091047534`.
- [ ] Happy path runs end-to-end with `lock` then `claimBySig`.
- [ ] Happy path uses one USDT transfer per successful swap.
- [ ] Recovery path succeeds with `P` holding zero ETH before and after.
- [ ] Recovery gas is paid from the RecoveryPaymaster EntryPoint deposit.
- [ ] Final report contains per-step gas and observed latency for both paths.
