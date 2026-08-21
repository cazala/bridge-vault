# Adaptor-signature delivery through a prefunded USDT vault

The adaptor-signature atomic swap remains unchanged. This design replaces only its Ethereum **last leg**.

The previous path sent USDT to the fresh aggregate address `P = T + U`, then swept it to the user's final destination once the user derived the private key `p = t + u`. That requires two token movements and initializes a fresh USDT balance at `P`, which Glamsterdam penalizes heavily.

Instead, Muun keeps USDT in a prefunded vault. The vault reserves the swap amount against `P`, and once the user derives `p`, they sign a destination-bound claim. Muun can safely relay that signature because it reveals neither `p` nor the BTC-side secret.

## PoC validation status

This last-leg design was implemented and exercised end-to-end on Platåberget Glamsterdam on 2026-08-20. The run validated both the relayed happy path and the zero-ETH EIP-7702 + ERC-4337 emergency exit.

The adaptor/BTC completion was emulated locally, so the measured times below cover only Platåberget transaction inclusion. They are a single congested-devnet sample, not protocol latency guarantees.

### Deployed contracts

| Contract | Address |
|---|---|
| EntryPoint v0.9 | [`0x71c413Bb5615797878ca8a0994B1A14Fe71C4071`](https://dora.plataberget.ethpandaops.io/address/0x71c413Bb5615797878ca8a0994B1A14Fe71C4071) |
| `Simple7702Account` | [`0x17D2Ac35aDBA2937509055F0e8cf82Ca2f978d07`](https://dora.plataberget.ethpandaops.io/address/0x17D2Ac35aDBA2937509055F0e8cf82Ca2f978d07) |
| `MockUSDT` | [`0xf52534062480e6aB51890d1a81c71118B74a1E43`](https://dora.plataberget.ethpandaops.io/address/0xf52534062480e6aB51890d1a81c71118B74a1E43) |
| `MuunUSDTVault` | [`0x9397F430FAf9aE2760A258579F38F8cC91F9a240`](https://dora.plataberget.ethpandaops.io/address/0x9397F430FAf9aE2760A258579F38F8cC91F9a240) |
| `RecoveryPaymaster` | [`0xD01F92384cA94EfA95A4D37B9f44b434A3D7Ce95`](https://dora.plataberget.ethpandaops.io/address/0xD01F92384cA94EfA95A4D37B9f44b434A3D7Ce95) |

The canonical v0.9 EntryPoint address had no code on the network, so the PoC deployed the pinned `eth-infinitism/account-abstraction` v0.9.0 implementation. The vault was initialized with `1,000,000 mUSDT`; the paymaster was funded with a `0.1 ETH` EntryPoint deposit.

### Results

| Path | Step | Gas used | UserOp actual gas | Blocks | Approx. chain inclusion |
|---|---|---:|---:|---:|---:|
| Happy | `lock` | 147,863 | n/a | 1 | 8.978 s |
| Happy | `claimBySig` | 167,633 | n/a | 1 | 8.596 s |
| Recovery | `lock` | 147,851 | n/a | 1 | 18.305 s |
| Recovery | EIP-7702 + ERC-4337 `claimSelf` | 512,222 | 374,343 | 2 | 7.585 s |

The happy path used **315,496 gas** in total. The emergency path used **660,073 outer transaction gas** including its lock. EntryPoint charged the recovery UserOperation **748,686,130,645,707 wei** (`0.000748686130645707 ETH`) to the paymaster.

Each transaction landed within one or two blocks; comparing the local submission time with the inclusion block timestamp gives approximately 8–18 seconds. Testnet RPC polling and receipt-observation delays are excluded from these results.

The live assertions confirmed that:

- both paths transferred exactly `10 mUSDT` to the selected destination;
- each reservation was deleted and `reserved` returned to its baseline;
- the emergency claimant had `0 ETH` before and after recovery;
- no prerequisite claimant transaction was needed;
- the paymaster deposit decreased, the bundler beneficiary received EntryPoint fees, and the EIP-7702 delegation was installed.

These results support the core design claim: the normal path needs one final token transfer, while the emergency path remains possible without funding the fresh aggregate EOA.

## Happy path

Muun reserves:

```text
reservation[swapId] = H(P, amount, expiry)
reserved += amount
```

No USDT moves.

After the adaptor swap resolves, the user derives:

```text
p = t + u
P = pG
```

and signs:

```text
Claim {
    swapId,
    amount,
    recipient,
    expiry
}
```

with `p`.

Muun pays normal Ethereum gas and relays the signed claim. The vault verifies signer `P`, consumes the reservation and performs:

```text
Vault → USDT.transfer(final destination)
```

So the normal last leg becomes **one USDT transfer**, with no funding of the fresh aggregate EOA and no 7702 sweep.

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    actor M as Muun
    participant V as USDT Vault
    participant D as Destination

    Note over U,M: adaptor-signature swap setup already completed
    M->>V: lock(swapId, amount, P)
    Note over U,M: BTC-side resolution lets User derive p = t + u
    Note over U: sign destination-bound claim with p
    U->>M: signed claim
    M->>V: claimBySig(...)
    V->>D: USDT.transfer(destination, amount)
```

## Why the signature is safe to relay

The signed claim is an authorization, not the scalar secret used by the adaptor protocol.

Muun cannot derive `p`, change the destination, or use the signature to take the BTC. Its only useful action is to submit the exact payout authorized by the user.

This is the important difference from an HTLC preimage, where handing the claim secret to the BTC counterparty would also give that counterparty the secret needed to take the BTC before the USDT transaction is guaranteed to land.

## Emergency recovery

If Muun disappears after the BTC side resolves, the user already has `p` and therefore controls EOA `P`.

The recovery tool signs an EIP-7702 authorization delegating `P` to `Simple7702Account`, then signs one ERC-4337 UserOperation calling:

```text
Simple7702Account.execute(
    Vault,
    0,
    Vault.claimSelf(swapId, amount, recoveryDestination, expiry)
)
```

A dedicated `RecoveryPaymaster`, pre-funded by Muun with ETH in EntryPoint, sponsors only valid emergency claims for live reservations belonging to the UserOperation sender `P`.

The bundler is reimbursed in ETH by EntryPoint from the paymaster deposit. The user needs no ETH.

```mermaid
sequenceDiagram
    autonumber
    actor U as Recovery Tool
    participant B as 4337 Bundler
    participant E as EntryPoint
    participant P as RecoveryPaymaster
    participant V as USDT Vault
    participant D as Destination

    Note over U: derive p = t + u
    Note over U: sign 7702 authorization + UserOperation
    U->>B: eth_sendUserOperation
    B->>E: handleOps(...)
    E->>P: validatePaymasterUserOp()
    P-->>E: sponsor
    E->>V: P.execute → claimSelf(...)
    V->>D: USDT.transfer(destination, amount)
    E-->>B: reimbursed in ETH
```

If 4337 infrastructure is unavailable, possession of `p` remains the final escape hatch: the user can fund `P` with ETH and call `claimSelf` directly.

## Post-Glamsterdam optimization

For simplicity, the initial vault uses a fresh `reservations[swapId]` storage entry for each swap.

A later optimization could use a bounded pool of non-zero reusable reservation slots. Under the current EIP-8037 parameters, avoiding creation of a new storage slot after warm-up could save roughly **~98k state gas per lock**, minus small slot-management overhead. This optimization is not required for the initial design or PoC.
