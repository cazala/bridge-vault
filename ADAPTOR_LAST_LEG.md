# Adaptor-signature delivery through a prefunded USDT vault

The adaptor-signature atomic swap remains unchanged. This design replaces only its Ethereum **last leg**.

The previous path sent USDT to the fresh aggregate address `P = T + U`, then swept it to the user's final destination once the user derived the private key `p = t + u`. That requires two token movements and initializes a fresh USDT balance at `P`, which Glamsterdam penalizes heavily.

Instead, Muun keeps USDT in a prefunded vault. The vault reserves the swap amount against `P`, and once the user derives `p`, they sign a destination-bound claim. Muun can safely relay that signature because it reveals neither `p` nor the BTC-side secret.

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
