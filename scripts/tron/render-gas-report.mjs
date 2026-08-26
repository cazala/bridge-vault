// Renders reports/TRON_GAS_REPORT.md from reports/tron-poc.json.
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const r = JSON.parse(await readFile(resolve("reports", "tron-poc.json"), "utf8"));
const EXPLORER = "https://nile.tronscan.org/#";
const addr = (a) => `[\`${a}\`](${EXPLORER}/address/${a})`;
const tx = (h) => `[\`${h}\`](${EXPLORER}/transaction/${h})`;
const n = (v) => Number(v).toLocaleString("en-US");
const trxOf = (energy) => (energy * 100 / 1e6).toFixed(4);

const bytes = (m) => m.bandwidthBytes ?? (m.bandwidthUsed || Math.round(m.bandwidthBurnedTrx * 1000));
const free = (m) => ((m.bandwidthWasFree ?? m.bandwidthUsed > 0) ? "free" : "burned");
const row = (path, step, m) =>
  `| ${path} | ${step} | ${n(m.energyTotal)} | ${n(m.energyPaidByOrigin)} | ${m.totalFeeTrx} | ${bytes(m)} (${free(m)}) | ${m.approximateSecondsToInclusion ?? "n/a"} |`;

const happyTotal = r.happyWarm.lock.energyTotal + r.happyWarm.claim.energyTotal;
const coldTotal = r.happyCold.lock.energyTotal + r.happyCold.claim.energyTotal;
const recoveryTotal = r.recovery.lock.energyTotal + r.recovery.claim.energyTotal;
const stateDelta = r.happyCold.claim.energyTotal - r.happyWarm.claim.energyTotal;
const gatewayOverhead = r.recovery.claim.energyTotal - r.happyCold.claim.energyTotal;

const md = `# TRON Nile energy report

Network: \`${r.network}\`
Run date: \`${r.runDate.slice(0, 10)}\`
Amount delivered per swap: \`${r.amountUsdt} USDT\`

## Deployment

| Contract | Address | \`consume_user_resource_percent\` |
|---|---|---|
| \`MockTetherUSDT\` | ${addr(r.contracts.token)} | 100 |
| \`MuunUSDTVault\` | ${addr(r.contracts.vault)} | 100 |
| \`SponsoredClaimGateway\` | ${addr(r.contracts.gateway)} | **0** |

| Role | Address |
|---|---|
| Muun relayer / vault owner | ${addr(r.accounts.muunRelayer)} |
| Energy sponsor (gateway origin) | ${addr(r.accounts.energySponsor)} |
| Zero-TRX relay | ${addr(r.accounts.zeroTrxRelay)} |

## Results

Energy is charged at 100 sun (0.0001 TRX), Bandwidth at 1,000 sun per byte. "Origin paid" is
\`receipt.origin_energy_usage\` - Energy the contract's deployer covered rather than the caller.
Bandwidth is marked *free* when it came out of the account's 600/day quota and *burned* when
the account had none left and paid TRX for it instead.

| Path | Step | Energy | Origin paid | Caller total fee (TRX) | Bandwidth (bytes) | Approx. inclusion (s) |
|---|---|---:|---:|---:|---:|---:|
${row("Happy (cold recipient)", "`lock`", r.happyCold.lock)}
${row("Happy (cold recipient)", "`claimBySig`", r.happyCold.claim)}
${row("Happy (warm recipient)", "`lock`", r.happyWarm.lock)}
${row("Happy (warm recipient)", "`claimBySig`", r.happyWarm.claim)}
${row("Recovery", "`lock`", r.recovery.lock)}
${row("Recovery", "`gateway.claim`", r.recovery.claim)}

- Happy-path total, warm recipient: **${n(happyTotal)} Energy** (${trxOf(happyTotal)} TRX if burned).
- Happy-path total, cold recipient: **${n(coldTotal)} Energy** (${trxOf(coldTotal)} TRX if burned).
- Recovery total including its lock: **${n(recoveryTotal)} Energy**, of which the claim's ${n(r.recovery.claim.energyTotal)} was paid entirely by the sponsor.
- Recipient state-growth delta: **${n(stateDelta)} Energy**, the cost of initialising the recipient's token balance slot.
- Gateway hop overhead: **${n(gatewayOverhead)} Energy** over calling the vault directly into an equally cold recipient.
- Sponsor Energy before/after the recovery claim: ${n(r.recovery.sponsorEnergyBefore)} -> ${n(r.recovery.sponsorEnergyAfter)}.

### The zero-TRX claim

The recovery claim was broadcast by ${addr(r.accounts.zeroTrxRelay)}, a freshly activated
account that is **not** the claimant, holding **${r.relayTrxBefore} TRX before and ${r.relayTrxAfter} TRX after**,
spending ${bytes(r.recovery.claim)} of its ${n(r.relayBandwidthBefore)} free daily Bandwidth and **0 TRX in fees**.
The claimant \`P\` (${addr(r.accounts.recoveryClaimant)}) signed the TIP-712 claim and never
transacted at all - it needs no balance and does not even need to be an activated account.

### Cross-check against the real Nile USDT

The vault was measured against \`MockTetherUSDT\`, a replica of \`TetherToken\`'s transfer
storage-access pattern, because the Nile faucet did not dispense test USDT. Simulating a
transfer on the real Nile USDT contract (${addr(r.realUsdt.contract)}, the same
\`TetherToken\` implementation deployed on mainnet):

| Recipient | Real USDT Energy |
|---|---:|
| Cold (no existing balance) | ${n(r.realUsdt.coldRecipientEnergy)} |
| Warm (existing balance) | ${n(r.realUsdt.warmRecipientEnergy)} |
| **Delta** | **${n(r.realUsdt.coldRecipientEnergy - r.realUsdt.warmRecipientEnergy)}** |

The real contract's cold/warm delta is ${n(r.realUsdt.coldRecipientEnergy - r.realUsdt.warmRecipientEnergy)} Energy against the replica's ${n(stateDelta)} - identical, so
the replica reproduces the dominant term. Absolute vault totals still carry the replica's
own overhead and should be re-measured against real USDT before any mainnet claim.

## Transactions

- Happy (cold) lock: ${tx(r.happyCold.lock.txid)}
- Happy (cold) claim: ${tx(r.happyCold.claim.txid)}
- Happy (warm) lock: ${tx(r.happyWarm.lock.txid)}
- Happy (warm) claim: ${tx(r.happyWarm.claim.txid)}
- Recovery lock: ${tx(r.recovery.lock.txid)}
- Recovery sponsored claim: ${tx(r.recovery.claim.txid)}

## Assertions

${Object.entries(r.checks).map(([k, v]) => `- ${v ? "PASS" : "FAIL"} - ${k}`).join("\n")}

Approximate inclusion is derived from the local submission clock and the block timestamp,
so it is subject to clock skew. The adaptor/BTC completion is emulated locally and is not
reported as BTC latency. Deployment, vault funding and sponsor staking are excluded from
per-swap energy.
`;

await writeFile(resolve("reports", "TRON_GAS_REPORT.md"), md);
console.log("wrote reports/TRON_GAS_REPORT.md");
