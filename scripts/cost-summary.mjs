// Renders the two cost sections of LAST_LEG.md from reports/cost-inputs.json, so
// the summary at the top and the detail at the bottom cannot drift apart or fall
// out of step with the measured PoC figures. Run by `npm run costs`.
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const c = JSON.parse(await readFile(resolve("reports", "cost-inputs.json"), "utf8"));
const poc = JSON.parse(await readFile(resolve("reports", "tron-poc.json"), "utf8"));
const F = resolve("LAST_LEG.md");
let doc = await readFile(F, "utf8");

const g = c.ethGasGwei;
const usd = (v) => (v < 0.01 ? `$${v.toFixed(4)}` : v < 1 ? `$${v.toFixed(3)}` : `$${v.toFixed(2)}`);
const n = (v) => Number(v).toLocaleString("en-US");
const ethUsd = (gas, gwei) => gas * gwei * 1e-9 * c.ethPriceUsd.p50;
const trxUsd = (w) => ((w.energy * c.tronEnergyFeeSun + w.bytes * c.tronBandwidthFeeSun) / 1e6) * c.trxPriceUsd.p50;

const E = c.work.ethereum, T = c.work.tron;
const key = (o, m) => Object.keys(o).find((k) => k.includes(m));
const rows = [
  ["Happy path, warm recipient", key(E, "warm"), key(T, "warm"), "Muun"],
  ["Happy path, cold recipient", key(E, "cold"), key(T, "cold"), "Muun"],
  ["Emergency exit", key(E, "Emergency"), key(T, "Emergency"), "the sponsor — never the user"],
];

/** Replace a section's body, stopping at the next heading of any level. */
function replaceSection(s, heading, body) {
  const i = s.indexOf(heading + "\n");
  if (i < 0) throw new Error("heading not found: " + heading);
  const from = i + heading.length + 1;
  const next = s.slice(from).search(/^#{1,6} /m);
  const end = next < 0 ? s.length : from + next;
  return s.slice(0, i) + heading + "\n" + body + s.slice(end);
}

// ---------------------------------------------------------------- top summary
const claim = poc.recovery.claim;
const claimBytes = claim.bandwidthBytes ?? (claim.bandwidthUsed || Math.round(claim.bandwidthBurnedTrx * 1000));
const floorTrx = (claim.energyTotal * c.tronEnergyFeeSun + claimBytes * c.tronBandwidthFeeSun) / 1e6;

const summary = `
Measured on both chains, priced at ${c.window.days}-day medians (ETH ${usd(c.ethPriceUsd.p50)},
TRX ${usd(c.trxPriceUsd.p50)}, Ethereum gas ${g.p50.toFixed(3)} gwei):

| Path | Ethereum gas | cost | TRON Energy | cost | Borne by |
|---|---:|---:|---:|---:|---|
${rows.map(([label, ek, tk, who]) =>
  `| ${label} | ${n(E[ek])} | ${usd(ethUsd(E[ek], g.p50))} | ${n(T[tk].energy)} | ${usd(trxUsd(T[tk]))} | ${who} |`).join("\n")}

**The emergency exit never costs the user anything** on either chain — those figures are what
the sponsoring party spends. If a user ever pays for their own exit, the TRON floor is
**${floorTrx.toFixed(2)} TRX (~${usd(floorTrx * c.trxPriceUsd.p50)})** — the claim alone, since the \`lock\` in the
rows above is Muun's, paid when the swap was set up.

Two caveats worth carrying into the detail. Ethereum's number is the volatile one — gas ran
${g.p50.toFixed(3)} gwei at p50 but ${g.p99.toFixed(3)} at p99, a ${(g.p99 / g.p50).toFixed(0)}x spread traversable within a day, which at p99 puts
the happy path at ${usd(ethUsd(E[key(E, "warm")], g.p99))} rather than ${usd(ethUsd(E[key(E, "warm")], g.p50))}. TRON has no fee market at all, so its cost is flat.
And the Ethereum gas figures come from a Glamsterdam devnet, so they price *once Glamsterdam
ships*, not today. Full breakdown under [What it costs](#what-it-costs).

---

`;

// ---------------------------------------------------------------- bottom detail
const detail = `
Market data from the trailing ${c.window.days} days (${c.window.from} to ${c.window.to}): ETH at its median of
${usd(c.ethPriceUsd.p50)}, TRX at ${usd(c.trxPriceUsd.p50)}, and Ethereum effective gas prices sampled from
${n(c.sampledTransactions)} transactions across ${c.sampledBlocks} blocks in that window. Regenerate with \`npm run costs\`;
full breakdown in [\`reports/COST_REPORT.md\`](reports/COST_REPORT.md).

The two chains price work in structurally different ways, and that matters more than the
absolute numbers. **Ethereum has a fee market**: effective gas ran **${g.p50.toFixed(3)} gwei at p50, ${g.p90.toFixed(3)}
at p90, ${g.p99.toFixed(3)} at p99** — a ${(g.p99 / g.p50).toFixed(0)}x spread traversable within a day. **TRON has none**: Energy is a
flat ${c.tronEnergyFeeSun} sun and Bandwidth ${n(c.tronBandwidthFeeSun)} sun/byte, both governance-set, so there is no percentile to
quote. Every caller pays the same rate in the same block, and the only thing moving a TRON fee
in dollars is the TRX price, which ranged ${((c.trxPriceUsd.max / c.trxPriceUsd.min - 1) * 100).toFixed(0)}% across the window against ETH's ${((c.ethPriceUsd.max / c.ethPriceUsd.min - 1) * 100).toFixed(0)}%.

| Path | Ethereum @ p50 | Ethereum @ p99 | TRON (burned) | TRON (rented, −70%) |
|---|---:|---:|---:|---:|
${rows.map(([label, ek, tk]) =>
  `| ${label} | ${usd(ethUsd(E[ek], g.p50))} | ${usd(ethUsd(E[ek], g.p99))} | ${usd(trxUsd(T[tk]))} | ${usd(trxUsd(T[tk]) * 0.3)} |`).join("\n")}

**The emergency exit is free to the user on both chains** — these are what the *sponsoring
party* spends, and that is the property the whole design exists to buy.

**Ethereum is currently cheaper, by roughly an order of magnitude at median gas.** That
inverts the usual assumption, but it is a claim about today's gas prices rather than about the
designs: at p99 the gap narrows to about ${(trxUsd(T[key(T, "warm")]) / ethUsd(E[key(E, "warm")], g.p99)).toFixed(0)}x, and Ethereum's is the number that moves
without warning. TRON's does not, which has its own operational value — a quote made at lock
time is still correct at claim time.

One caveat carries weight: the Ethereum figures come from a Glamsterdam devnet and include
EIP-8037 state-growth pricing not live on mainnet, the \`97,920\` gas cold-recipient premium
above all. Read that column as *once Glamsterdam ships*, not as a quote for today.

`.trimStart();

// Insert the summary heading on first run, immediately before the Ethereum part.
if (!doc.includes("## Cost at a glance")) {
  const at = doc.indexOf("\n---\n\n# Ethereum");
  if (at < 0) throw new Error("could not locate the Ethereum section divider");
  doc = doc.slice(0, at) + "\n## Cost at a glance\n\n" + doc.slice(at + 1);
}
doc = replaceSection(doc, "## Cost at a glance", summary);
doc = replaceSection(doc, "# What it costs", detail);
await writeFile(F, doc);
console.log("updated LAST_LEG.md: cost summary + detail");
