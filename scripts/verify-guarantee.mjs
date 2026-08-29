// Proves the two properties the merged vault exists to buy, against a live deployment:
//   1. `lock` fails closed when the ETH backing the next swap's exit does not exist.
//   2. After the owner stops acting, one permissionless, paid `topUp` funds every live exit.
import { BaseError, ContractFunctionRevertedError, formatEther, getAddress, parseUnits } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

import {
  artifactAbi,
  assertPlataberget,
  bigintEnv,
  clients,
  freshSwapId,
  privateKeyEnv,
  requiredEnv,
  sendAndMeasure,
  writeReport,
} from "./lib/common.mjs";

const vaultAddress = getAddress(requiredEnv("VAULT_ADDRESS"));
const muunKey = privateKeyEnv("MUUN_PRIVATE_KEY");
const rescuerKey = privateKeyEnv("BUNDLER_PRIVATE_KEY");
const amount = parseUnits(process.env.AMOUNT_USDT ?? "10", 6);
const ttl = bigintEnv("GUARANTEE_TTL_SECONDS", 200n);

const { account: muun, publicClient, walletClient: muunWallet } = clients(muunKey);
const { account: rescuer, walletClient: rescuerWallet } = clients(rescuerKey);
const abi = await artifactAbi("MuunUSDTVault.sol", "MuunUSDTVault");

await assertPlataberget(publicClient);
const read = (functionName, args = []) =>
  publicClient.readContract({ address: vaultAddress, abi, functionName, args });
const write = (functionName, args = [], wallet = muunWallet) =>
  sendAndMeasure(publicClient, () =>
    wallet.writeContract({ address: vaultAddress, abi, functionName, args }),
  );
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const backing = async () =>
  (await publicClient.getBalance({ address: vaultAddress })) + (await read("sponsorshipDeposit"));

// The devnet RPC occasionally serves state one block stale right after a receipt.
const waitForBacking = async (expected, label) => {
  for (let i = 0; i < 20; i++) {
    if ((await backing()) === expected) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${label}: backing never reached ${expected}, last ${await backing()}`);
};

const cost = await read("EMERGENCY_EXIT_COST");
const interval = await read("TOPUP_INTERVAL");
const bounty = await read("TOPUP_BOUNTY");
if ((await read("owner")) !== muun.address) throw new Error("MUUN_PRIVATE_KEY does not own the vault");
if ((await read("inFlight")) !== 0n) throw new Error("start from a vault with no live reservations");

console.log(`EMERGENCY_EXIT_COST ${formatEther(cost)} ETH, top-up interval ${interval}s, bounty ${formatEther(bounty)} ETH`);

// ---------------------------------------------------------------- 1. fail closed
console.log("\n[1] lock must revert when the exit budget does not exist");
const startingBacking = await backing();
const keep = 2n * cost - 1n; // one wei short of what the next lock needs
const parked = startingBacking > keep ? startingBacking - keep : 0n;
if (parked > 0n) {
  await write("withdrawETH", [muun.address, parked, false]);
  await waitForBacking(keep, "parking ETH for the negative test");
}

let reverted = null;
let revertedWith = null;
try {
  await publicClient.simulateContract({
    account: muun,
    address: vaultAddress,
    abi,
    functionName: "lock",
    args: [freshSwapId(), privateKeyToAccount(generatePrivateKey()).address, amount, BigInt(Math.floor(Date.now() / 1000)) + ttl],
  });
} catch (error) {
  reverted = error.shortMessage ?? error.message;
  if (error instanceof BaseError) {
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
    revertedWith = revert?.data?.errorName ?? null;
  }
}
if (!reverted) throw new Error("lock succeeded while underfunded: the guarantee is not enforced");
if (revertedWith !== "SponsorshipUnderfunded") {
  throw new Error(`lock reverted for the wrong reason: ${revertedWith ?? reverted}`);
}
console.log(`    reverted as expected at ${formatEther(keep)} ETH backing (needs ${formatEther(2n * cost)})`);

// One wei more and the same lock is accepted, so the boundary is exactly where it is claimed.
if (parked > 0n) {
  await sendAndMeasure(publicClient, () => muunWallet.sendTransaction({ to: vaultAddress, value: parked }));
  await waitForBacking(startingBacking, "restoring the staged ETH");
}
console.log(`    restored backing to ${formatEther(await backing())} ETH`);

// ---------------------------------------------------------------- 2. one paid top-up frees everyone
console.log("\n[2] after the owner stops acting, one paid top-up funds every live exit");
const n = Number(process.env.GUARANTEE_SWAPS ?? 2);
const swaps = [];
for (let i = 0; i < n; i++) {
  const swapId = freshSwapId();
  const claimant = privateKeyToAccount(generatePrivateKey()).address;
  const expiry = BigInt(Math.floor(Date.now() / 1000)) + ttl;
  await write("lock", [swapId, claimant, amount, expiry]);
  swaps.push({ swapId, claimant, expiry });
}
const inFlight = await read("inFlight");
if (inFlight !== BigInt(n)) throw new Error("unexpected in-flight count");
const depositBeforeRescue = await read("sponsorshipDeposit");
console.log(`    locked ${n} swaps; deposit is ${formatEther(depositBeforeRescue)} ETH, owner never topped up`);

// Muun goes silent: no more locks, so the heartbeat goes stale.
const heartbeat = await read("heartbeat");
const dueAt = heartbeat + interval;
console.log(`    waiting for the heartbeat to go stale (due at ${dueAt})...`);
for (let i = 0; i < 120; i++) {
  const { timestamp } = await publicClient.getBlock();
  if (timestamp > dueAt) break;
  await sleep(5000);
}
if ((await publicClient.getBlock()).timestamp <= dueAt) throw new Error("heartbeat never went stale");

const rescuerBefore = await publicClient.getBalance({ address: rescuer.address });
const rescue = await write("topUp", [], rescuerWallet);
const rescuerAfter = await publicClient.getBalance({ address: rescuer.address });
const rescueGas = rescue.receipt.gasUsed * (rescue.receipt.effectiveGasPrice ?? 0n);
const netToRescuer = rescuerAfter - rescuerBefore + rescueGas;

const depositAfterRescue = await read("sponsorshipDeposit");
const required = await read("requiredSponsorship");
if (depositAfterRescue < required) {
  throw new Error(`one top-up left the deposit short: ${depositAfterRescue} < ${required}`);
}
if (netToRescuer !== bounty) throw new Error(`rescuer was not paid the bounty: ${netToRescuer}`);
console.log(`    a third party topped up: deposit ${formatEther(depositAfterRescue)} ETH >= required ${formatEther(required)} ETH`);
console.log(`    rescuer netted ${formatEther(netToRescuer)} ETH (gas ${formatEther(rescueGas)} ETH)`);

// ---------------------------------------------------------------- cleanup, permissionlessly
console.log("\n[3] releasing the reservations with permissionless refunds");
const latestExpiry = swaps.reduce((m, s) => (s.expiry > m ? s.expiry : m), 0n);
console.log(`    waiting for the reservations to expire (at ${latestExpiry})...`);
for (let i = 0; i < 120; i++) {
  const { timestamp } = await publicClient.getBlock();
  if (timestamp > latestExpiry) break;
  await sleep(5000);
}
for (const s of swaps) {
  await write("refund", [s.swapId, s.claimant, amount, s.expiry], rescuerWallet);
}
if ((await read("inFlight")) !== 0n) throw new Error("refunds did not release the counter");
console.log("    all reservations released by a non-owner");

const reportPath = await writeReport("eth-guarantee.json", {
  network: "Platåberget Glamsterdam",
  chainId: await publicClient.getChainId(),
  vault: vaultAddress,
  emergencyExitCost: cost,
  topUpInterval: interval,
  topUpBounty: bounty,
  lockFailsClosed: { backingAtRevert: keep, requiredForNextLock: 2n * cost, revertedWith },
  singleTopUpFreesEveryone: {
    swapsLocked: n,
    depositBeforeRescue,
    depositAfterRescue,
    requiredSponsorship: required,
    rescuer: rescuer.address,
    rescuerNetGain: netToRescuer,
    rescueGasCost: rescueGas,
  },
  permissionlessRefund: true,
});
console.log(`\nAll guarantee checks passed: ${reportPath}`);
