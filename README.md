# Muun bridge vault PoC

Foundry + TronWeb PoC measuring the **last leg** of an adaptor-signature atomic swap —
how USDT actually reaches the user once the BTC side resolves — on two chains:

| | Ethereum (Platåberget Glamsterdam) | TRON (Nile) |
|---|---|---|
| Happy path | `lock`, then a relayed EIP-712 `claimBySig` | `lock`, then a relayed TIP-712 `claimBySig` |
| Emergency exit | zero-ETH EIP-7702 + ERC-4337 `claimSelf`, sponsored by the vault itself | zero-TRX call through `SponsoredClaimGateway`, deployed at `consume_user_resource_percent = 0` |
| Who can trigger the exit | the claimant, via a bundler | **anyone**, at zero cost |
| Funding assured at swap time | **yes** — `lock` reverts unless the exit budget is present and unwithdrawable | no — sponsorship is a flag Muun can switch off |

The adaptor-signature protocol itself is emulated on both chains; neither report presents
that step as BTC latency.

The design and security rationale for both chains is in [`LAST_LEG.md`](LAST_LEG.md).
`npm run notion` regenerates `LAST_LEG_NOTION.md` from it — a self-contained edition for
Notion, with in-page anchors flattened (Notion's Markdown import does not resolve them),
repo-relative links removed, and the generated reports inlined as an appendix.

## Results

Generated reports, one per chain, written to separate files:

- [`reports/ETH_GAS_REPORT.md`](reports/ETH_GAS_REPORT.md)
- [`reports/TRON_GAS_REPORT.md`](reports/TRON_GAS_REPORT.md)
- [`reports/COST_REPORT.md`](reports/COST_REPORT.md) — the same work priced in USD, from
  live market data (`npm run costs`)

### Ethereum, in gas

| Path | Step | Gas used | UserOp actual gas |
|---|---|---:|---:|
| Happy | `lock` | 157,220 | n/a |
| Happy | `claimBySig` (cold recipient) | 167,927 | n/a |
| Recovery | EIP-7702 + ERC-4337 `claimSelf` | 577,886 | 420,185 |

Happy-path total into a fresh recipient balance: **325,147 gas**; into an initialized one,
**227,227**, the difference being the `97,920` Glamsterdam state-growth charge for the
recipient's first token balance. The emergency claimant held **0 ETH before and after**, and
EntryPoint charged the vault **0.00123 ETH** — 3.5% of the 0.035 ETH reserved for that exit.

`lock` costs `9,357` gas more than before the vault absorbed the paymaster. That is the
EntryPoint deposit read that enforces the funding guarantee; the in-flight counter is free,
sharing the storage word `lock` already writes.

### The funding guarantee

The vault holds the USDT and is its own ERC-4337 paymaster; its sponsorship lives in the
EntryPoint deposit, which is the account the EntryPoint actually debits. `lock` reverts unless
that deposit already covers the swap's emergency exit. Anyone may credit it with
`EntryPoint.depositTo(vault)`; only a gated vault function can remove from it. `npm run verify:eth`
checks this against a live deployment: `lock` fails closed one wei below the requirement, a
stranger can restore it, and the owner cannot withdraw the budget behind a live reservation.

### TRON, in energy

| Path | Step | Energy | Paid by |
|---|---|---:|---|
| Happy | `lock` | 29,326 | Muun |
| Happy | `claimBySig` (cold recipient) | 47,335 | Muun |
| Happy | `claimBySig` (warm recipient) | 32,335 | Muun |
| Recovery | `gateway.claim` (cold recipient) | 48,405 | **the sponsor's staked Energy** |

Muun's warm happy path costs **7.1481 TRX** all-in (Energy at 100 sun plus 982 bytes of
Bandwidth at 1,000 sun, both burned outright because the relayer holds no stake). The recipient
state-growth delta is **15,000 Energy**, matched exactly by a simulated transfer on the
real Nile USDT contract (29,650 cold vs 14,650 warm). The gateway hop adds ~1,070 Energy
over calling the vault directly.

The recovery claim was broadcast by a freshly activated account holding **0 TRX before and
after**, which is not the claimant — it spent 571 of its 600 free daily Bandwidth and
**zero TRX in fees**. The claimant `P` signed the claim and never transacted at all.

## Setup

```sh
npm ci
cp .env.example .env
```

### Ethereum

Provide a faucet-funded deployer, Muun owner/relayer and test bundler in `.env`, then:

```sh
npm run deploy:plataberget   # prints the five addresses to copy into .env
npm run poc:eth
```

The deploy script checks the canonical v0.9 EntryPoint for code and deploys the pinned
`eth-infinitism/account-abstraction` v0.9.0 EntryPoint if it is empty, so remember to
replace `ENTRY_POINT_ADDRESS`.

### TRON

```sh
npm run accounts:tron        # generates .env.nile (gitignored, mode 600)
```

Fund the printed `DEPLOYER` and `ENERGY_SPONSOR` addresses at
[nileex.io](https://nileex.io/join/getJoinPage). The sponsor needs the larger share: its
staked TRX is what pays for every sponsored recovery claim, and at Nile's ~74 Energy per
staked TRX a claim needs roughly 650 TRX of stake behind it.

```sh
npm run deploy:tron
npm run poc:tron
```

Optionally set `TRON_GRID_API_KEY` in `.env`. Nile answers unauthenticated requests, but
TronGrid's free tier allows 15 QPS with a key and throttles harder without one.

## What the TRON runner does

- seeds the vault, then generates **fresh** recipients and claimants per run, so the
  cold/warm measurement stays repeatable;
- runs the happy path twice into the same recipient to isolate the state-growth delta;
- mints a fresh zero-TRX relay account per run — a contract call costs 571 of the 600 free
  daily Bandwidth, so a reused account only gets one attempt per 24 hours;
- **preflights the sponsor's Energy** before broadcasting the recovery claim, waiting for
  regeneration if needed, because a wasted broadcast would burn the relay's whole daily
  Bandwidth quota;
- asserts delivery, reservation cleanup, `reserved()` baseline, zero relay TRX before and
  after, that the claim's Energy came from `origin_energy_usage`, and that the happy path
  was *not* sponsored;
- cross-checks the token's Energy profile against a simulated transfer on the real Nile
  USDT contract.

## Pinned stack

| | Ethereum | TRON |
|---|---|---|
| Solidity | 0.8.28, Prague EVM | 0.8.24, Paris EVM (TRON's compiler trails upstream) |
| Toolchain | Foundry 1.7.1 | Foundry for compilation, TronWeb 6 for deployment and calls |
| Libraries | OpenZeppelin 5.4.0, `account-abstraction` v0.9.0 | OpenZeppelin 5.4.0 (shared) |
| Client | viem 2.33.3 | tronweb, viem for TIP-712 signing |

TRON contracts build from `tron/` with their own `foundry.toml`, because the Ethereum
profile's Prague target and 0.8.28 compiler are both ahead of what the TVM accepts.

These contracts are reference/PoC code and are not audited for production use.
