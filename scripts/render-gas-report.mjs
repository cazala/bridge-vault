import "dotenv/config";

import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { formatEther } from "viem";

const readJson = async (name) => JSON.parse(await readFile(resolve("reports", name), "utf8"));
const [happy, recovery] = await Promise.all([
  readJson("eth-happy-path.json"),
  readJson("eth-recovery-path.json"),
]);
// The guarantee run is optional: `npm run poc:eth` does not produce it.
let guarantee = await readJson("eth-guarantee.json").catch(() => null);
// Ignore a payload written by an older schema rather than failing the whole render.
if (guarantee && guarantee.lockFailsClosed?.depositAtRevert === undefined) guarantee = null;

const approximateInclusion = (metric) =>
  metric.approximateSecondsToInclusion ??
  Math.max(0, Math.round((Number(metric.confirmationTimestamp) * 1_000 - Date.parse(metric.submittedAt))) / 1_000);
const row = (path, step, metric, actualGas = "n/a") =>
  `| ${path} | ${step} | ${metric.gasUsed} | ${actualGas} | ${metric.blocksToConfirm} | ${approximateInclusion(metric)} |`;

const happyTotal = BigInt(happy.lock.gasUsed) + BigInt(happy.claimBySig.gasUsed);
const recoveryTotal = BigInt(recovery.lock.gasUsed) + BigInt(recovery.recovery.gasUsed);
const guaranteeSection = (g) => `## The funding guarantee

Produced by the guarantee verification run against the live deployment.

| Property | Result |
|---|---|
| \`lock\` fails closed when the deposit cannot cover the swap | reverted \`${g.lockFailsClosed.revertedWith}\` at ${formatEther(BigInt(g.lockFailsClosed.depositAtRevert))} ETH, one wei short of the ${formatEther(BigInt(g.lockFailsClosed.requiredForNextLock))} ETH required |
| Anyone can restore it | \`${g.anyoneCanRestore.by}\` credited the deposit through \`EntryPoint.depositTo\` and the next \`lock\` succeeded, with no vault code involved |
| The budget is not extractable | the owner could not withdraw ${formatEther(BigInt(g.backingNotWithdrawable.attempted))} ETH from the deposit — reverted \`${g.backingNotWithdrawable.revertedWith}\` |
| Reservations release without the owner | refunded permissionlessly by \`${g.permissionlessRefund.by}\` after expiry |

EMERGENCY_EXIT_COST \`${formatEther(BigInt(g.emergencyExitCost))} ETH\`.

`;

const explorer = "https://dora.plataberget.ethpandaops.io";
const addressRow = (name, envName) => {
  const address = process.env[envName];
  if (!address) throw new Error(`${envName} is required to render the deployment table`);
  return `| ${name} | [\`${address}\`](${explorer}/address/${address}) |`;
};
const transaction = (hash) => `[\`${hash}\`](${explorer}/tx/${hash})`;
const markdown = `# Platåberget Glamsterdam gas report (Ethereum)

Chain ID: \`${happy.chainId}\`
Run date: \`${happy.lock.submittedAt.slice(0, 10)}\`

## Deployment

| Contract | Address |
|---|---|
${addressRow("EntryPoint v0.9", "ENTRY_POINT_ADDRESS")}
${addressRow("Simple7702Account", "SIMPLE_7702_ACCOUNT_ADDRESS")}
${addressRow("MockUSDT", "TOKEN_ADDRESS")}
${addressRow("MuunUSDTVault (vault + paymaster)", "VAULT_ADDRESS")}

## Results

| Path | Step | gasUsed | UserOp actual gas | Blocks to confirm | Approx. chain inclusion |
|---|---|---:|---:|---:|---:|
${row("Happy", "lock", happy.lock)}
${row("Happy", "claimBySig", happy.claimBySig)}
${row("Recovery", "lock", recovery.lock)}
${row("Recovery", "7702+4337 claimSelf", recovery.recovery, recovery.recovery.actualGasUsed)}

- Happy path gas: **${happyTotal}** (lock + claimBySig)
- Escape-hatch outer gas: **${recoveryTotal}** (lock + sponsored 7702/4337 claimSelf)
- Recovery UserOperation actual gas cost: **${recovery.recovery.actualGasCost} wei** (**${formatEther(BigInt(recovery.recovery.actualGasCost))} ETH**)
- EMERGENCY_EXIT_COST reserved per in-flight swap: **${recovery.emergencyExitCost} wei** (**${formatEther(BigInt(recovery.emergencyExitCost))} ETH**), over an exit gas envelope of **${recovery.exitGasEnvelope}**
- Sponsored cost as a share of the reserved budget: **${((Number(recovery.recovery.actualGasCost) / Number(recovery.emergencyExitCost)) * 100).toFixed(1)}%**
- Happy lock-confirmation to claim-confirmation interval: **${happy.lockConfirmationToClaimConfirmationSeconds} seconds**
- Happy-path recipient token slot before this run: **${BigInt(happy.recipientTokenBalanceBefore ?? 0) === 0n ? "new (zero balance)" : "already initialized (non-zero balance)"}**

Transactions:

- Happy lock: ${transaction(happy.lock.transactionHash)}
- Happy claim: ${transaction(happy.claimBySig.transactionHash)}
- Recovery lock: ${transaction(recovery.lock.transactionHash)}
- Recovery \`handleOps\`: ${transaction(recovery.recovery.transactionHash)}
- Recovery UserOperation hash: \`${recovery.recovery.userOperationHash}\`

${guarantee ? guaranteeSection(guarantee) : ""}Validated assertions:

- Both recipients received exactly the requested token amount.
- Both reservations were deleted and aggregate reserved liquidity returned to baseline.
- The recovery claimant held **${recovery.claimantEthBefore} wei before and ${recovery.claimantEthAfter} wei after**.
- Recovery required no prerequisite claimant transaction.
- The paymaster paid gas, the bundler beneficiary received EntryPoint fees, and EIP-7702 delegation was installed.

Approximate chain inclusion is derived from the local submission clock and the inclusion block timestamp, so it remains subject to clock skew. Testnet RPC polling and receipt-observation delays are excluded.

The BTC/adaptor completion in the happy-path run was emulated locally and is not reported as BTC latency. Deployment, initial vault funding, and paymaster funding are excluded from per-swap gas.
`;

const output = resolve("reports", "ETH_GAS_REPORT.md");
await writeFile(output, markdown);
console.log(`Wrote ${output}`);
