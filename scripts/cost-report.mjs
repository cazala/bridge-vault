// Builds reports/COST_REPORT.md: what the measured gas/energy figures actually cost
// in USD, using real market data from the trailing 30 days.
//
// Ethereum fees are volatile in two independent ways (gas price and ETH price), so
// its costs are reported as a distribution. TRON's resource prices are fixed chain
// parameters, so its only variable is the TRX price - which is the point.
import { writeFile, mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

const RPC = process.env.ETH_RPC_URL ?? "https://ethereum-rpc.publicnode.com";
const DAYS = 30;
const BLOCKS_SAMPLED = Number(process.env.COST_BLOCK_SAMPLES ?? 40);
const SECONDS_PER_BLOCK = 12;

const rpc = async (method, params) => {
  const r = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error)}`);
  return j.result;
};

const pct = (sorted, p) => {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
};
const median = (a) => pct([...a].sort((x, y) => x - y), 50);
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;

// ---------------------------------------------------------------- gas prices
console.log(`sampling ${BLOCKS_SAMPLED} Ethereum blocks across ${DAYS} days...`);
const head = parseInt(await rpc("eth_blockNumber", []), 16);
const span = Math.round((DAYS * 24 * 3600) / SECONDS_PER_BLOCK);
const step = Math.floor(span / BLOCKS_SAMPLED);

const effectiveGwei = [];
const baseFeeGwei = [];
let sampledFrom = null, sampledTo = null, txCount = 0;

for (let i = 0; i < BLOCKS_SAMPLED; i++) {
  const num = head - span + i * step;
  const b = await rpc("eth_getBlockByNumber", ["0x" + num.toString(16), true]);
  if (!b) continue;
  const base = BigInt(b.baseFeePerGas ?? "0x0");
  const ts = parseInt(b.timestamp, 16) * 1000;
  sampledFrom ??= ts;
  sampledTo = ts;
  baseFeeGwei.push(Number(base) / 1e9);
  for (const t of b.transactions) {
    // EIP-1559: the payer is charged base + min(tip, maxFee - base). Legacy txs
    // simply pay gasPrice. Either way this is what actually left their account.
    let eff;
    if (t.maxFeePerGas) {
      const maxFee = BigInt(t.maxFeePerGas);
      const tip = BigInt(t.maxPriorityFeePerGas ?? "0x0");
      eff = base + (maxFee - base < tip ? (maxFee > base ? maxFee - base : 0n) : tip);
    } else {
      eff = BigInt(t.gasPrice ?? "0x0");
    }
    effectiveGwei.push(Number(eff) / 1e9);
    txCount++;
  }
  if (i % 10 === 0) process.stdout.write(".");
}
console.log(`\n  ${txCount.toLocaleString()} transactions sampled`);

const effSorted = [...effectiveGwei].sort((a, b) => a - b);
const gas = { p50: pct(effSorted, 50), p90: pct(effSorted, 90), p99: pct(effSorted, 99), mean: mean(effectiveGwei), baseFeeMedian: median(baseFeeGwei) };

// ---------------------------------------------------------------- token prices
const priceSeries = async (id) => {
  const r = await fetch(`https://api.coingecko.com/api/v3/coins/${id}/market_chart?vs_currency=usd&days=${DAYS}&interval=daily`);
  const j = await r.json();
  if (!j.prices) throw new Error(`coingecko ${id}: ${JSON.stringify(j).slice(0, 200)}`);
  return j.prices.map(([, p]) => p);
};
const ethPrices = await priceSeries("ethereum");
const trxPrices = await priceSeries("tron");
const stats = (a) => { const s = [...a].sort((x, y) => x - y); return { p10: pct(s, 10), p50: pct(s, 50), p90: pct(s, 90), mean: mean(a), min: s[0], max: s[s.length - 1] }; };
const eth = stats(ethPrices), trx = stats(trxPrices);
console.log(`ETH $${eth.p50.toFixed(2)} median | TRX $${trx.p50.toFixed(4)} median`);

// ---------------------------------------------------------------- TRON params
const tronParams = await (await fetch("https://api.trongrid.io/wallet/getchainparameters")).json();
const param = (k) => tronParams.chainParameter.find((p) => p.key === k)?.value ?? null;
const energyFeeSun = param("getEnergyFee");
const bandwidthFeeSun = param("getTransactionFee");

// ---------------------------------------------------------------- measured work
const tron = JSON.parse(await readFile(resolve("reports", "tron-poc.json"), "utf8"));
const bytesOf = (m) => m.bandwidthBytes ?? (m.bandwidthUsed || Math.round(m.bandwidthBurnedTrx * 1000));

// Read from the measured run rather than hardcoded, so `npm run costs` tracks `npm run poc:eth`.
const ethHappy = JSON.parse(await readFile(resolve("reports", "eth-happy-path.json"), "utf8"));
const ethRecovery = JSON.parse(await readFile(resolve("reports", "eth-recovery-path.json"), "utf8"));
const gasOf = (m) => Number(m.gasUsed);
const happyMeasured = gasOf(ethHappy.lock) + gasOf(ethHappy.claimBySig);
const happyRecipientWasCold = BigInt(ethHappy.recipientTokenBalanceBefore ?? 0) === 0n;
// The cold/warm delta is the Glamsterdam EIP-8037 charge for creating the recipient's balance slot.
const COLD_RECIPIENT_PREMIUM = 97_920;
const ETH_WORK = {
  "Happy path (`lock` + `claimBySig`, warm recipient)":
    happyRecipientWasCold ? happyMeasured - COLD_RECIPIENT_PREMIUM : happyMeasured,
  "Happy path (cold recipient)":
    happyRecipientWasCold ? happyMeasured : happyMeasured + COLD_RECIPIENT_PREMIUM,
  "Emergency exit (`lock` + sponsored 7702/4337 `claimSelf`)":
    gasOf(ethRecovery.lock) + gasOf(ethRecovery.recovery),
};
const TRON_WORK = {
  "Happy path (`lock` + `claimBySig`, warm recipient)": {
    energy: tron.happyWarm.lock.energyTotal + tron.happyWarm.claim.energyTotal,
    bytes: bytesOf(tron.happyWarm.lock) + bytesOf(tron.happyWarm.claim),
  },
  "Happy path (cold recipient)": {
    energy: tron.happyCold.lock.energyTotal + tron.happyCold.claim.energyTotal,
    bytes: bytesOf(tron.happyCold.lock) + bytesOf(tron.happyCold.claim),
  },
  "Emergency exit (`lock` + sponsored `gateway.claim`)": {
    energy: tron.recovery.lock.energyTotal + tron.recovery.claim.energyTotal,
    bytes: bytesOf(tron.recovery.lock) + bytesOf(tron.recovery.claim),
  },
};

const ethUsd = (gasUsed, gwei, price) => (gasUsed * gwei * 1e-9) * price;
const tronUsd = (w, price) => ((w.energy * energyFeeSun + w.bytes * bandwidthFeeSun) / 1e6) * price;
const usd = (v) => v < 0.01 ? `$${v.toFixed(4)}` : v < 1 ? `$${v.toFixed(3)}` : `$${v.toFixed(2)}`;
const ratio = (a, b) => (a / b >= 1 ? `${(a / b).toFixed(1)}x` : `${(b / a).toFixed(1)}x`);

const from = new Date(sampledFrom).toISOString().slice(0, 10);
const to = new Date(sampledTo).toISOString().slice(0, 10);

const md = `# Cost report

What the measured gas and Energy figures cost in money, using market data from the
trailing ${DAYS} days (${from} to ${to}). Regenerate with \`npm run costs\`.

## Market inputs

| | p10 | median | mean | p90 | range |
|---|---:|---:|---:|---:|---:|
| ETH / USD | ${usd(eth.p10)} | **${usd(eth.p50)}** | ${usd(eth.mean)} | ${usd(eth.p90)} | ${usd(eth.min)} – ${usd(eth.max)} |
| TRX / USD | ${usd(trx.p10)} | **${usd(trx.p50)}** | ${usd(trx.mean)} | ${usd(trx.p90)} | ${usd(trx.min)} – ${usd(trx.max)} |

Ethereum effective gas price, from ${txCount.toLocaleString()} transactions in ${BLOCKS_SAMPLED} blocks sampled evenly
across the window (per transaction: base fee plus the tip actually paid):

| | p50 | p90 | p99 | mean | median base fee |
|---|---:|---:|---:|---:|---:|
| gwei | **${gas.p50.toFixed(4)}** | **${gas.p90.toFixed(4)}** | **${gas.p99.toFixed(4)}** | ${gas.mean.toFixed(4)} | ${gas.baseFeeMedian.toFixed(4)} |

**TRON has no fee market.** Energy is priced at a fixed **${energyFeeSun} sun** and Bandwidth at
**${bandwidthFeeSun} sun/byte**, both governance-set chain parameters read from mainnet at run time.
There is no p50/p90/p99 to report: every user pays the same rate in the same block, and
the only thing that moves a TRON fee in USD terms is the TRX price. That determinism is
itself a property worth weighing - a TRON quote made at lock time is still correct at
claim time, while an Ethereum one is not.

## Cost per swap

### Ethereum, at each gas-price percentile (ETH at its ${DAYS}-day median of ${usd(eth.p50)})

| Path | Gas | @ p50 (${gas.p50.toFixed(3)} gwei) | @ p90 (${gas.p90.toFixed(3)} gwei) | @ p99 (${gas.p99.toFixed(3)} gwei) |
|---|---:|---:|---:|---:|
${Object.entries(ETH_WORK).map(([k, g]) =>
  `| ${k} | ${g.toLocaleString()} | ${usd(ethUsd(g, gas.p50, eth.p50))} | ${usd(ethUsd(g, gas.p90, eth.p50))} | ${usd(ethUsd(g, gas.p99, eth.p50))} |`).join("\n")}

### TRON, at each TRX-price percentile (rates fixed)

| Path | Energy | Bytes | @ TRX ${usd(trx.p10)} | @ TRX ${usd(trx.p50)} | @ TRX ${usd(trx.p90)} |
|---|---:|---:|---:|---:|---:|
${Object.entries(TRON_WORK).map(([k, w]) =>
  `| ${k} | ${w.energy.toLocaleString()} | ${w.bytes.toLocaleString()} | ${usd(tronUsd(w, trx.p10))} | ${usd(tronUsd(w, trx.p50))} | ${usd(tronUsd(w, trx.p90))} |`).join("\n")}

### Side by side, at each chain's median

| Path | Ethereum | TRON | |
|---|---:|---:|---|
${["Happy path (`lock` + `claimBySig`, warm recipient)", "Happy path (cold recipient)"].map((k) => {
  const e = ethUsd(ETH_WORK[k], gas.p50, eth.p50), t = tronUsd(TRON_WORK[k], trx.p50);
  return `| ${k} | ${usd(e)} | ${usd(t)} | TRON ${e > t ? "cheaper" : "dearer"} by ${ratio(e, t)} |`;
}).join("\n")}
| Emergency exit | ${usd(ethUsd(ETH_WORK["Emergency exit (\`lock\` + sponsored 7702/4337 \`claimSelf\`)"], gas.p50, eth.p50))} | ${usd(tronUsd(TRON_WORK["Emergency exit (\`lock\` + sponsored \`gateway.claim\`)"], trx.p50))} | both borne by Muun, not the user |

In both designs the emergency exit costs the **user** nothing: on Ethereum the paymaster's
ETH deposit pays, on TRON the sponsor's staked Energy does. The figures above are what the
sponsoring party spends.

**At the moment, Ethereum is the cheaper chain for this** - by roughly an order of
magnitude at median gas, which inverts the usual assumption. That is a statement about
current gas prices, not about the designs: Ethereum's median effective gas price over the
window was ${gas.p50.toFixed(3)} gwei, unusually low, and it is the one number here that can move by
${(gas.p99 / gas.p50).toFixed(0)}x within a day. TRON's price is fixed by governance and its cost is flat. Read the
comparison as "Ethereum is cheaper but variable, TRON is dearer but predictable", and note
that renting Energy (below) closes most of the gap.

## Caveats that matter more than the numbers

1. **The Ethereum gas figures come from a Glamsterdam devnet.** They include EIP-8037
   state-growth pricing, which is not live on mainnet. The \`97,920\` gas premium for a
   cold recipient is a Glamsterdam charge; on mainnet today that delivery is cheaper. So
   the Ethereum column is "what this would cost once Glamsterdam ships", not a quote for
   today.
2. **Ethereum gas prices are historically low right now** - a ${gas.p50.toFixed(3)} gwei median. The p99 of
   ${gas.p99.toFixed(3)} gwei is ${(gas.p99 / gas.p50).toFixed(1)}x the median, and that spread is the real risk: the same swap
   costs ${usd(ethUsd(ETH_WORK["Happy path (\`lock\` + \`claimBySig\`, warm recipient)"], gas.p50, eth.p50))} or ${usd(ethUsd(ETH_WORK["Happy path (\`lock\` + \`claimBySig\`, warm recipient)"], gas.p99, eth.p50))} depending on when it lands. TRON's does not move.
3. **The TRON figures above assume resources are burned outright**, which is the most
   expensive way to pay for them and not what an operator would do. Renting Energy trades
   at roughly 50-80% below the burn rate, which puts the same swaps at:

| Path | burned | rented (-50%) | rented (-80%) |
|---|---:|---:|---:|
${Object.entries(TRON_WORK).map(([k, w]) => {
  const b = tronUsd(w, trx.p50);
  return `| ${k} | ${usd(b)} | ${usd(b * 0.5)} | ${usd(b * 0.2)} |`;
}).join("\n")}

   Staking is cheaper still in cash terms but locks capital: at mainnet's ~9.58 Energy per
   staked TRX per day, one swap per day needs roughly ${Math.round(TRON_WORK["Happy path (\`lock\` + \`claimBySig\`, warm recipient)"].energy / 9.58).toLocaleString()} TRX (${usd(Math.round(TRON_WORK["Happy path (\`lock\` + \`claimBySig\`, warm recipient)"].energy / 9.58) * trx.p50)}) held in stake.
   Ethereum has no equivalent lever - gas is always paid at the market rate.
4. **The TRON token is a replica**, not real USDT. Its cold/warm Energy delta matches the
   real contract exactly, but absolute totals carry the replica's own overhead.
`;

await mkdir(resolve("reports"), { recursive: true });
await writeFile(resolve("reports", "COST_REPORT.md"), md);
// Also record the work itself, so downstream documents render from one source
// rather than carrying hand-copied figures that drift.
await writeFile(resolve("reports", "cost-inputs.json"), JSON.stringify({
  window: { days: DAYS, from, to }, ethPriceUsd: eth, trxPriceUsd: trx,
  ethGasGwei: gas, sampledBlocks: BLOCKS_SAMPLED, sampledTransactions: txCount,
  tronEnergyFeeSun: energyFeeSun, tronBandwidthFeeSun: bandwidthFeeSun,
  work: { ethereum: ETH_WORK, tron: TRON_WORK },
}, null, 2) + "\n");
console.log("wrote reports/COST_REPORT.md");
