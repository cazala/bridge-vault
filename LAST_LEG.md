# Adaptor-signature delivery through a prefunded USDT vault

The adaptor-signature atomic swap is unchanged by anything in this document. What is
specified here is only its **last leg**: how USDT actually reaches the user once the
BTC side resolves, on Ethereum and on TRON.

Both chains share one design. Muun keeps USDT in a prefunded vault; the vault reserves
the swap amount against the fresh aggregate address `P = T + U`; and once the user
derives `p = t + u` they sign a destination-bound claim that Muun can safely relay,
because it reveals neither `p` nor the BTC-side secret. The normal last leg is therefore
**one USDT transfer**, with no funding of `P` and no sweep.

The chains diverge only on the **emergency exit** - what the user can do if Muun
disappears after the BTC side resolves. Ethereum uses EIP-7702 plus ERC-4337 with a
dedicated paymaster. TRON has neither, but has something better suited: sponsorship is a
native property of its resource model rather than a contract-level convention.

| | Ethereum | TRON |
|---|---|---|
| Status | measured PoC, Plataberget Glamsterdam | measured PoC, Nile |
| Reservation model | `reservation[swapId] = H(P, amount, expiry)` | identical |
| Claim authorization | EIP-712 `Claim` signed by `p` | TIP-712 `Claim` signed by `p` |
| Happy path | Muun relays `claimBySig` | identical |
| Emergency exit | EIP-7702 delegation + ERC-4337 UserOp + `RecoveryPaymaster` | `SponsoredClaimGateway` at `consume_user_resource_percent = 0`, callable by anyone at zero cost |
| Sponsor prefunds | ETH deposit in EntryPoint | TRX staked for Energy on the gateway's origin account |
| Sponsor's worst-case loss | ETH from the deposit | Energy only - staked TRX is never burned |
| Third parties needed at claim time | a bundler | none |
| Emergency claimant needs | nothing | an activated account (~1.1 TRX, once) |

Reports: [`reports/ETH_GAS_REPORT.md`](reports/ETH_GAS_REPORT.md) and
[`reports/TRON_GAS_REPORT.md`](reports/TRON_GAS_REPORT.md).

---

# Part 1 - Ethereum

The previous path sent USDT to the fresh aggregate address `P`, then swept it to the
user's final destination once the user derived `p`. That requires two token movements and
initializes a fresh USDT balance at `P`, which Glamsterdam penalizes heavily. The vault
design below replaces it.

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

## PoC results (Plataberget Glamsterdam)

The Ethereum last leg was implemented and exercised end-to-end on Platåberget Glamsterdam on 2026-08-20. The run validated both the relayed happy path and the zero-ETH EIP-7702 + ERC-4337 emergency exit.

The adaptor/BTC completion was emulated locally, so the measured times below cover only Platåberget transaction inclusion. They are a single congested-devnet sample, not protocol latency guarantees.

### Deployed contracts

| Contract | Address |
|---|---|
| EntryPoint v0.9 | [`0x71c413Bb5615797878ca8a0994B1A14Fe71C4071`](https://dora.plataberget.ethpandaops.io/address/0x71c413Bb5615797878ca8a0994B1A14Fe71C4071) |
| `Simple7702Account` | [`0x17D2Ac35aDBA2937509055F0e8cf82Ca2f978d07`](https://dora.plataberget.ethpandaops.io/address/0x17D2Ac35aDBA2937509055F0e8cf82Ca2f978d07) |
| `MockUSDT` | [`0xf52534062480e6aB51890d1a81c71118B74a1E43`](https://dora.plataberget.ethpandaops.io/address/0xf52534062480e6aB51890d1a81c71118B74a1E43) |
| `MuunUSDTVault` | [`0x9397F430FAf9aE2760A258579F38F8cC91F9a240`](https://dora.plataberget.ethpandaops.io/address/0x9397F430FAf9aE2760A258579F38F8cC91F9a240) |
| `RecoveryPaymaster` | [`0xa2C846b9979a7144a9cFB0CCAC787BCc0923000E`](https://dora.plataberget.ethpandaops.io/address/0xa2C846b9979a7144a9cFB0CCAC787BCc0923000E) |

The canonical v0.9 EntryPoint address had no code on the network, so the PoC deployed the pinned `eth-infinitism/account-abstraction` v0.9.0 implementation. The vault was initialized with `1,000,000 mUSDT`; the current paymaster was funded with a `0.1 ETH` EntryPoint deposit and allows at most `0.05 ETH` of declared cost per UserOperation.

### Results

| Path | Step | Gas used | UserOp actual gas | Blocks | Approx. chain inclusion |
|---|---|---:|---:|---:|---:|
| Happy | `lock` | 147,863 | n/a | 2 | 15.871 s |
| Happy | `claimBySig` | 69,713 | n/a | 1 | 9.318 s |
| Recovery | `lock` | 147,863 | n/a | 2 | 10.803 s |
| Recovery | EIP-7702 + ERC-4337 `claimSelf` | 512,222 | 374,343 | 1 | 8.169 s |

With an already-initialized recipient token balance, the happy path used **217,576 gas** in total. The emergency path used **660,085 outer transaction gas** including its lock. EntryPoint charged the recovery UserOperation **8,099,502,074,902,041 wei** (`0.008099502074902041 ETH`) to the paymaster at the run's higher gas price.

The first run into a zero-balance recipient used `167,633` gas for `claimBySig`; the repeat run used `69,713`. The exact `97,920` gas difference is the Glamsterdam state-growth charge avoided by reusing an initialized recipient token balance slot. The `lock` cost remained essentially unchanged because the PoC creates a fresh reservation slot for every swap.

Each transaction landed within one or two blocks; comparing the local submission time with the inclusion block timestamp gives approximately 8–18 seconds. Testnet RPC polling and receipt-observation delays are excluded from these results.

The live assertions confirmed that:

- both paths transferred exactly `10 mUSDT` to the selected destination;
- each reservation was deleted and `reserved` returned to its baseline;
- the emergency claimant had `0 ETH` before and after recovery;
- no prerequisite claimant transaction was needed;
- the paymaster deposit decreased, the bundler beneficiary received EntryPoint fees, and the EIP-7702 delegation was installed.

These results support the core design claim: the normal path needs one final token transfer, while the emergency path remains possible without funding the fresh aggregate EOA.

## Post-Glamsterdam optimization

For simplicity, the initial vault uses a fresh `reservations[swapId]` storage entry for each swap.

A later optimization could use a bounded pool of non-zero reusable reservation slots. Under the current EIP-8037 parameters, avoiding creation of a new storage slot after warm-up could save roughly **~98k state gas per lock**, minus small slot-management overhead. This optimization is not required for the initial design or PoC.


---

# Part 2 - TRON

The prefunded-vault structure carries over unchanged; the vault contract is very nearly
portable as-is. What had to be redesigned is the emergency exit, because TRON has neither
EIP-7702 nor a working ERC-4337 ecosystem.

## What carries over, and what does not

### Carries over

The user's key is the same object. TRON addresses are `secp256k1` public keys hashed with Keccak-256, taking the same trailing 20 bytes as Ethereum; the Base58Check encoding and the `0x41` prefix are presentation, not identity. So `P = pG` derived from `p = t + u` yields the same 20-byte value on both chains, and `ecrecover` inside the TVM returns exactly what the Ethereum vault's `ECDSA.recover` returns.

TVM has tracked Ethereum's upgrades through Constantinople, Istanbul, London, Shanghai and Cancun, each behind its own `ALLOW_TVM_*` chain parameter, all active on mainnet. `SHA3` is Keccak-256, `ecrecover` is present, and `CHAINID` returns `0x2b6653dc` (728126428) on mainnet since TIP-474 aligned it with `eth_chainId`.

TIP-712 is TRON's typed-data standard and is deliberately EIP-712 with three adjustments: addresses drop the `0x41` prefix and encode as `uint160`, `trcToken` is an atomic `uint256`, and the domain `chainId` is `block.chainid & 0xffffffff`. On mainnet `block.chainid` is already 32 bits, so `MuunUSDTVault.domainSeparator()` compiles and evaluates identically on both chains — but the mask should be written explicitly rather than relied upon implicitly.

The consequence worth stating plainly: **the Ethereum vault contract is close to portable as-is.** The `Claim` struct, the reservation commitment, `claimBySig`, `refund` and the `reserved()` accounting need no changes.

### Does not carry over

**EIP-7702 does not exist on TRON and cannot.** TRON does not use Ethereum's typed-transaction envelope at all — transactions are protobuf `Transaction` messages dispatched to actuators (`TriggerSmartContract`, `TransferContract`, `DelegateResourceContract`, …). There is no transaction type into which a delegation authorization list could be added, and no proposal to add one.

**ERC-4337 is technically deployable but practically absent.** An EntryPoint would compile, but there is no alt-mempool, no bundler network, and no ecosystem reason for one to exist, because the fee problem 4337 solves on Ethereum is already solved natively on TRON. Running a private bundler for Muun's own recoveries would work and would be strictly worse than the proposal below: it would add a liveness dependency on Muun's bundler at exactly the moment the design assumes Muun is gone.

**Gas becomes two resources, and one of them is not fungible with the other.** Bandwidth pays for transaction bytes; Energy pays for TVM execution. They are metered separately, from separate daily network pools, and a shortfall in either fails the transaction.

**Fees are not paid from the sender's balance by default.** They are paid from the sender's staked resources, falling back to burning TRX. Who "the sender" is for Energy purposes is configurable per contract, which is the hinge of this whole design.


## The TRON resource model, in the numbers this design depends on

| Quantity | Value |
|---|---|
| Free Bandwidth, per activated account | 600 / day, 24-hour rolling |
| Free Energy | none — must be staked, delegated, or burned for |
| Bandwidth burn rate | 1,000 sun/byte (0.001 TRX) |
| Energy burn rate | 100 sun/Energy (0.0001 TRX) since proposal #104 |
| Energy yield from staking | **9.58** Energy per staked TRX per day (mainnet, measured 2026-08-25) |
| Bandwidth yield from staking | **1.61** Bandwidth per staked TRX per day (mainnet, measured) |
| Energy yield from burning | 10,000 Energy per TRX, one-off |
| Account creation fee | 1 TRX, plus 0.1 TRX if the activating transaction lacks Bandwidth |
| `TriggerSmartContract` size | ≈ 300–400 bytes, so ≈ 345 Bandwidth |
| USDT TRC-20 transfer, existing holder | ≈ 65,000 Energy (≈ 6.5 TRX burned) |
| USDT TRC-20 transfer, new holder | ≈ 130,000 Energy (≈ 13 TRX burned) |

The burn rates above were read from `wallet/getchainparameters` on 2026-08-25 and are identical on mainnet and Nile (`getEnergyFee = 100`, `getTransactionFee = 1000`, `getCreateNewAccountFeeInSystemContract = 1000000`), so Nile measurements convert to mainnet costs directly. `getMaxDelegateLockPeriod` is the one parameter that differs — see [tier B](#escape-hatch-tiers).

The existing-holder / new-holder split is the direct TRON analogue of the Glamsterdam state-growth charge measured in the Ethereum PoC (`69,713` vs `167,633` gas for `claimBySig`). It arises for the same reason — initializing a zero storage slot — and it means the same optimization applies: repeat deliveries into an already-initialized recipient balance are roughly half the cost of first deliveries.

Two charging rules matter later:

- **Bandwidth**: staked allocation → free 600/day quota → burn TRX.
- **Energy**: caller's staked share → **deployer's staked share** → caller's TRX burn, capped by `fee_limit`.

That middle term is the native paymaster.


## The native sponsorship primitive

Every TRON contract carries two deployer-controlled settings:

- `consume_user_resource_percent`, an integer 0–100. If a call consumes X Energy, the caller owes `X × percent%` and the deployer owes the rest. `100` is the Ethereum-like default; `0` means the deployer pays everything.
- `origin_energy_limit`, the ceiling on what the deployer will pay in a single call. Default 10,000,000 Energy.

The deployer's contribution is `min(theoretical share, origin_energy_limit, deployer's available Energy)`. Anything left over falls back to the caller.

Three properties make this a better fit than a paymaster for an emergency exit:

1. **It is prefunded and unconditional.** The sponsorship is a property of the deployed contract plus a staked balance. No signature, no validation contract, no third party at claim time.
2. **It cannot burn the sponsor's TRX.** The deployer's share is taken from *staked Energy only*; TRX in the deployer account is never burned for someone else's call. The worst outcome of abuse is a depleted daily Energy allowance that regenerates over 24 hours. Compare the ERC-4337 paymaster, whose ETH deposit is genuinely spendable by whoever it sponsors.
3. **The caller needs no Energy at all** — only Bandwidth, and every activated account gets 600/day for free, which covers one `TriggerSmartContract`.

So: **an activated TRON account holding exactly zero TRX can call a `consume_user_resource_percent = 0` contract, once per day, for free.** That is the emergency exit.

### Account activation is the one real regression

An unactivated address cannot originate a transaction; the node rejects it with `CONTRACT_VALIDATE_ERROR: account does not exist`. Activation costs the activating party 1 TRX (+0.1 TRX without Bandwidth), via a TRX/TRC-10 transfer or `wallet/createaccount`.

The Ethereum PoC's headline property — the recovery claimant held 0 ETH before and after, and needed no prerequisite transaction — is therefore **not reproducible verbatim on TRON**. A fresh `P` that has never touched the chain cannot broadcast anything.

This is worth being precise about, because it is smaller than it first sounds and it does not affect delivery:

- Receiving USDT does **not** require activation. TRC-20 balances are a mapping inside the token contract; the vault can pay out to an address TRON has never heard of. The 25,000-Energy activation surcharge applies to TRX and TRC-10 transfers, not TRC-20. The happy path is untouched.
- The user's *destination* wallet is almost certainly already activated, and — thanks to the gateway — needs no TRX to relay a claim. Only a user with no TRON footprint at all is affected.
- Closing the gap costs Muun ≈ 1.1 TRX (≈ $0.30 at $0.27/TRX) per swap, paid at lock time. See [tier B](#escape-hatch-tiers) below.


## Proposed contracts

### `MuunUSDTVault` (TRON)

Port of the Ethereum vault, with these changes:

- Write the TIP-712 mask explicitly: `chainId = block.chainid & 0xffffffff`. Correct on mainnet either way; correct everywhere with the mask.
- Bump the domain `version` to `"2"`, or add a `chainType` field. Not strictly necessary — the domain already binds `chainId` and `verifyingContract`, and TRON's chain id can never collide with Ethereum's — but it makes cross-chain replay unarguable rather than merely true.
- Keep `SafeERC20`. TRON USDT is Tether's non-standard implementation, same as Ethereum's; `transfer` must not be assumed to return a `bool`.
- Keep `claimSelf`, used only by tiers B and C.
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
- `origin_energy_limit` sized to one worst-case claim with headroom — measure first, then set (expected ≈ 200,000; see [Verification plan](#verification-plan))
- deployed from a **dedicated `EnergySponsor` account** that does nothing else, holds the staked TRX, and is not the vault owner or the relayer

Because authorization is a signature over `(swapId, amount, recipient, expiry)`, the gateway needs no trust and forwards no identity — `claimBySig` recovers `P` from the signature regardless of who broadcast it. There is no `msg.sender` to launder, which is why the gateway can be this thin and why no `claimSelf` equivalent is needed on this path.

`consume_user_resource_percent` and `origin_energy_limit` are mutable by the origin account (`wallet/updatesetting`, `wallet/updateenergylimit`). This is a genuine trust residue: Muun can switch sponsorship off. It is not a fund-safety issue — the vault's payout authorization is unaffected — but it degrades the guarantee from "on-chain unconditional" to "on-chain unless Muun changes it". Tier B removes even that; tier C removes it absolutely.


## Happy path

Unchanged in structure from Ethereum. Muun reserves against `P`, no USDT moves; the user derives `p = t + u` after the BTC side resolves and signs a destination-bound TIP-712 claim; Muun relays it and the vault performs one USDT transfer.

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    actor M as Muun relayer
    participant V as MuunUSDTVault
    participant D as Destination

    Note over U,M: adaptor-signature swap setup already completed
    M->>V: lock(swapId, amount, P, expiry)
    Note over U,M: BTC-side resolution lets User derive p = t + u
    Note over U: sign destination-bound TIP-712 claim with p
    U->>M: signed claim
    M->>V: claimBySig(...)
    V->>D: USDT.transfer(destination, amount)
```

Muun's relayer calls the vault **directly**, not through the gateway, paying Energy from its own stake or rental. This keeps the sponsor's Energy pool reserved for emergencies and keeps normal throughput off the abuse surface.

Why the signature is safe to relay is unchanged from [Part 1](#why-the-signature-is-safe-to-relay): the claim is a destination-bound authorization, not the adaptor scalar. Muun cannot derive `p`, cannot redirect the payout, and cannot use the signature on the BTC side.


## Emergency exit

If Muun disappears after the BTC side resolves, the user holds `p` and can produce the claim signature. They need someone to put ~345 bytes on chain.

```mermaid
sequenceDiagram
    autonumber
    actor U as Recovery tool
    participant A as Any activated account<br/>(0 TRX, free bandwidth)
    participant G as SponsoredClaimGateway<br/>consume_user_resource_percent = 0
    participant S as EnergySponsor stake
    participant V as MuunUSDTVault
    participant D as Destination

    Note over U: derive p = t + u, sign TIP-712 claim
    U->>A: signed claim (safe to hand to anyone)
    A->>G: TriggerSmartContract claim(...)
    Note over A: pays ~345 Bandwidth from the free 600/day quota
    G->>S: Energy charged to the deployer's staked Energy
    G->>V: claimBySig(...)
    V->>D: USDT.transfer(destination, amount)
```

The relay account does not have to be the user's. The claim is destination-bound, so publishing it is harmless: it can be handed to a friend, a public relay, or a watchtower, and the only action any of them can take is the payout the user already authorized. This is a strictly stronger position than the Ethereum path, which needs a bundler willing to accept the UserOperation.

### Escape-hatch tiers

| Tier | Requires | Cost to user | Cost to Muun | Removes trust in Muun? |
|---|---|---|---|---|
| A | any activated TRON account with free bandwidth | 0 | Energy from the sponsor stake | mostly — Muun can disable sponsorship |
| B | `P` activated and resources delegated at lock time | 0 | ≈ 1.1 TRX per swap + locked stake | yes, until the delegation lock expires |
| C | any TRX from anywhere | ≈ 7–14 TRX | 0 | completely |

**Tier B** is the closest analogue to the ERC-4337 paymaster's on-chain prefunded guarantee, and it is what to use when a swap must be self-exitable by a user with no TRON footprint. At lock time Muun:

1. activates `P` (1 TRX creation fee, +0.1 TRX if bandwidth-short), which immediately gives `P` its own 600 free Bandwidth per day;
2. optionally issues a `DelegateResourceContract` to `P` with `lock = true` and `lock_period` covering the reservation window.

The lock period is the security-critical part. Without `lock = true`, Muun can call `UnDelegateResource` at any moment and the guarantee is worthless. `lock_period` is denominated in 3-second blocks and defaults to 86,400 blocks (3 days) when `lock` is set without a period. Its ceiling is chain parameter #78, `getMaxDelegateLockPeriod`, which is **not the same on every network**: queried 2026-08-25, mainnet reports `864000` (30 days) and Nile reports `144000` (5 days). **The reservation `expiry` must fit inside the lock period**, so `RESERVATION_TTL` is bounded by whichever network the deployment targets. Neither figure constrains swap settlement, but the PoC must not assume the mainnet value.

Two constraints on delegation: the receiver must already be activated (hence step 1 before step 2), and the receiver cannot be a contract address (fine — `P` is an EOA). Locked delegations also freeze Muun's ability to unstake that TRX for the duration, which is the real carrying cost.

Note that with the gateway in place, tier B rarely needs the Energy delegation at all — activation alone is sufficient, because the free 600 Bandwidth covers the transaction and the gateway covers the Energy. Delegating a small Bandwidth allocation is belt-and-braces against a large transaction or a partially-consumed daily quota; delegating Energy is only needed if the gateway's sponsorship is treated as untrusted — and at mainnet's 9.58 Energy per staked TRX, covering the ≈ 130,000 Energy worst case means locking **≈ 13,600 TRX per concurrent swap**. That is not viable as routine per-swap policy. Treat the Energy delegation as an exceptional measure for individually large swaps, not a default.

**Tier C** is the unconditional floor and matches Part 1's final escape hatch: possession of `p` means control of `P`, so the user can fund `P` from anywhere and call `claimSelf` directly, burning ≈ 6.5–13 TRX of Energy plus bandwidth. Nothing Muun does can remove this.


## PoC results (Nile)

The TRON last leg was implemented and exercised end-to-end on Nile on 2026-08-26.
As on Ethereum, the adaptor/BTC completion was emulated locally, so timings cover only
TRON inclusion. Full output: [`reports/TRON_GAS_REPORT.md`](reports/TRON_GAS_REPORT.md).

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
  `97,920` gas Glamsterdam charge isolated in Part 1, and it has the same cause: initialising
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
weaker requirement than Part 1, where the claimant itself must be the UserOperation sender.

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

**GasFree (JustLend DAO / TronLink).** TRON's production meta-transaction service: the user signs a TIP-712 `PermitTransfer` (`token, serviceProvider, user, receiver, value, maxFee, deadline, version, nonce`) against a `GasFreeController` contract, a whitelisted service provider relays it, and the fee is deducted in USDT (≈ 1 USDT/transfer). It does not fit the last leg, for two reasons: it only moves USDT **out of a CREATE2-derived GasFree sub-account** owned by the signer, not from a third-party vault, and it is not permissionless — it depends on a whitelisted provider, reintroducing exactly the kind of liveness dependency the emergency path exists to avoid. It remains useful *downstream*: a recovered user with USDT and no TRX can use GasFree to move it onward. Worth mentioning in recovery-tool UX, not in the protocol.

**Third-party Energy rental (JustLend, TokenGoodies, and the wider market).** Rental delegates Energy on demand at roughly 50–80% below the burn rate. This is an **operational** choice about how the sponsor and relayer acquire Energy, not an architectural one, and it should probably be used for both. It cannot serve as the emergency mechanism itself: renting requires paying, and paying requires TRX, which is the problem being solved.

**Private ERC-4337 bundler.** Deployable, but reintroduces a Muun-operated liveness dependency at recovery time and costs more Energy than the direct call. Rejected.

**TRON multi-signature permissions.** Accounts can grant weighted signing authority over specific operations to other keys. This delegates *authority*, not *fees*, and points the wrong way for this problem.


## Security analysis

### Unchanged from Part 1

Signature safety, the HTLC-preimage contrast, reservation commitment binding, and `refund` after expiry are all identical to Part 1 and are not restated here.

### Cross-chain replay

The TIP-712 domain binds `chainId` and `verifyingContract`. TRON's mainnet id (728126428) cannot collide with Ethereum's, so an Ethereum-signed claim cannot be replayed on TRON or vice versa even when the same `p` controls `P` on both chains and the same `swapId` is used. Bumping the domain `version` on the TRON deployment makes this hold by construction rather than by arithmetic coincidence.

### Energy griefing against the gateway

Sponsorship is unconditional, so anyone can call `gateway.claim` with garbage and make the sponsor pay for the failed execution — Energy consumed before a `REVERT` is charged and never refunded.

The bound is favourable but not free. A garbage claim costs `ecrecover` (3,000) plus hashing and the reservation-commitment comparison before reverting `InvalidReservation` — expect ≈ 8,000–12,000 Energy, to be measured. The attacker pays ≈ 345 Bandwidth per attempt: free for the first one or two calls per activated account per day, then 0.345 TRX burned. So roughly 0.35 TRX of the attacker's burned TRX destroys ≈ 1 TRX-equivalent of the sponsor's Energy.

That ratio is unattractive on its face, but the asymmetry runs the other way in what is actually lost: the attacker burns TRX permanently, the sponsor loses a daily Energy allowance that regenerates in 24 hours and staked TRX that remains fully recoverable. Denying the emergency path for one day against a stake sized for 50 recoveries (≈ 8.5M Energy) requires ≈ 850 spam transactions and ≈ 300 TRX (~$80) burned per day, sustained.

Mitigations, in order of value:

- **Keep the gateway separate from the vault**, so griefing cannot touch `lock`, `withdraw`, `refund`, or the happy path. This is the reason for the two-contract split.
- **Size the stake to a multiple of realistic recovery volume** and monitor the sponsor's Energy; recoveries are rare, so headroom is cheap.
- **Set `origin_energy_limit` tightly** — just above a real worst-case claim. It bounds per-call sponsorship, though it does not bound call frequency.
- **Accept the residual.** Tiers B and C survive a fully drained sponsor. Griefing degrades a convenience, not a guarantee.

An `onlyValidReservation` pre-check in the gateway is *not* a mitigation: reading `vault.reservations[swapId]` costs Energy too, and reverting after a cold `SLOAD` is not meaningfully cheaper than reverting after `ecrecover`.

### Sponsor exhaustion during a legitimate claim

If the sponsor's Energy is insufficient mid-call, the shortfall falls back to the caller's TRX burn, capped by the caller's `fee_limit`. A zero-TRX caller then fails with `OUT_OF_ENERGY` — and on that failure path *all* the allowed Energy is recorded as consumed, not just what was used. Recovery tooling must therefore check the sponsor's available Energy before broadcasting and fall through to tier B or C rather than burning the attempt.

### Trust residue

Ranked by how much of Muun's cooperation each tier requires: A depends on Muun not flipping `consume_user_resource_percent` and keeping the stake funded; B depends on nothing once the locked delegation is in place, until it expires; C depends on nothing, ever. This is a slightly weaker default than Part 1's, where the paymaster's EntryPoint deposit cannot be unilaterally withdrawn mid-flight in the same way — worth stating rather than papering over.


## Cost model

Per swap, at 100 sun/Energy and 1,000 sun/byte. Energy figures are extrapolated from the Ethereum PoC's gas profile plus known USDT TRC-20 costs, and **must be replaced with measurements**.

| Item | Energy | Bandwidth | Burn-equivalent | Paid by |
|---|---:|---:|---:|---|
| `lock` | ≈ 45,000 | ≈ 345 | ≈ 4.8 TRX | Muun |
| `claimBySig`, existing USDT holder | ≈ 105,000 | ≈ 400 | ≈ 10.9 TRX | Muun (happy) / sponsor (recovery) |
| `claimBySig`, new USDT holder | ≈ 170,000 | ≈ 400 | ≈ 17.4 TRX | as above |
| Tier B activation of `P` | — | — | 1.0–1.1 TRX | Muun |
| Tier B Energy delegation (exceptional) | — | — | ≈ 13,600 TRX staked, locked | Muun |

### Acquiring Energy is the dominant cost decision

Staking yields far less than secondary sources suggest. Measured from `wallet/getaccountresource` on 2026-08-25, mainnet divides its 180,000,000,000 daily Energy pool across 18,783,198,139 staked TRX — **9.58 Energy per staked TRX per day**. At ≈ 150,000 Energy per swap that is **≈ 15,700 TRX locked to support one swap per day**, so 100 swaps/day would require ≈ 1.57M TRX (≈ $420,000 at $0.27) locked in stake.

The three options, per 150,000-Energy claim:

| Route | Cost | Nature |
|---|---|---|
| Burn TRX | ≈ 15 TRX (~$4) per claim | permanent loss, no capital lock-up |
| Stake | ≈ 15,700 TRX locked per daily claim | recoverable after a 14-day unstake, so the real cost is opportunity cost |
| Rent (JustLend et al.) | ≈ 50–80% below burn | someone else's stake, priced between the two |

Staking wins on a pure opportunity-cost basis for steady volume — 15,700 TRX locked costs roughly $0.60/day at a 5% cost of capital, against $4/day burned — but it ties up six figures of TRX to do so. **Rental is very likely the right instrument for both the relayer and the sponsor**, which promotes it from the operational footnote it was in [Alternatives](#alternatives-considered-and-rejected) to a first-order part of the design. Open question 1 below — whether delegated Energy can pay the origin's share — therefore matters more than it first appeared: if rented Energy cannot back the sponsor, the sponsor must stake, and the gateway becomes materially more expensive to operate.

Bandwidth is the same story (1.61 per staked TRX/day, so ≈ 214 TRX locked to yield one 345-byte transaction per day), which is the quantitative reason the design leans on the free 600/day quota rather than delegating Bandwidth.

The `lock`-slot optimization in [Part 1](#post-glamsterdam-optimization) applies here for the same reason and with the same shape — a bounded pool of reusable non-zero reservation slots avoids re-initializing storage — but the saving is TRON's ordinary `SSTORE` differential rather than a Glamsterdam-scale state-growth charge, so it is worth materially less. Not a priority.


## Verification plan

### Experiment 0 — the load-bearing assumption — RESOLVED, design holds

**Does the entry contract's `consume_user_resource_percent` govern Energy consumed in nested calls?**

The gateway calls the vault, which calls USDT — and the USDT transfer is the majority of the Energy. If TRON attributes Energy per call frame using each frame's own contract settings, then USDT's own setting governs that Energy and the zero-cost emergency exit collapses to tier C.

**The test must not be run through the real USDT contract.** Queried 2026-08-25, mainnet USDT (`TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t`) has `consume_user_resource_percent = 30` while the Nile test USDT (`TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf`) — the same `TetherToken` implementation — has `0`. Under per-frame attribution the Nile deployment would sponsor its own transfer Energy and the experiment would pass for a reason that does not hold on mainnet. Tether nominally subsidising 70% on mainnet is also not something to lean on: their origin account cannot hold enough staked Energy to cover global USDT volume, so in practice the shortfall falls back to callers, which is why an ordinary USDT transfer still burns ≈ 6.5 TRX.

**Method.** Two contracts under our own control, so neither hypothesis can be masked by a third party's settings ([`tron/contracts/Probe.sol`](tron/contracts/Probe.sol)):

- `ProbeInner` — `consume_user_resource_percent = 100`, origin `MUUN`. A tunable keccak loop plus one `SSTORE`.
- `ProbeOuter` — `consume_user_resource_percent = 0`, origin `ENERGY_SPONSOR`. Holds no state; `run(n)` only calls `ProbeInner.burn(n)`.

The two origins are *different accounts*, so Energy charged to one is unambiguously distinguishable from Energy charged to the other.

**Result** (Nile, 2026-08-25, `receipt.*` fields, run at n=100 and again at n=5):

| Call | Total Energy | Origin paid | Caller staked Energy | Caller burned TRX |
|---|---:|---:|---:|---:|
| `MUUN → ProbeInner.burn(100)` direct | 25,079 | 0 | 0 | 2.5079 |
| `MUUN → ProbeOuter.run(100)` | 25,524 | **25,524** | 0 | **0** |
| `MUUN → ProbeInner.burn(5)` direct | 6,279 | 0 | 0 | 0.6279 |
| `MUUN → ProbeOuter.run(5)` | 6,724 | **6,724** | 0 | **0** |

**Attribution is transaction-level, against the entry contract.** `ProbeOuter`'s origin paid 100% of the transaction's Energy — including every unit consumed inside `ProbeInner`, a contract set to `percent = 100` and owned by a *different* account. Entered directly, the identical work billed entirely to the caller. The sponsored-gateway design holds.

**The zero-TRX end-to-end case passed.** A freshly activated account holding nothing, with its full 600 Bandwidth quota, called the sponsored gateway:

| Field | Value |
|---|---|
| `result` | `SUCCESS` |
| `energy_usage_total` | 5,741 |
| `origin_energy_usage` | **5,741** |
| caller staked Energy / burned TRX | **0 / 0** |
| transaction `fee` | **0 TRX** |
| caller TRX before → after | **0 → 0** |

This reproduces the Ethereum PoC's headline assertion — *the emergency claimant held zero native balance before and after, and needed no prerequisite transaction* — on TRON, with no paymaster, no bundler, no EIP-7702 delegation, and no third party at claim time. The one thing it needs that Ethereum's does not is that the account be activated ([Account activation](#account-activation-is-the-one-real-regression)).

Two secondary findings came out of the same run, both of which change operational guidance:

- **An earlier zero-TRX attempt proved a 0-TRX account can reach the VM even when the call ultimately fails.** It was accepted by the network and executed, consuming 607 Energy charged wholly to the origin with 0 TRX burned by the caller, terminating in `OUT_OF_ENERGY` only because the preceding test had drained the sponsor — a live demonstration of the exhaustion mode described under [Sponsor exhaustion](#sponsor-exhaustion-during-a-legitimate-claim), not a counterexample to attribution.
- **The free 600 Bandwidth/day is worth roughly one contract call, and a failed attempt consumes it.** A bare `TriggerSmartContract` cost 312 Bandwidth; the account was then left with 288 and its next attempt was rejected outright at validation with `Account resource insufficient error`. A *real* claim is worse: carrying a 65-byte signature it consumed **571 of the 600**, leaving 29 Bandwidth of headroom. So a zero-TRX claimant gets **exactly one attempt per 24 hours, and only just**. This makes the sponsor-Energy preflight in recovery tooling mandatory rather than merely prudent: a wasted broadcast costs the user their only shot for a day. It also raises the value of delegating a small Bandwidth allocation to `P` in tier B, which the cost model had dismissed.

### Settled by the PoC

2-5 and 8 of the original list are done and are recorded above:

- **Energy measured** for `lock`, for `claimBySig` into cold and warm recipients, and for the
  sponsored gateway route. See [PoC results](#poc-results-nile).
- **Bandwidth measured**: 571 of the 600 free daily quota for a signature-carrying claim.
- **TIP-712 round-trip** verified: signatures produced off-chain by `viem` over the digest from
  the deployed vault's `claimDigest()` recover correctly under the TIP-712 domain.
- **Zero-TRX relay end to end**, with the full Ethereum assertion set reproduced.
- **Toolchain**: Foundry compiles for the TVM from `tron/` with its own profile pinned to
  0.8.24 / Paris, and TronWeb handles deployment and calls. TronBox turned out to be
  unnecessary. `viem` is retained solely for secp256k1 signing.

### Still open

1. **Delegated Energy as the origin's share.** Can the sponsor pay the origin's share out of
   Energy *delegated to it* (e.g. rented from JustLend), or only out of its own stake? With
   staking at ~9.58 Energy per TRX per day on mainnet, this decides whether the gateway can
   be backed by rental or needs six figures of locked TRX. **This is now the most important
   open question in the design.** Note the PoC did establish that delegation moves an Energy
   *allowance* as expected — the deploy step parks the sponsor's stake on another account and
   takes it back — but that is delegation feeding a *caller*, not an origin's share.
2. **Garbage-claim Energy**, to bound the griefing cost and set `origin_energy_limit` tightly.
3. **Locked delegation**: confirm `UnDelegateResource` is rejected before `lock_period` elapses,
   and that a reservation `expiry` inside the lock window cannot be stranded.
4. **Delivery to an unactivated destination**: confirm the TRC-20 payout succeeds with no
   activation surcharge. Expected from the TRC-20 semantics but not exercised.
5. **Real USDT totals.** The vault was measured against a replica; the cold/warm delta matches
   the real contract exactly, but absolute figures must be re-measured against real USDT.
6. **Mainnet resource parameters.** Burn rates are identical on Nile and mainnet, but Nile
   yields ~74 Energy per staked TRX against mainnet's ~9.58, so stake sizing does not transfer.


---

## Sources

- [TRON resource model](https://developers.tron.network/docs/resource-model), [bandwidth and energy](https://developers.tron.network/docs/bandwidth-and-energy), [paying for resources](https://developers.tron.network/docs/paying-for-resources), [fee limit and energy sharing](https://developers.tron.network/docs/set-feelimit), [energy consumption mechanism](https://developers.tron.network/docs/energy-consumption-mechanism)
- [Accounts and activation](https://developers.tron.network/docs/account), [opcodes](https://developers.tron.network/docs/opcodes), [broadcast and RPC errors](https://developers.tron.network/docs/broadcast-and-rpc-errors)
- [DelegateResource API](https://developers.tron.network/reference/delegateresource-1), [Stake 2.0 (TIP-467)](https://github.com/tronprotocol/tips/issues/467), [TIP-542 customizable delegation lock period](https://github.com/tronprotocol/tips/issues/542)
- [TIP-712 typed structured data](https://github.com/tronprotocol/tips/blob/master/tip-712.md), [TIP-474 CHAINID return value](https://github.com/tronprotocol/tips/issues/474)
- [Cancun-compatible features in TRON](https://medium.com/tronnetwork/introduction-of-cancun-compatible-features-in-tron-b84dff7ed6b8), [tronprotocol/solidity releases](https://github.com/tronprotocol/solidity/releases)
- [GasFree specification](https://gasfree.io/docs/GasFree_specification.html), [JustLend energy rental](https://docs.justlend.org/getting_started/concepts/energy_rental/)
