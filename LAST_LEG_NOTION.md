# Adaptor-signature delivery through a prefunded USDT vault

*Self-contained edition, generated from the specification kept alongside the implementation — edit it there rather than this copy. All measurement data is reproduced in the appendix.*

The adaptor-signature atomic swap is unchanged by anything here. What this specifies is
only its **last leg**: how USDT actually reaches the user once the BTC side resolves, on
Ethereum and on TRON.

Both chains share one design. Muun keeps USDT in a prefunded vault; the vault reserves
the swap amount against the fresh aggregate address `P = T + U`; and once the user
derives `p = t + u` they sign a destination-bound claim that Muun can safely relay,
because it reveals neither `p` nor the BTC-side secret. The normal last leg is therefore
**one USDT transfer**, with no funding of `P` and no sweep.

They diverge only on the **emergency exit** — what the user can do if Muun disappears after
the BTC side resolves. Ethereum uses EIP-7702 plus ERC-4337 with a dedicated paymaster. TRON
has neither, but has something better suited: sponsorship is a native property of its
resource model rather than a contract-level convention.

| | Ethereum | TRON |
|---|---|---|
| Status | measured PoC, Plataberget Glamsterdam | measured PoC, Nile |
| Reservation model | `reservation[swapId] = H(P, amount, expiry)` | identical |
| Claim authorization | EIP-712 `Claim` signed by `p` | TIP-712 `Claim` signed by `p` |
| Happy path | Muun relays `claimBySig` | identical |
| Emergency exit | EIP-7702 delegation + ERC-4337 UserOp, sponsored by the vault itself | `SponsoredClaimGateway` at `consume_user_resource_percent = 0`, callable by anyone at zero cost |
| Sponsor prefunds | ETH in the vault, reserved per in-flight swap and unwithdrawable | TRX staked for Energy on the gateway's origin account |
| Funding assured at swap time | **yes** — `lock` reverts unless the exit budget is present | no — the sponsor's Energy can be depleted or switched off |
| Sponsor's worst-case loss | ETH from the deposit | Energy only - staked TRX is never burned |
| Third parties needed at claim time | a bundler | none |
| Emergency claimant needs | nothing | one activated relay account, 1.1 TRX once per user |

The full measurement reports for both chains, and the cost breakdown behind every
dollar figure quoted here, are reproduced in the appendix at the end of this document.

## Cost at a glance

Measured on both chains, priced at 30-day medians (ETH $1912.27,
TRX $0.332, Ethereum gas 0.125 gwei):

| Path | Ethereum gas | cost | TRON Energy | cost | Borne by |
|---|---:|---:|---:|---:|---|
| Happy path, warm recipient | 227,393 | $0.054 | 61,661 | $2.38 | Muun |
| Happy path, cold recipient | 325,313 | $0.078 | 76,661 | $2.87 | Muun |
| Emergency exit | 637,406 | $0.152 | 77,731 | $2.91 | the sponsor — never the user |

**The emergency exit never costs the user anything** on either chain — those figures are what
the sponsoring party spends. If a user ever pays for their own exit, the TRON floor is
**5.41 TRX (~$1.80)** — the claim alone, since the `lock` in the
rows above is Muun's, paid when the swap was set up.

Two caveats worth carrying into the detail. Ethereum's number is the volatile one — gas ran
0.125 gwei at p50 but 7.372 at p99, a 59x spread traversable within a day, which at p99 puts
the happy path at $3.21 rather than $0.054. TRON has no fee market at all, so its cost is flat.
And the Ethereum gas figures come from a Glamsterdam devnet, so they price *once Glamsterdam
ships*, not today. Full breakdown under **What it costs**.

---

# Ethereum

The obvious way to deliver would be to send USDT to the fresh aggregate address `P` and let
the user sweep it onward once they derive `p`. That costs two token movements and
initializes a fresh USDT balance at `P`, which Glamsterdam penalizes heavily. The vault
below avoids both.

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

The adaptor construction is what links the two legs: whichever side takes its leg
necessarily leaks the scalar the other side needs. Settling the BTC side is what puts the
user in possession of `p = t + u`, and therefore in control of `P`.

The signed claim is **not** that scalar. It is an authorization over
`(swapId, amount, recipient, expiry)`, bound to a destination the user chose, and it is
computationally unrelated to recovering `p` from it.

So handing the claim to Muun gives Muun exactly one useful action: submitting the payout
the user already authorized. It cannot derive `p`, cannot redirect the funds to a different
recipient, cannot replay the claim against another reservation, and cannot use it to move
anything on the BTC side.

That asymmetry is the whole reason the relayed happy path is safe. The user surrenders an
instruction, not the secret that the cross-chain link depends on.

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

**The vault is its own paymaster.** One contract holds the USDT and the ETH, implements
`IPaymaster`, and sponsors only valid emergency claims for live reservations belonging to the
UserOperation sender `P`. The bundler is reimbursed in ETH by EntryPoint from the vault's
deposit. The user needs no ETH.

```mermaid
sequenceDiagram
    autonumber
    actor U as Recovery Tool
    participant B as 4337 Bundler
    participant E as EntryPoint
    participant V as USDT Vault<br/>(also the paymaster)
    participant D as Destination

    Note over U: derive p = t + u
    Note over U: sign 7702 authorization + UserOperation
    U->>B: eth_sendUserOperation
    B->>E: handleOps(...)
    E->>V: validatePaymasterUserOp()
    V-->>E: sponsor
    E->>V: P.execute → claimSelf(...)
    V->>D: USDT.transfer(destination, amount)
    E-->>B: reimbursed in ETH from the vault's deposit
```

If 4337 infrastructure is unavailable, possession of `p` remains the final escape hatch: the user can fund `P` with ETH and call `claimSelf` directly.

## The funding guarantee

Merging the paymaster into the vault exists to answer one question: *when you enter a swap, is
the ETH that will pay for your emergency exit actually there?* With a separate paymaster it was
not answerable — Muun could withdraw the deposit at any time, other users' exits could drain it,
or it could simply be left to run dry.

The merged vault enforces an invariant at the only place it can be established, `lock`:

```text
address(this).balance + entryPoint.balanceOf(vault)
    >= (inFlight + 2) * EMERGENCY_EXIT_COST
```

One budget for the swap being opened, one for every other live reservation, and one standing
reserve explained under **The paid top-up**. **A swap cannot be opened unless its
exit is funded**, and the ETH cannot then be withdrawn out from under it: every ETH exit path —
the contract balance, the EntryPoint deposit, and the stake — is gated by the same inequality.
That required implementing `IPaymaster` directly rather than inheriting `BasePaymaster`, whose
`withdrawTo` and `unlockStake` are `onlyOwner` but **not `virtual`** and so cannot be gated.

`lock` performs no deposit of its own. It reads the EntryPoint balance and reverts only when the
ETH does not exist at all; when it exists but sits in the contract rather than the deposit, a
permissionless `topUp()` moves it. That keeps the hot path a read: **`lock` went from 147,863 to
157,377 gas, +9,514, or 6.4%** — a cold cross-contract read, which is irreducible because
EntryPoint debits the deposit without notifying the vault.

### The paid top-up

Nothing would compel a stranger to spend gas repairing the deposit, so the contract pays them.
`topUp()` is free for Muun at any time; for anyone else it unlocks once a heartbeat goes stale,
and pays a bounty. The heartbeat is the timestamp of the last `lock`, packed into the accounting
word that `lock` already writes, so it costs **zero extra SSTOREs** and needs no keeper
transaction while Muun is operating. A stale heartbeat *is* the on-chain evidence that Muun
stopped.

**One top-up is enough for everyone.** Once Muun goes silent, `inFlight` is frozen at `N`, and the
lock invariant guarantees `balance + deposit >= N * COST`. A single `topUp` moves the difference,
and that transfer is possible exactly when the invariant holds. So the repair is one-shot, which
is why one extra `COST` of standing reserve funds it rather than one per swap. Two guards keep it
honest: the bounty is paid only if the call actually moved ETH, and never if paying it would drop
the backing below `inFlight * COST`.

Because EntryPoint debits the paymaster *before* validation runs, a UserOperation cannot depend on
a top-up inside the same `handleOps`; the top-up must land first, which is exactly what a
bounty-seeking searcher would submit.

A non-owner calling `topUp()` before the interval elapses reverts, and the deposit is left
untouched. That is deliberate — the bounty is not payable yet — but it is not the only route:
`EntryPoint.depositTo(vault)` is itself permissionless, so anyone willing to forgo the bounty can
fund the deposit directly at any time. Recovery tooling should know both paths.

### What stops one user spending another's budget

The paymaster does not choose the code that executes the exit — `P` signs its own 7702
authorization — so three checks bound what any single claimant can consume:

- **The delegate is pinned.** The sender's first 23 code bytes must equal
  `0xef0100 ++ Simple7702Account`. Without this, `P` could delegate to a contract that burns the
  whole call gas limit and reverts, leaving the reservation intact and repeating indefinitely.
- **Every gas dimension is capped, not just their product.** EntryPoint adds
  `preVerificationGas` to the charge *verbatim*, and the unused-gas penalty covers only
  `callGasLimit` and `paymasterPostOpGasLimit`. A cap on `maxCost` alone therefore lets a
  self-bundling claimant inflate `preVerificationGas`, pin the charged price with an uncapped
  priority fee, and extract the whole budget on an otherwise honest, *successful* exit. So
  `preVerificationGas`, `verificationGasLimit`, `callGasLimit`,
  `paymasterVerificationGasLimit` and `maxPriorityFeePerGas` are each capped, and
  `paymasterPostOpGasLimit` must be zero.
- **`userOp.nonce` must be 0.** EntryPoint increments the nonce during validation, so this allows
  exactly one sponsored operation per `P` — and `P = T + U` is fresh per swap. It costs nothing:
  a per-swap "sponsorship consumed" flag would have to be written during validation, and
  `IPaymaster` warns that bundlers reject paymasters that change state there.

Together these give the invariant that actually holds, which is *not* `deposit >= inFlight * COST`
— that breaks the moment a sponsored operation is charged while `inFlight` is unchanged:

> `balance + deposit >= unsponsoredInFlight * EMERGENCY_EXIT_COST`

Each swap draws at most once and at most `COST`, so after `k` draws the remaining reservations
still hold their full budgets.

### Sizing, and the one hole that remains

`EMERGENCY_EXIT_COST` must cover the EntryPoint **prefund** — the sum of all five gas limits times
`maxFeePerGas`, debited before validation — not the actual cost. It is expressed as
`EXIT_GAS_ENVELOPE × MAX_SPONSORED_FEE_PER_GAS`, deployed here as `700,000 × 50 gwei =
0.035 ETH` per in-flight swap.

That capital is **locked, not spent**, and released as each swap resolves: 50 concurrent swaps
lock 1.75 ETH, 200 lock 7 ETH. For comparison, the TRON locked-delegation option
rejected below (**Possible improvement: locked resource delegation**) costs ~$1,670 *per concurrent
swap*, roughly 25x more.

The hole is that a wei constant only insures up to a gas-price ceiling — 50 gwei here. Above it no
bundler will take the operation and the exit fails on price rather than on funding, leaving the
documented fallback of funding `P` directly. On-chain adaptivity is impossible because `BASEFEE`
is a banned opcode in 4337 validation. See
**Possible improvement: a claim tip**.

## PoC results (Platåberget Glamsterdam)

The Ethereum last leg was implemented and exercised end-to-end on Platåberget Glamsterdam on
2026-08-28, with the merged vault/paymaster. The run validated the relayed happy path, the
zero-ETH EIP-7702 + ERC-4337 emergency exit, and the funding guarantee itself.

The adaptor/BTC completion was emulated locally, so the measured times below cover only
Platåberget transaction inclusion. They are a single congested-devnet sample, not protocol latency
guarantees.

### Deployed contracts

| Contract | Address |
|---|---|
| EntryPoint v0.9 | [`0x71c413Bb5615797878ca8a0994B1A14Fe71C4071`](https://dora.plataberget.ethpandaops.io/address/0x71c413Bb5615797878ca8a0994B1A14Fe71C4071) |
| `Simple7702Account` | [`0x6c1f93cd1bf9598cb4b3497c1ed3198f74e73d29`](https://dora.plataberget.ethpandaops.io/address/0x6c1f93cd1bf9598cb4b3497c1ed3198f74e73d29) |
| `MockUSDT` | [`0x5068a761fed4cd8861154dbef3fde5862c551135`](https://dora.plataberget.ethpandaops.io/address/0x5068a761fed4cd8861154dbef3fde5862c551135) |
| `MuunUSDTVault` (vault + paymaster) | [`0xc7fdd832dda29f96cd89245f772e23f88844d8b0`](https://dora.plataberget.ethpandaops.io/address/0xc7fdd832dda29f96cd89245f772e23f88844d8b0) |

The canonical v0.9 EntryPoint address had no code on the network, so the PoC deployed the pinned
`eth-infinitism/account-abstraction` v0.9.0 implementation. The vault was initialized with
`1,000,000 mUSDT`, staged with `0.5 ETH`, and staked with `0.1 ETH` at a one-day unstake delay —
the paymaster reads its own storage during validation, so ERC-7562 requires it to be staked, and
`lock` refuses new swaps while it is not.

### Results

| Path | Step | Gas used | UserOp actual gas | Blocks | Approx. inclusion |
|---|---|---:|---:|---:|---:|
| Happy | `lock` | 157,377 | n/a | 2 | 11.142 s |
| Happy | `claimBySig` (warm recipient) | 70,016 | n/a | 1 | 8.128 s |
| Recovery | `lock` | 157,377 | n/a | 1 | 5.268 s |
| Recovery | EIP-7702 + ERC-4337 `claimSelf` (warm recipient) | 480,029 | 332,127 | 1 | 7.800 s |

Happy path into an already-initialized recipient balance: **227,393 gas** total; into a fresh one,
**325,313**, the difference being the 97,920-gas Glamsterdam state-growth charge for creating the
recipient's token balance slot. Emergency path including its lock: **637,406** outer gas, for
which EntryPoint charged the vault **0.001140108977849112 ETH** at the run's gas price.

That charge is **3.3% of the 0.035 ETH budget reserved for it** — the reserve is sized for a
50 gwei ceiling, not for the gas price on the day. An earlier run into a *cold* recipient
measured `167,936` for `claimBySig` and `420,255` UserOperation gas, still only 3.4% of the
budget.

`lock` rose from `147,863` before the merge to `157,377`. The **+9,514 gas** is the EntryPoint
deposit read plus the staked check; the in-flight counter and the heartbeat are free, because they
pack into the accounting word `lock` already writes. (`lock` varies by a few gas between runs with
the zero-byte count of a random `swapId`.)

Everything landed within one or two blocks, roughly 5–11 seconds by block timestamp.

### The guarantee, verified on chain

A dedicated verification run exercises the three properties the merge exists to buy,
against the live deployment; its results are in the appendix.

| Property | Result |
|---|---|
| `lock` fails closed when the exit budget does not exist | reverted `SponsorshipUnderfunded` at exactly one wei below the requirement |
| One paid top-up funds every live exit after Muun goes silent | 2 swaps locked with the deposit never topped up; once the heartbeat went stale an unrelated account called `topUp` and the deposit reached the full `0.07 ETH` required |
| The repair is self-motivating | the third party netted **0.005 ETH** against **0.0002 ETH** of gas — a 25x incentive, so it does not depend on goodwill |
| Reservations release without the owner | both were refunded permissionlessly after expiry |

Assertions confirmed in the main run: both paths delivered exactly 10 mUSDT to the chosen
destination; each reservation was deleted and `reserved` and `inFlight` returned to baseline; the
emergency claimant held **0 ETH before and after** with no prerequisite transaction; the vault's
deposit fell by exactly the EntryPoint's `actualGasCost` while the bundler was reimbursed and the
EIP-7702 delegation was installed; the deposit still backed every remaining swap afterwards; and a
second sponsored attempt for the same claimant was declined.

67 Foundry tests cover the same properties off chain, including a fuzzed invariant over
lock/claim/refund/top-up/withdraw sequences, a malicious 7702 delegate, and a self-bundling
claimant maximising every gas dimension the caps allow.

## Post-Glamsterdam optimization

The vault uses a fresh `reservations[swapId]` storage entry for each swap, which is the simple choice rather than the cheapest one.

A later optimization could use a bounded pool of non-zero reusable reservation slots. Under the current EIP-8037 parameters, avoiding creation of a new storage slot after warm-up could save roughly **~98k state gas per lock**, minus small slot-management overhead. It is not required for correctness, and is not implemented here.

The same reasoning is already applied to the accounting word: reserved liquidity, the in-flight
counter and the heartbeat share one slot that is kept permanently non-zero by a `+1` offset, so
the EIP-8037 slot-creation charge is paid once at deployment and every later update is a
modification.

## Expiry is a protocol parameter

The vault's `expiry` is the mirror of the BTC-side adaptor timelock: the user obtains `p` only
when the BTC side settles, and if it does not, Muun ends up controlling `T + U` and reclaims the
liquidity through `refund`. The safety property is therefore *"vault expiry sits safely after the
BTC timelock"* — a relationship between two timelocks that the vault cannot observe, so it is
deliberately **not** enforced in contract code, where any constant would only be a guess at the
BTC side.

It is enforced instead by how Muun picks `expiry`, and by the wallet checking before the BTC point
of no return that the reservation exists **and** that its expiry leaves enough margin for an
emergency exit. The wallet must call `isReservation(...)` there anyway, so the margin check rides
along with one that already exists.

## Possible improvement: a claim tip

Not implemented, recorded because it closes the gas-price ceiling above.

Add a `tip` field to the EIP-712 `Claim` struct and have `claimBySig` pay `amount - tip` to the
recipient and `tip` to `msg.sender`. `claimBySig` is already permissionless and
broadcaster-independent, so this makes relaying profitable for any searcher, with no ETH pool, no
bundler, no stake and no capital locked.

Its real advantage is denomination. The tip is paid in USDT and chosen at claim time, so a user
facing a gas spike simply re-signs at a higher tip — the adaptivity a wei constant fixed at
deployment can never have, given the paymaster cannot read `BASEFEE`. It would turn the Ethereum
story into TRON's: free in the normal case, with a small floor paid out of the payout that depends
on nobody.

---

# TRON

The prefunded-vault structure carries over unchanged; the vault contract is very nearly
portable as-is. What had to be redesigned is the emergency exit, because TRON has neither
EIP-7702 nor a working ERC-4337 ecosystem.

## What carries over, and what does not

### Carries over
**The key is the same object.** TRON addresses are `secp256k1` public keys hashed with
Keccak-256, taking the same trailing 20 bytes as Ethereum; Base58Check and the `0x41` prefix
are presentation, not identity. So `P = pG` yields the same value on both chains, and `ecrecover`
in the TVM returns what `ECDSA.recover` returns.

**The TVM is close enough.** It has tracked Ethereum through Constantinople, Istanbul, London,
Shanghai and Cancun, each behind an `ALLOW_TVM_*` chain parameter, all active on mainnet. `SHA3`
is Keccak-256, `ecrecover` is present, and `CHAINID` returns `0x2b6653dc` (728126428) since
TIP-474 aligned it with `eth_chainId`.

**TIP-712 is EIP-712 with three adjustments**: addresses drop the `0x41` prefix and encode as
`uint160`, `trcToken` is an atomic `uint256`, and the domain `chainId` is
`block.chainid & 0xffffffff`. On mainnet `block.chainid` is already 32 bits, so
`domainSeparator()` evaluates identically on both chains — but the mask should be written
explicitly rather than relied on.

The consequence worth stating plainly: **the Ethereum vault is close to portable as-is.** The
`Claim` struct, reservation commitment, `claimBySig`, `refund` and `reserved()` need no changes.

### Does not carry over
**EIP-7702 does not exist on TRON and cannot.** TRON has no typed-transaction envelope —
transactions are protobuf messages dispatched to actuators (`TriggerSmartContract`,
`TransferContract`, `DelegateResourceContract`, …). There is nowhere to put a delegation
authorization list, and no proposal to add one.

**ERC-4337 is deployable but practically absent.** An EntryPoint would compile, but there is no
alt-mempool and no bundler network, because the fee problem 4337 solves is already solved
natively here.

**Gas becomes two non-fungible resources.** Bandwidth pays for transaction bytes, Energy for TVM
execution; they are metered from separate daily pools and a shortfall in either fails the
transaction.

**Fees are not paid from the sender's balance by default.** They come from the sender's staked
resources, falling back to burning TRX — and who counts as "the sender" for Energy is
configurable per contract, which is the hinge of the whole design.

## The TRON resource model, in the numbers this design depends on
| Quantity | Value |
|---|---|
| Free Bandwidth, per activated account | 600 / day, 24-hour rolling |
| Free Energy | none — must be staked, delegated, or burned for |
| Bandwidth burn rate | 1,000 sun/byte (0.001 TRX) |
| Energy burn rate | 100 sun/Energy (0.0001 TRX) |
| Energy yield from staking | **9.58** Energy per staked TRX per day (mainnet, measured) |
| Bandwidth yield from staking | **1.61** Bandwidth per staked TRX per day (mainnet, measured) |
| Energy yield from burning | 10,000 Energy per TRX, one-off |
| Account creation fee | 1 TRX, plus 0.1 TRX if the activating transaction lacks Bandwidth |
| Vault call size | 411 bytes for `lock`, 571 for a signature-carrying claim (measured) |
| USDT transfer, existing holder | 14,650 Energy (measured against the real contract) |
| USDT transfer, new holder | 29,650 Energy (measured) |

Burn rates were read from `wallet/getchainparameters` and are identical on mainnet and Nile
(`getEnergyFee = 100`, `getTransactionFee = 1000`, `getCreateNewAccountFeeInSystemContract =
1000000`), so Nile measurements convert to mainnet costs directly. `getMaxDelegateLockPeriod`
is the one parameter that differs, and only matters for the optional delegation under
**Possible improvement: locked resource delegation**.

The USDT figures are simulated against the real contract. Widely-quoted numbers for mainnet
are roughly double these; the discrepancy is unresolved and the absolute values should be
re-measured on mainnet before they are relied on. The *difference* between them is solid, and
is the direct TRON analogue of the Glamsterdam state-growth charge measured on Ethereum
(`69,713` vs `167,633` gas), arising for the same reason — initialising a zero storage slot.

Two charging rules matter later:

- **Bandwidth**: staked allocation → free 600/day quota → burn TRX.
- **Energy**: caller's staked share → **deployer's staked share** → caller's TRX burn, capped
  by `fee_limit`.

That middle term is the native paymaster.

## The native sponsorship primitive
Every TRON contract carries two deployer-controlled settings:

- `consume_user_resource_percent`, 0–100. If a call consumes X Energy the caller owes
  `X × percent%` and the deployer owes the rest. `100` is the Ethereum-like default; `0`
  means the deployer pays everything.
- `origin_energy_limit`, the ceiling on what the deployer pays in a single call. Defaults to
  10,000,000 Energy.

The deployer's contribution is `min(theoretical share, origin_energy_limit, deployer's
available Energy)`; any remainder falls back to the caller.

Three properties make this a better fit than a paymaster:

1. **It is prefunded and unconditional** — a property of the deployed contract plus a staked
   balance. No signature, no validation contract, no third party at claim time.
2. **It cannot burn the sponsor's TRX.** The deployer's share comes from *staked Energy only*.
   The worst outcome of abuse is a depleted daily allowance that regenerates in 24 hours,
   against an ERC-4337 paymaster's deposit, which is genuinely spendable by whoever it sponsors.
3. **The caller needs no Energy at all** — only Bandwidth, and every activated account gets
   600/day free.

So **an activated TRON account holding exactly zero TRX can call a
`consume_user_resource_percent = 0` contract, once a day, for free.** That is the emergency
exit.

### Account activation, and why it is a one-time cost
An unactivated address cannot originate a transaction — the node rejects it with
`CONTRACT_VALIDATE_ERROR: account does not exist`. Activation costs the activating party
1 TRX, plus 0.1 TRX if it is short of Bandwidth.

So the Ethereum PoC's headline property — claimant at zero balance, no prerequisite
transaction — is **not reproducible verbatim**: some already-activated account has to
broadcast. Three things keep that small:

- **Receiving USDT needs no activation.** TRC-20 balances are a mapping inside the token
  contract, so the vault can pay out to an address TRON has never seen. The 25,000-Energy
  activation surcharge applies to TRX and TRC-10 transfers, not TRC-20. The happy path is
  untouched.
- **The broadcaster need not be the claimant**, and needs no TRX — only Bandwidth.
- **It costs Muun 1.1 TRX once per user, ever**, not per swap: the wallet derives a
  long-lived recovery account and Muun activates it on that user's first TRON swap. See
  **The recovery account**.

## Contracts

### `MuunUSDTVault` (TRON)

Port of the Ethereum vault, with these changes:

- Write the TIP-712 mask explicitly: `chainId = block.chainid & 0xffffffff`. Correct on mainnet either way; correct everywhere with the mask.
- Bump the domain `version` to `"2"`, or add a `chainType` field. Not strictly necessary — the domain already binds `chainId` and `verifyingContract`, and TRON's chain id can never collide with Ethereum's — but it makes cross-chain replay unarguable rather than merely true.
- Keep `SafeERC20`. TRON USDT is Tether's non-standard implementation, same as Ethereum's; `transfer` must not be assumed to return a `bool`.
- Drop `claimSelf`. It exists in the Ethereum vault because the EIP-7702-delegated `P` is
  `msg.sender`; on TRON nothing ever claims as itself, so `claimBySig` is the only redemption
  path needed. The PoC deployment retains it, unused, so its measurements stay comparable
  with the Ethereum contract.
- Deploy with `consume_user_resource_percent = 100`. **The vault must not be the sponsored contract.** Sponsoring the vault would also sponsor Muun's own `lock` and `withdraw`, and would expose the vault's entire external surface to the griefing described below.

### `SponsoredClaimGateway` (new)

A deliberately minimal contract whose only job is to be the sponsored entry point:

```solidity
contract SponsoredClaimGateway {
    IMuunUSDTVault public immutable vault;

    function claim(
        bytes32 swapId,
        uint256 amount,
        address recipient,
        uint48 expiry,
        bytes calldata signature
    ) external {
        vault.claimBySig(swapId, amount, recipient, expiry, signature);
    }
}
```

Deployment settings:

- `consume_user_resource_percent = 0`
- `origin_energy_limit` sized to one worst-case claim with headroom. The measured sponsored claim is 48,405 Energy (**PoC results (Nile)**); bounding a griefer's per-call damage means setting this just above a real claim rather than leaving the 10,000,000 default
- deployed from a **dedicated `EnergySponsor` account** that does nothing else, holds the staked TRX, and is not the vault owner or the relayer

Because authorization is a signature over `(swapId, amount, recipient, expiry)`, the gateway
needs no trust and forwards no identity — `claimBySig` recovers `P` regardless of who
broadcast it. There is no `msg.sender` to launder, which is why it can be this thin.

Note that `consume_user_resource_percent` and `origin_energy_limit` remain mutable by the
origin account, so sponsorship can be switched off; see **Trust residue**.


## Happy path

Structurally unchanged from Ethereum: Muun reserves against `P` without moving USDT; after
the BTC side resolves the user derives `p = t + u` and signs a destination-bound TIP-712
claim; Muun relays it and the vault makes one USDT transfer. Signature safety is exactly as
set out under the Ethereum design (**Why the signature is safe to relay**).

The one operational difference: **Muun's relayer calls the vault directly, not through the
gateway**, paying Energy from its own stake or rental. That keeps the sponsor's Energy
reserved for emergencies and keeps normal throughput off the griefing surface.

## Emergency exit

If Muun disappears after the BTC side resolves, the user holds `p` and can produce the claim
signature. All that remains is getting 571 bytes on chain.

The important property is that **the broadcaster is not the authorizer**. Authorization is
`P`'s TIP-712 signature, recovered inside the vault; whoever submits the transaction is
irrelevant to whether it is honoured. The claim is also destination-bound, so publishing it
is harmless — the only action anyone can take with it is the payout the user already
authorized. That is a strictly stronger position than the Ethereum path, which needs a
bundler willing to accept the UserOperation from the claimant specifically.

Two things follow, and together they shape the whole design:

- **`P` never transacts.** It is a pure signing key. It appears on chain only as a value
  inside the vault's reservation commitment, and never needs to be an activated TRON
  account, hold TRX, or be funded in any way.
- **`claimSelf` is unnecessary on TRON.** It exists in the Ethereum vault because the
  EIP-7702-delegated `P` is `msg.sender`. Here nothing ever needs to claim as itself, so a
  production TRON build should drop it and keep `claimBySig` as the only redemption path.
  (The PoC deployment retains it, unused, so its measurements match the Ethereum contract.)

### The recovery account

The user needs *some* activated TRON account able to broadcast. Rather than activating a
fresh `P` for every swap, the wallet derives a single long-lived **recovery account `R`**
from the user's own seed, client-side, and Muun activates it once — on the user's first
TRON swap, for 1.1 TRX. Every later swap reuses it at no cost.

`R` is a courier, not a custodian. It holds no funds and carries no authority, so its key
needs no special protection: an attacker who steals it can broadcast a claim that pays the
destination *the user* chose, which is not an attack. This is why it can be derived from the
wallet seed and then forgotten about.

```mermaid
sequenceDiagram
    autonumber
    actor U as Recovery tool
    participant R as Recovery account R<br/>(0 TRX, activated once)
    participant G as SponsoredClaimGateway<br/>consume_user_resource_percent = 0
    participant S as EnergySponsor stake
    participant V as MuunUSDTVault
    participant D as Destination

    Note over U: derive p = t + u, sign TIP-712 claim
    U->>R: signed claim
    R->>G: TriggerSmartContract claim(...)
    Note over R: 571 Bandwidth from R's free 600/day quota
    G->>S: Energy charged to the gateway's origin
    G->>V: claimBySig(...)
    V->>D: USDT.transfer(destination, amount)
```

### What it costs and what it depends on
There is one emergency transaction and two ways it gets paid for. TRON's charging order picks
between them with no branching in the recovery tool: caller's own resources, then the contract
origin's staked Energy, then the caller's TRX.

| | Pays | Cost to the user | Depends on |
|---|---|---|---|
| Normal | `R`'s free 600 Bandwidth/day, Energy from the gateway's sponsor | nothing | Muun keeping the sponsor funded and `consume_user_resource_percent` at 0 |
| Floor | TRX from anywhere, in any account | **5.41 TRX (~$2)** | nothing, ever |

A claim consumes 571 of `R`'s 600 free daily Bandwidth, so **one recovery per day is free**. A
user with more than one swap in flight when Muun disappears falls to the floor for the rest,
which is the only place the daily quota binds.

The normal case is the only branch depending on Muun, and Muun defecting **does not strand
funds — it ends the subsidy.** The reservation is committed on chain, the signature is
unforgeable and `claimBySig` is permissionless, so the worst case is the user spending about
two dollars of anyone's TRX to broadcast their own claim.

That bound is what keeps the design simple: there is no ladder of escape hatches to reason
about, because no branch loses money and the expensive branch costs less than a typical
network fee.

### Possible improvement: locked resource delegation
Not part of the design, recorded because it is the natural thing to reach for.

TRON lets Muun delegate staked resources to `R` with `lock = true`, unrevocable until the lock
expires. Sized to a claim and locked past `expiry`, that would make the free exit unconditional
rather than dependent on Muun. Both halves check out on Nile: a locked delegation refuses early
withdrawal (`insufficient delegateFrozenBalance(Energy) ... unlock_balance=0`), and although
`lock_period` defaults to 86,400 blocks (3 days) there is no minimum — 1, 20 and 100 blocks were
all accepted — so a lock can be sized to the reservation TTL. The ceiling is chain parameter
#78, `getMaxDelegateLockPeriod`: 864,000 blocks (30 days) on mainnet, 144,000 (5 days) on Nile.

It is left out on cost. Covering a claim's 48,405 Energy means locking **≈ 5,053 TRX (~$1,670)
per concurrent swap**, committed per user, to insure the two-dollar risk above.

If it is ever revisited, two notes. Prefer a **standing** delegation extended before its horizon
runs short over one per swap: it reduces the per-swap check to an on-chain read of
`delegationLockEnd > expiry`. And the charging order means a delegation to `R` is spent *before*
the sponsor's Energy rather than sitting behind it, so it is consumed by exactly the event it
insures and must be replenished.

## PoC results (Nile)

The TRON last leg was implemented and exercised end-to-end on Nile on 2026-08-26.
As on Ethereum, the adaptor/BTC completion was emulated locally, so timings cover only
TRON inclusion. The full report is in the appendix.

### Deployed contracts

| Contract | Address | `consume_user_resource_percent` |
|---|---|---|
| `MockTetherUSDT` | `TLEwMdYoAAbS6j6kg7uZGjDaxukUZaY7Qm` | 100 |
| `MuunUSDTVault` | `TU2XtWphnjED2o61Q8uxP84p97wvFAhcW5` | 100 |
| `SponsoredClaimGateway` | `TGQ1dfXt2NadHvzTEPrWpkV8i1mFyrXqpr` | **0** |

The Nile faucet never dispensed test USDT, so the token is `MockTetherUSDT`, a replica of
`TetherToken`'s transfer storage-access pattern (including its missing return value).
It is cross-checked against the real contract below.

### Results

| Path | Step | Energy | Bandwidth | Cost to the caller |
|---|---|---:|---:|---:|
| Happy, cold recipient | `lock` | 29,326 | 411 B | 3.3436 TRX |
| Happy, cold recipient | `claimBySig` | 47,335 | 571 B | 5.3045 TRX |
| Happy, warm recipient | `claimBySig` | 32,335 | 571 B | 3.8045 TRX |
| Recovery, cold recipient | `gateway.claim` | 48,405 | 571 B | **0 TRX** — sponsor's staked Energy |

Muun's warm happy path costs **7.1481 TRX** all-in — 61,661 Energy at
100 sun plus 982 bytes of Bandwidth at 1,000 sun, both burned because the relayer holds
no stake. With staked or rented resources behind it the marginal TRX cost is zero.

- **Recipient state-growth delta: 15,000 Energy.** This is TRON's analogue of the
  `97,920` gas Glamsterdam charge **isolated on Ethereum**, and it has the same cause: initialising
  the recipient's token balance slot.
- **Gateway hop overhead: 1,070 Energy** over calling the vault directly into an
  equally cold recipient. The indirection needed to make the exit sponsored is nearly free.
- **The happy path was not sponsored** (`origin_energy_usage = 0`), confirming that keeping
  the sponsorship flag off the vault works as intended: only the gateway route draws on the
  sponsor's Energy.

### The zero-TRX exit

The recovery claim was broadcast by `TSji2TZkmZ1FvaUCPSLbkVVZACY26fKGJe`, a freshly activated account
that is **not the claimant**:

| | |
|---|---|
| TRX before / after | **0 / 0** |
| Energy contributed by caller | **0** |
| Energy paid by the gateway's origin | **48,405** (100% of the total) |
| Fees burned | **0 TRX** |
| Bandwidth | 571 of 600 free daily |

The claimant `P` signed the TIP-712 claim and **never transacted**. It needs no balance and
does not even need to be an activated account — only whoever relays does. That is a strictly
weaker requirement than the Ethereum path, where the claimant itself must be the UserOperation sender.

The bandwidth figure is the tight constraint: a signature-carrying claim consumes
571 of the 600 free daily Bandwidth, leaving 29. A zero-TRX
relay therefore gets **one attempt per 24 hours, with almost no margin** — which is why the
runner preflights the sponsor's Energy rather than firing blind.

### Cross-check against the real Nile USDT

Simulating `transfer` on the real Nile USDT (`TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf`, the same
`TetherToken` implementation as mainnet):

| Recipient | Real USDT Energy |
|---|---:|
| Cold | 29,650 |
| Warm | 14,650 |
| **Delta** | **15,000** |

The real contract's cold/warm delta is identical to the replica's 15,000, so the replica
reproduces the dominant term. Absolute vault totals still carry the replica's own overhead
and must be re-measured against real USDT before a mainnet deployment.

## Alternatives considered and rejected
**GasFree (JustLend DAO / TronLink).** TRON's production meta-transaction service: the user
signs a TIP-712 `PermitTransfer` against a `GasFreeController`, a whitelisted provider relays
it, and the fee is deducted in USDT (≈ 1 USDT/transfer). It does not fit, for two reasons: it
only moves USDT **out of a CREATE2-derived GasFree sub-account owned by the signer**, not from
a third-party vault; and it depends on a whitelisted provider, reintroducing exactly the
liveness dependency the emergency path exists to remove. It is useful *downstream* — a
recovered user with USDT and no TRX can use it to move funds onward — so it belongs in
recovery-tool UX, not in the protocol.

**Third-party Energy rental.** An operational choice about how the sponsor and relayer acquire
Energy, not an architectural one, and probably the right one for both. It cannot be the
emergency mechanism itself: renting requires paying, and paying requires TRX, which is the
problem being solved.

**Private ERC-4337 bundler.** Deployable, but reintroduces a Muun-operated liveness dependency
at exactly the moment the design assumes Muun is gone, and costs more Energy than a direct
call.

**TRON multi-signature permissions.** These delegate *authority*, not *fees*, and point the
wrong way for this problem.

## Security analysis

### Shared with the Ethereum design

Signature safety, reservation commitment binding, and `refund` after expiry are identical on both chains and are covered under **Why the signature is safe to relay**.

### Cross-chain replay

The TIP-712 domain binds `chainId` and `verifyingContract`. TRON's mainnet id (728126428) cannot collide with Ethereum's, so an Ethereum-signed claim cannot be replayed on TRON or vice versa even when the same `p` controls `P` on both chains and the same `swapId` is used. Bumping the domain `version` on the TRON deployment makes this hold by construction rather than by arithmetic coincidence.

### Energy griefing against the gateway
Sponsorship is unconditional, so anyone can call `gateway.claim` with garbage and make the
sponsor pay for the failed execution — Energy spent before a `REVERT` is charged and never
refunded.

A garbage claim costs `ecrecover` (3,000) plus hashing and the commitment comparison before
reverting, so roughly 8,000–12,000 Energy, still to be measured. The attacker pays ~345
Bandwidth per attempt: free for the first call or two per account per day, then 0.345 TRX
burned. Draining a stake sized for 50 recoveries (≈ 8.5M Energy) needs ≈ 850 spam
transactions and ≈ 300 TRX (~$80) burned per day, sustained.

The ratio looks unattractive but the asymmetry favours the sponsor: the attacker burns TRX
permanently, while the sponsor loses only a daily Energy allowance that regenerates in 24
hours, backed by stake that stays recoverable. Griefing buys a day of degraded convenience,
never a lost payout — the paid floor is unaffected.

Mitigations, in order of value: **keep the gateway separate from the vault**, so griefing
cannot reach `lock`, `withdraw`, `refund` or the happy path (this is the reason for the
two-contract split); **size the stake to a multiple of realistic recovery volume**, which is
cheap because recoveries are rare; and **set `origin_energy_limit` just above a real claim**,
which bounds per-call damage though not call frequency.

An `onlyValidReservation` pre-check in the gateway is *not* a mitigation: reading
`vault.reservations[swapId]` costs Energy too, and reverting after a cold `SLOAD` is no
cheaper than reverting after `ecrecover`.

### Sponsor exhaustion during a legitimate claim

If the sponsor's Energy is insufficient mid-call, the shortfall falls back to the caller's TRX burn, capped by the caller's `fee_limit`. A zero-TRX caller then fails with `OUT_OF_ENERGY` — and on that failure path *all* the allowed Energy is recorded as consumed, not just what was used. Recovery tooling must therefore check the sponsor's available Energy before broadcasting, and pay for the transaction itself rather than burning the attempt.

### Trust residue

Muun can switch sponsorship off at any time by changing `consume_user_resource_percent`, or simply let the sponsor's Energy run dry.

**This is now the weaker of the two chains, and the comparison has inverted.** An earlier version
of this document claimed the opposite, on the grounds that an Ethereum paymaster deposit cannot be
withdrawn mid-flight. That was wrong twice over: the deposit *was* withdrawable by Muun at will,
and the merged vault has since made it genuinely unwithdrawable. On Ethereum the ETH backing a
live reservation cannot be removed by anyone, `lock` refuses swaps it cannot fund, and a stranger
is paid to repair the deposit if Muun stops. TRON has no equivalent — sponsorship there remains a
mutable flag on a contract Muun controls. Bringing TRON to parity would mean a comparable
commitment device; nothing in the current design provides one.

What neither is, is a risk to funds. The reservation is committed on chain, the claim signature is unforgeable, and `claimBySig` is permissionless, so a defecting Muun cannot strand a payout; it can only stop subsidising the transaction that releases it. The user's exposure is the **~$2** of TRX it then costs to broadcast the claim themselves.


## Cost model
Measured per-swap Energy and Bandwidth are in **PoC results (Nile)**. What those
figures cost depends far more on how the Energy behind them is acquired than on the figures
themselves.

### Acquiring Energy is the dominant cost decision
Staking yields far less than secondary sources suggest. Measured from mainnet, the
180,000,000,000 daily Energy pool divides across 18,783,198,139 staked TRX — **9.58 Energy
per staked TRX per day**. At ≈ 150,000 Energy per swap that is **≈ 15,700 TRX locked to
support one swap per day**; 100 swaps/day would need ≈ 1.57M TRX (≈ $420,000) in stake.

| Route | Cost per 150,000-Energy claim | Nature |
|---|---|---|
| Burn TRX | ≈ 15 TRX (~$4) | permanent loss, no capital locked |
| Stake | ≈ 15,700 TRX locked per daily claim | recoverable after a 14-day unstake, so the cost is opportunity cost |
| Rent | ≈ 50–80% below burn | someone else's stake, priced between the two |

Staking wins on opportunity cost for steady volume — 15,700 TRX locked costs roughly
$0.60/day at 5% cost of capital against $4/day burned — but ties up six figures of TRX to do
it. **Rental is very likely the right instrument for both the relayer and the sponsor**,
which promotes it from an operational footnote to a first-order part of the design, and
makes open question 1 below (whether delegated Energy can pay an origin's share) load-bearing:
if it cannot, the sponsor must stake.

Bandwidth is the same story at 1.61 per staked TRX/day — ≈ 214 TRX locked per daily
transaction — which is the quantitative reason the design leans on the free 600/day quota
instead of delegating Bandwidth.

The `lock`-slot optimization described for Ethereum (**Post-Glamsterdam optimization**) applies
here for the same reason, but saves only TRON's ordinary `SSTORE` differential rather than a
Glamsterdam-scale state-growth charge. Not a priority.

## Why sponsorship survives the nested call
The whole emergency exit rests on one property of TRON's fee accounting: **the entry
contract's `consume_user_resource_percent` governs Energy consumed in nested calls too.**
The gateway calls the vault, which calls USDT, and the USDT transfer is most of the Energy.
If each frame were billed under its own contract's setting, USDT's setting would govern that
Energy and the free exit would collapse into the paid floor.

This cannot be established through the real USDT contract, because its setting differs by
network: mainnet USDT (`TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t`) is at `30`, the Nile test
deployment (`TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf`) at `0`. Under per-frame billing the Nile
contract would sponsor its own transfer and the test would pass for a reason that does not
hold on mainnet.

So it was established with two contracts under our own control, deliberately owned by
*different* accounts: `ProbeInner` (`percent = 100`, a tunable keccak loop) and `ProbeOuter`
(`percent = 0`, no state, calls `ProbeInner`). Energy charged to one origin is then
unambiguously distinguishable from Energy charged to the other.

| Call | Total Energy | Origin paid | Caller burned TRX |
|---|---:|---:|---:|
| `ProbeInner.burn(100)` direct | 25,079 | 0 | 2.5079 |
| `ProbeOuter.run(100)` | 25,524 | **25,524** | **0** |
| `ProbeInner.burn(5)` direct | 6,279 | 0 | 0.6279 |
| `ProbeOuter.run(5)` | 6,724 | **6,724** | **0** |

**Attribution is transaction-level, against the entry contract.** `ProbeOuter`'s origin paid
100% of the Energy, including every unit spent inside a `percent = 100` contract owned by
someone else. Entered directly, identical work billed entirely to the caller.

One incidental result is worth keeping: a zero-TRX account can reach the VM even when the
call ultimately fails. An early attempt executed, consumed 607 Energy charged wholly to the
origin, and terminated in `OUT_OF_ENERGY` only because a preceding test had drained the
sponsor — the exhaustion mode described under **Sponsor exhaustion during a legitimate
claim**, not a counterexample.

### What the measurements establish

Beyond the Energy and Bandwidth figures already given: the TIP-712 round trip works —
signatures produced off-chain over the digest returned by the deployed vault's
`claimDigest()` recover correctly under the TIP-712 domain — and the toolchain question is
settled. Foundry compiles for the TVM under a separate profile pinned to 0.8.24 / Paris,
TronWeb handles deployment and calls, and `viem` is used only for secp256k1 signing.
TronBox is not needed.

### Open questions

1. **Delegated Energy as the origin's share.** Can a sponsor pay the origin's share out of
   Energy *delegated to it* — rented, rather than staked by the sponsor itself? At 9.58
   Energy per staked TRX this decides whether a gateway can be backed by rental or needs six
   figures of locked TRX. Delegation is known to move an Energy *allowance* correctly, but
   that is delegation feeding a *caller*, not an origin's share.
2. **Garbage-claim Energy**, to bound the griefing cost and set `origin_energy_limit`
   tightly rather than leaving the 10,000,000 default.
3. **Delivery to an unactivated destination**: expected to work from the TRC-20 semantics,
   but not exercised.
4. **Real USDT totals.** The cold/warm delta matches the real contract exactly, but absolute
   figures must be re-measured against real USDT before mainnet.
5. **Mainnet resource parameters.** Burn rates are identical on Nile and mainnet, but Nile
   yields ~74 Energy per staked TRX against mainnet's ~9.58, so stake sizing does not
   transfer.


# What it costs
Market data from the trailing 30 days (2026-07-29 to 2026-08-28): ETH at its median of
$1912.27, TRX at $0.332, and Ethereum effective gas prices sampled from
13,700 transactions across 40 blocks in that window. The full breakdown is in the appendix.

The two chains price work in structurally different ways, and that matters more than the
absolute numbers. **Ethereum has a fee market**: effective gas ran **0.125 gwei at p50, 2.043
at p90, 7.372 at p99** — a 59x spread traversable within a day. **TRON has none**: Energy is a
flat 100 sun and Bandwidth 1,000 sun/byte, both governance-set, so there is no percentile to
quote. Every caller pays the same rate in the same block, and the only thing moving a TRON fee
in dollars is the TRX price, which ranged 6% across the window against ETH's 36%.

| Path | Ethereum @ p50 | Ethereum @ p99 | TRON (burned) | TRON (rented, −70%) |
|---|---:|---:|---:|---:|
| Happy path, warm recipient | $0.054 | $3.21 | $2.38 | $0.713 |
| Happy path, cold recipient | $0.078 | $4.59 | $2.87 | $0.862 |
| Emergency exit | $0.152 | $8.99 | $2.91 | $0.873 |

**The emergency exit is free to the user on both chains** — these are what the *sponsoring
party* spends, and that is the property the whole design exists to buy.

**Ethereum is currently cheaper, by roughly an order of magnitude at median gas.** That
inverts the usual assumption, but it is a claim about today's gas prices rather than about the
designs: at p99 the gap narrows to about 1x, and Ethereum's is the number that moves
without warning. TRON's does not, which has its own operational value — a quote made at lock
time is still correct at claim time.

One caveat carries weight: the Ethereum figures come from a Glamsterdam devnet and include
EIP-8037 state-growth pricing not live on mainnet, the `97,920` gas cold-recipient premium
above all. Read that column as *once Glamsterdam ships*, not as a quote for today.

---

# Appendix: full measurement data

Reproduced verbatim from the generated reports so this document needs nothing outside
itself. Explorer links are live.

## Ethereum — Platåberget Glamsterdam gas report

Chain ID: `7091047534`
Run date: `2026-08-29`

#### Deployment

| Contract | Address |
|---|---|
| EntryPoint v0.9 | [`0x71c413Bb5615797878ca8a0994B1A14Fe71C4071`](https://dora.plataberget.ethpandaops.io/address/0x71c413Bb5615797878ca8a0994B1A14Fe71C4071) |
| Simple7702Account | [`0x6c1f93cd1bf9598cb4b3497c1ed3198f74e73d29`](https://dora.plataberget.ethpandaops.io/address/0x6c1f93cd1bf9598cb4b3497c1ed3198f74e73d29) |
| MockUSDT | [`0x5068a761fed4cd8861154dbef3fde5862c551135`](https://dora.plataberget.ethpandaops.io/address/0x5068a761fed4cd8861154dbef3fde5862c551135) |
| MuunUSDTVault (vault + paymaster) | [`0xc7fdd832dda29f96cd89245f772e23f88844d8b0`](https://dora.plataberget.ethpandaops.io/address/0xc7fdd832dda29f96cd89245f772e23f88844d8b0) |

#### Results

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

#### The funding guarantee

Produced by the guarantee verification run against the live deployment.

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

## TRON — Nile energy report

Network: `nile`
Run date: `2026-08-26`
Amount delivered per swap: `10 USDT`

#### Deployment

| Contract | Address | `consume_user_resource_percent` |
|---|---|---|
| `MockTetherUSDT` | [`TLEwMdYoAAbS6j6kg7uZGjDaxukUZaY7Qm`](https://nile.tronscan.org/#/address/TLEwMdYoAAbS6j6kg7uZGjDaxukUZaY7Qm) | 100 |
| `MuunUSDTVault` | [`TU2XtWphnjED2o61Q8uxP84p97wvFAhcW5`](https://nile.tronscan.org/#/address/TU2XtWphnjED2o61Q8uxP84p97wvFAhcW5) | 100 |
| `SponsoredClaimGateway` | [`TGQ1dfXt2NadHvzTEPrWpkV8i1mFyrXqpr`](https://nile.tronscan.org/#/address/TGQ1dfXt2NadHvzTEPrWpkV8i1mFyrXqpr) | **0** |

| Role | Address |
|---|---|
| Muun relayer / vault owner | [`TVUhPkrPDqqeE55AE9B6GaoAthr4uchjV1`](https://nile.tronscan.org/#/address/TVUhPkrPDqqeE55AE9B6GaoAthr4uchjV1) |
| Energy sponsor (gateway origin) | [`TJ7sAnmyuM4srwtk7cyocyirQDWPjvykWF`](https://nile.tronscan.org/#/address/TJ7sAnmyuM4srwtk7cyocyirQDWPjvykWF) |
| Zero-TRX relay | [`TSji2TZkmZ1FvaUCPSLbkVVZACY26fKGJe`](https://nile.tronscan.org/#/address/TSji2TZkmZ1FvaUCPSLbkVVZACY26fKGJe) |

#### Results

Energy is charged at 100 sun (0.0001 TRX), Bandwidth at 1,000 sun per byte. "Origin paid" is
`receipt.origin_energy_usage` - Energy the contract's deployer covered rather than the caller.
Bandwidth is marked *free* when it came out of the account's 600/day quota and *burned* when
the account had none left and paid TRX for it instead.

| Path | Step | Energy | Origin paid | Caller total fee (TRX) | Bandwidth (bytes) | Approx. inclusion (s) |
|---|---|---:|---:|---:|---:|---:|
| Happy (cold recipient) | `lock` | 29,326 | 0 | 3.3436 | 411 (burned) | 3.5 |
| Happy (cold recipient) | `claimBySig` | 47,335 | 0 | 5.3045 | 571 (burned) | 2 |
| Happy (warm recipient) | `lock` | 29,326 | 0 | 3.3436 | 411 (burned) | 1.8 |
| Happy (warm recipient) | `claimBySig` | 32,335 | 0 | 3.8045 | 571 (burned) | 1.9 |
| Recovery | `lock` | 29,326 | 0 | 3.3436 | 411 (burned) | 1 |
| Recovery | `gateway.claim` | 48,405 | 48,405 | 0 | 571 (free) | 0.8 |

- Happy-path total, warm recipient: **61,661 Energy** (6.1661 TRX if burned).
- Happy-path total, cold recipient: **76,661 Energy** (7.6661 TRX if burned).
- Recovery total including its lock: **77,731 Energy**, of which the claim's 48,405 was paid entirely by the sponsor.
- Recipient state-growth delta: **15,000 Energy**, the cost of initialising the recipient's token balance slot.
- Gateway hop overhead: **1,070 Energy** over calling the vault directly into an equally cold recipient.
- Sponsor Energy before/after the recovery claim: 56,246 -> 7,846.

##### The zero-TRX claim

The recovery claim was broadcast by [`TSji2TZkmZ1FvaUCPSLbkVVZACY26fKGJe`](https://nile.tronscan.org/#/address/TSji2TZkmZ1FvaUCPSLbkVVZACY26fKGJe), a freshly activated
account that is **not** the claimant, holding **0 TRX before and 0 TRX after**,
spending 571 of its 600 free daily Bandwidth and **0 TRX in fees**.
The claimant `P` ([`TMTQBfWvcyDdNFBS5x4xtdknG4e35ybYWY`](https://nile.tronscan.org/#/address/TMTQBfWvcyDdNFBS5x4xtdknG4e35ybYWY)) signed the TIP-712 claim and never
transacted at all - it needs no balance and does not even need to be an activated account.

##### Cross-check against the real Nile USDT

The vault was measured against `MockTetherUSDT`, a replica of `TetherToken`'s transfer
storage-access pattern, because the Nile faucet did not dispense test USDT. Simulating a
transfer on the real Nile USDT contract ([`TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf`](https://nile.tronscan.org/#/address/TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf), the same
`TetherToken` implementation deployed on mainnet):

| Recipient | Real USDT Energy |
|---|---:|
| Cold (no existing balance) | 29,650 |
| Warm (existing balance) | 14,650 |
| **Delta** | **15,000** |

The real contract's cold/warm delta is 15,000 Energy against the replica's 15,000 - identical, so
the replica reproduces the dominant term. Absolute vault totals still carry the replica's
own overhead and should be re-measured against real USDT before any mainnet claim.

#### Transactions

- Happy (cold) lock: [`d76bc2548c3f33d331695cf3452f560e001b8f8b4a4cca8747c688d1a08d8c57`](https://nile.tronscan.org/#/transaction/d76bc2548c3f33d331695cf3452f560e001b8f8b4a4cca8747c688d1a08d8c57)
- Happy (cold) claim: [`a4e8e38248dc61a49008861da8a53911af4cf1f8e7fb6d00b8cdd8923f253405`](https://nile.tronscan.org/#/transaction/a4e8e38248dc61a49008861da8a53911af4cf1f8e7fb6d00b8cdd8923f253405)
- Happy (warm) lock: [`d8e7350b5d7b6df7e25882986f4cb76f11600dc3d77595d936375617df8ee4b1`](https://nile.tronscan.org/#/transaction/d8e7350b5d7b6df7e25882986f4cb76f11600dc3d77595d936375617df8ee4b1)
- Happy (warm) claim: [`cde34c5e91c2d9c7a04f3eae37ca118568a90101730f01b0ba64faf3a10d8db2`](https://nile.tronscan.org/#/transaction/cde34c5e91c2d9c7a04f3eae37ca118568a90101730f01b0ba64faf3a10d8db2)
- Recovery lock: [`02cada3166a9b890d957ce9d88602eb3cbc779ac31db7da5fe77e6833162fe54`](https://nile.tronscan.org/#/transaction/02cada3166a9b890d957ce9d88602eb3cbc779ac31db7da5fe77e6833162fe54)
- Recovery sponsored claim: [`eafbe0a905eb556a9b140bda8fe90f78942100a6f7236e7c2963f96ee2310878`](https://nile.tronscan.org/#/transaction/eafbe0a905eb556a9b140bda8fe90f78942100a6f7236e7c2963f96ee2310878)

#### Assertions

- PASS - happy cold delivered exactly the amount
- PASS - happy warm delivered exactly the amount
- PASS - recovery delivered exactly the amount
- PASS - happy recipient slot was cold then warm
- PASS - recovery recipient slot was cold
- PASS - all three reservations cleared
- PASS - reserved() returned to baseline
- PASS - relay held 0 TRX before the recovery
- PASS - relay held 0 TRX after the recovery
- PASS - relay burned no TRX for the recovery
- PASS - recovery Energy was paid by the gateway's origin
- PASS - recovery caller contributed no Energy
- PASS - sponsor Energy was debited
- PASS - claimant P never needed a balance
- PASS - happy path Energy was NOT sponsored

Approximate inclusion is derived from the local submission clock and the block timestamp,
so it is subject to clock skew. The adaptor/BTC completion is emulated locally and is not
reported as BTC latency. Deployment, vault funding and sponsor staking are excluded from
per-swap energy.

## Cost report

What the measured gas and Energy figures cost in money, using market data from the
trailing 30 days (2026-07-29 to 2026-08-28).

#### Market inputs

| | p10 | median | mean | p90 | range |
|---|---:|---:|---:|---:|---:|
| ETH / USD | $1868.62 | **$1912.27** | $2082.77 | $2481.88 | $1843.44 – $2514.97 |
| TRX / USD | $0.327 | **$0.332** | $0.334 | $0.343 | $0.326 – $0.345 |

Ethereum effective gas price, from 13,700 transactions in 40 blocks sampled evenly
across the window (per transaction: base fee plus the tip actually paid):

| | p50 | p90 | p99 | mean | median base fee |
|---|---:|---:|---:|---:|---:|
| gwei | **0.1249** | **2.0434** | **7.3723** | 0.6640 | 0.0880 |

**TRON has no fee market.** Energy is priced at a fixed **100 sun** and Bandwidth at
**1000 sun/byte**, both governance-set chain parameters read from mainnet at run time.
There is no p50/p90/p99 to report: every user pays the same rate in the same block, and
the only thing that moves a TRON fee in USD terms is the TRX price. That determinism is
itself a property worth weighing - a TRON quote made at lock time is still correct at
claim time, while an Ethereum one is not.

#### Cost per swap

##### Ethereum, at each gas-price percentile (ETH at its 30-day median of $1912.27)

| Path | Gas | @ p50 (0.125 gwei) | @ p90 (2.043 gwei) | @ p99 (7.372 gwei) |
|---|---:|---:|---:|---:|
| Happy path (`lock` + `claimBySig`, warm recipient) | 227,393 | $0.054 | $0.889 | $3.21 |
| Happy path (cold recipient) | 325,313 | $0.078 | $1.27 | $4.59 |
| Emergency exit (`lock` + sponsored 7702/4337 `claimSelf`) | 637,406 | $0.152 | $2.49 | $8.99 |

##### TRON, at each TRX-price percentile (rates fixed)

| Path | Energy | Bytes | @ TRX $0.327 | @ TRX $0.332 | @ TRX $0.343 |
|---|---:|---:|---:|---:|---:|
| Happy path (`lock` + `claimBySig`, warm recipient) | 61,661 | 982 | $2.34 | $2.38 | $2.45 |
| Happy path (cold recipient) | 76,661 | 982 | $2.83 | $2.87 | $2.97 |
| Emergency exit (`lock` + sponsored `gateway.claim`) | 77,731 | 982 | $2.86 | $2.91 | $3.01 |

##### Side by side, at each chain's median

| Path | Ethereum | TRON | |
|---|---:|---:|---|
| Happy path (`lock` + `claimBySig`, warm recipient) | $0.054 | $2.38 | TRON dearer by 43.7x |
| Happy path (cold recipient) | $0.078 | $2.87 | TRON dearer by 37.0x |
| Emergency exit | $0.152 | $2.91 | both borne by Muun, not the user |

In both designs the emergency exit costs the **user** nothing: on Ethereum the paymaster's
ETH deposit pays, on TRON the sponsor's staked Energy does. The figures above are what the
sponsoring party spends.

**At the moment, Ethereum is the cheaper chain for this** - by roughly an order of
magnitude at median gas, which inverts the usual assumption. That is a statement about
current gas prices, not about the designs: Ethereum's median effective gas price over the
window was 0.125 gwei, unusually low, and it is the one number here that can move by
59x within a day. TRON's price is fixed by governance and its cost is flat. Read the
comparison as "Ethereum is cheaper but variable, TRON is dearer but predictable", and note
that renting Energy (below) closes most of the gap.

#### Caveats that matter more than the numbers

1. **The Ethereum gas figures come from a Glamsterdam devnet.** They include EIP-8037
   state-growth pricing, which is not live on mainnet. The `97,920` gas premium for a
   cold recipient is a Glamsterdam charge; on mainnet today that delivery is cheaper. So
   the Ethereum column is "what this would cost once Glamsterdam ships", not a quote for
   today.
2. **Ethereum gas prices are historically low right now** - a 0.125 gwei median. The p99 of
   7.372 gwei is 59.0x the median, and that spread is the real risk: the same swap
   costs $0.054 or $3.21 depending on when it lands. TRON's does not move.
3. **The TRON figures above assume resources are burned outright**, which is the most
   expensive way to pay for them and not what an operator would do. Renting Energy trades
   at roughly 50-80% below the burn rate, which puts the same swaps at:

| Path | burned | rented (-50%) | rented (-80%) |
|---|---:|---:|---:|
| Happy path (`lock` + `claimBySig`, warm recipient) | $2.38 | $1.19 | $0.475 |
| Happy path (cold recipient) | $2.87 | $1.44 | $0.575 |
| Emergency exit (`lock` + sponsored `gateway.claim`) | $2.91 | $1.46 | $0.582 |

   Staking is cheaper still in cash terms but locks capital: at mainnet's ~9.58 Energy per
   staked TRX per day, one swap per day needs roughly 6,436 TRX ($2139.26) held in stake.
   Ethereum has no equivalent lever - gas is always paid at the market rate.
4. **The TRON token is a replica**, not real USDT. Its cold/warm Energy delta matches the
   real contract exactly, but absolute totals carry the replica's own overhead.


## Sources

- [TRON resource model](https://developers.tron.network/docs/resource-model), [bandwidth and energy](https://developers.tron.network/docs/bandwidth-and-energy), [paying for resources](https://developers.tron.network/docs/paying-for-resources), [fee limit and energy sharing](https://developers.tron.network/docs/set-feelimit), [energy consumption mechanism](https://developers.tron.network/docs/energy-consumption-mechanism)
- [Accounts and activation](https://developers.tron.network/docs/account), [opcodes](https://developers.tron.network/docs/opcodes), [broadcast and RPC errors](https://developers.tron.network/docs/broadcast-and-rpc-errors)
- [DelegateResource API](https://developers.tron.network/reference/delegateresource-1), [Stake 2.0 (TIP-467)](https://github.com/tronprotocol/tips/issues/467), [TIP-542 customizable delegation lock period](https://github.com/tronprotocol/tips/issues/542)
- [TIP-712 typed structured data](https://github.com/tronprotocol/tips/blob/master/tip-712.md), [TIP-474 CHAINID return value](https://github.com/tronprotocol/tips/issues/474)
- [Cancun-compatible features in TRON](https://medium.com/tronnetwork/introduction-of-cancun-compatible-features-in-tron-b84dff7ed6b8), [tronprotocol/solidity releases](https://github.com/tronprotocol/solidity/releases)
- [GasFree specification](https://gasfree.io/docs/GasFree_specification.html), [JustLend energy rental](https://docs.justlend.org/getting_started/concepts/energy_rental/)
