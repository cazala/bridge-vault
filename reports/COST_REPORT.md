# Cost report

What the measured gas and Energy figures cost in money, using market data from the
trailing 30 days (2026-07-30 to 2026-08-29). Regenerate with `npm run costs`.

## Market inputs

| | p10 | median | mean | p90 | range |
|---|---:|---:|---:|---:|---:|
| ETH / USD | $1868.62 | **$1912.27** | $2082.98 | $2481.88 | $1843.44 – $2514.97 |
| TRX / USD | $0.327 | **$0.332** | $0.333 | $0.343 | $0.326 – $0.345 |

Ethereum effective gas price, from 11,355 transactions in 40 blocks sampled evenly
across the window (per transaction: base fee plus the tip actually paid):

| | p50 | p90 | p99 | mean | median base fee |
|---|---:|---:|---:|---:|---:|
| gwei | **0.1200** | **2.0424** | **3.1337** | 0.6777 | 0.0838 |

**TRON has no fee market.** Energy is priced at a fixed **100 sun** and Bandwidth at
**1000 sun/byte**, both governance-set chain parameters read from mainnet at run time.
There is no p50/p90/p99 to report: every user pays the same rate in the same block, and
the only thing that moves a TRON fee in USD terms is the TRX price. That determinism is
itself a property worth weighing - a TRON quote made at lock time is still correct at
claim time, while an Ethereum one is not.

## Cost per swap

### Ethereum, at each gas-price percentile (ETH at its 30-day median of $1912.27)

| Path | Gas | @ p50 (0.120 gwei) | @ p90 (2.042 gwei) | @ p99 (3.134 gwei) |
|---|---:|---:|---:|---:|
| Happy path (`lock` + `claimBySig`, warm recipient) | 227,227 | $0.052 | $0.887 | $1.36 |
| Happy path (cold recipient) | 325,147 | $0.075 | $1.27 | $1.95 |
| Emergency exit (`lock` + sponsored 7702/4337 `claimSelf`) | 735,106 | $0.169 | $2.87 | $4.41 |

### TRON, at each TRX-price percentile (rates fixed)

| Path | Energy | Bytes | @ TRX $0.327 | @ TRX $0.332 | @ TRX $0.343 |
|---|---:|---:|---:|---:|---:|
| Happy path (`lock` + `claimBySig`, warm recipient) | 61,661 | 982 | $2.34 | $2.38 | $2.45 |
| Happy path (cold recipient) | 76,661 | 982 | $2.83 | $2.87 | $2.97 |
| Emergency exit (`lock` + sponsored `gateway.claim`) | 77,731 | 982 | $2.86 | $2.91 | $3.01 |

### Side by side, at each chain's median

| Path | Ethereum | TRON | |
|---|---:|---:|---|
| Happy path (`lock` + `claimBySig`, warm recipient) | $0.052 | $2.38 | TRON dearer by 45.6x |
| Happy path (cold recipient) | $0.075 | $2.87 | TRON dearer by 38.5x |
| Emergency exit | $0.169 | $2.91 | both borne by Muun, not the user |

In both designs the emergency exit costs the **user** nothing: on Ethereum the paymaster's
ETH deposit pays, on TRON the sponsor's staked Energy does. The figures above are what the
sponsoring party spends.

**At the moment, Ethereum is the cheaper chain for this** - by roughly an order of
magnitude at median gas, which inverts the usual assumption. That is a statement about
current gas prices, not about the designs: Ethereum's median effective gas price over the
window was 0.120 gwei, unusually low, and it is the one number here that can move by
26x within a day. TRON's price is fixed by governance and its cost is flat. Read the
comparison as "Ethereum is cheaper but variable, TRON is dearer but predictable", and note
that renting Energy (below) closes most of the gap.

## Caveats that matter more than the numbers

1. **The Ethereum gas figures come from a Glamsterdam devnet.** They include EIP-8037
   state-growth pricing, which is not live on mainnet. The `97,920` gas premium for a
   cold recipient is a Glamsterdam charge; on mainnet today that delivery is cheaper. So
   the Ethereum column is "what this would cost once Glamsterdam ships", not a quote for
   today.
2. **Ethereum gas prices are historically low right now** - a 0.120 gwei median. The p99 of
   3.134 gwei is 26.1x the median, and that spread is the real risk: the same swap
   costs $0.052 or $1.36 depending on when it lands. TRON's does not move.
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
