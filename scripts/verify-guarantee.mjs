// Proves the properties the funding guarantee rests on, against a live deployment:
//   1. `lock` fails closed when the EntryPoint deposit cannot cover the swap being opened.
//   2. Anyone can restore the vault with EntryPoint.depositTo — no vault code, no permission.
//   3. The deposit backing live reservations cannot be withdrawn, not even by the owner.
//   4. Expired reservations release without the owner.
import {
  BaseError,
  ContractFunctionRevertedError,
  formatEther,
  getAddress,
  parseUnits,
} from "viem";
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
const entryPointAddress = getAddress(requiredEnv("ENTRY_POINT_ADDRESS"));
const muunKey = privateKeyEnv("MUUN_PRIVATE_KEY");
const strangerKey = privateKeyEnv("BUNDLER_PRIVATE_KEY");
const amount = parseUnits(process.env.AMOUNT_USDT ?? "10", 6);
const ttl = bigintEnv("GUARANTEE_TTL_SECONDS", 200n);

const { account: muun, publicClient, walletClient: muunWallet } = clients(muunKey);
const { account: stranger, walletClient: strangerWallet } = clients(strangerKey);
const abi = await artifactAbi("MuunUSDTVault.sol", "MuunUSDTVault");
const entryPointAbi = await artifactAbi("IEntryPoint.sol", "IEntryPoint");

await assertPlataberget(publicClient);
const read = (functionName, args = []) =>
  publicClient.readContract({ address: vaultAddress, abi, functionName, args });
const write = (functionName, args = [], wallet = muunWallet) =>
  sendAndMeasure(publicClient, () =>
    wallet.writeContract({ address: vaultAddress, abi, functionName, args }),
  );
const deposit = () => read("sponsorshipDeposit");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The devnet RPC occasionally serves state one block stale right after a receipt.
const waitForDeposit = async (expected, label) => {
  for (let i = 0; i < 20; i++) {
    if ((await deposit()) === expected) return;
    await sleep(1000);
  }
  throw new Error(`${label}: deposit never reached ${expected}, last ${await deposit()}`);
};

const revertNameOf = async (fn, args, account = muun) => {
  try {
    await publicClient.simulateContract({ account, address: vaultAddress, abi, functionName: fn, args });
    return null;
  } catch (error) {
    if (error instanceof BaseError) {
      const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
      return revert?.data?.errorName ?? error.shortMessage ?? "unknown";
    }
    return error.shortMessage ?? error.message;
  }
};

const cost = await read("EMERGENCY_EXIT_COST");
if ((await read("owner")) !== muun.address) throw new Error("MUUN_PRIVATE_KEY does not own the vault");
if ((await read("inFlight")) !== 0n) throw new Error("start from a vault with no live reservations");

const freshClaimant = () => privateKeyToAccount(generatePrivateKey()).address;
const expiryFromNow = async () => (await publicClient.getBlock()).timestamp + ttl;

console.log(`EMERGENCY_EXIT_COST ${formatEther(cost)} ETH`);

// ---------------------------------------------------------------- 1. fail closed
console.log("\n[1] lock must revert when the deposit cannot cover the swap");
const startingDeposit = await deposit();
const parked = startingDeposit > cost - 1n ? startingDeposit - (cost - 1n) : 0n;
if (parked > 0n) {
  await write("withdrawETH", [muun.address, parked, true]);
  await waitForDeposit(cost - 1n, "parking the deposit");
}

const underfunded = await revertNameOf("lock", [freshSwapId(), freshClaimant(), amount, await expiryFromNow()]);
if (underfunded !== "SponsorshipUnderfunded") {
  throw new Error(`lock did not fail closed: ${underfunded ?? "it succeeded"}`);
}
console.log(`    reverted SponsorshipUnderfunded at ${formatEther(cost - 1n)} ETH, one wei short of ${formatEther(cost)}`);

// ---------------------------------------------------------------- 2. anyone can repair it
console.log("\n[2] a third party restores it with EntryPoint.depositTo");
await sendAndMeasure(publicClient, () =>
  strangerWallet.writeContract({
    address: entryPointAddress,
    abi: entryPointAbi,
    functionName: "depositTo",
    args: [vaultAddress],
    value: 1n,
  }),
);
await waitForDeposit(cost, "third-party repair");

const swapId = freshSwapId();
const claimant = freshClaimant();
const expiry = await expiryFromNow();
await write("lock", [swapId, claimant, amount, expiry]);
if ((await read("inFlight")) !== 1n) throw new Error("lock did not take effect");
console.log(`    ${stranger.address} credited 1 wei; the next lock succeeded with no vault code involved`);

// ---------------------------------------------------------------- 3. the budget is not extractable
console.log("\n[3] the deposit backing a live reservation is not withdrawable");
const surplus = (await deposit()) - (await read("requiredSponsorship"));
const overdraw = await revertNameOf("withdrawETH", [muun.address, surplus + 1n, true]);
if (overdraw !== "SponsorshipUnderfunded") {
  throw new Error(`the owner could withdraw the backing: ${overdraw ?? "it succeeded"}`);
}
console.log(`    owner cannot take ${formatEther(surplus + 1n)} ETH; the ${formatEther(cost)} ETH budget is locked behind the reservation`);

// ---------------------------------------------------------------- 4. release without the owner
console.log("\n[4] the reservation releases without the owner");
let now = (await publicClient.getBlock()).timestamp;
if (now <= expiry) {
  console.log(`    waiting for expiry (at ${expiry})...`);
  for (let i = 0; i < 120; i++) {
    if ((await publicClient.getBlock()).timestamp > expiry) break;
    await sleep(5000);
  }
}
await write("refund", [swapId, claimant, amount, expiry], strangerWallet);
if ((await read("inFlight")) !== 0n) throw new Error("refund did not release the counter");
console.log(`    ${stranger.address} refunded it; inFlight back to 0`);

// restore the deposit for subsequent runs
if (parked > 0n) {
  await sendAndMeasure(publicClient, () =>
    muunWallet.writeContract({
      address: entryPointAddress,
      abi: entryPointAbi,
      functionName: "depositTo",
      args: [vaultAddress],
      value: parked,
    }),
  );
}

const reportPath = await writeReport("eth-guarantee.json", {
  network: "Platåberget Glamsterdam",
  chainId: await publicClient.getChainId(),
  vault: vaultAddress,
  emergencyExitCost: cost,
  lockFailsClosed: { depositAtRevert: cost - 1n, requiredForNextLock: cost, revertedWith: underfunded },
  anyoneCanRestore: { by: stranger.address, viaEntryPointDepositTo: true, nextLockSucceeded: true },
  backingNotWithdrawable: { attempted: surplus + 1n, revertedWith: overdraw },
  permissionlessRefund: { by: stranger.address },
});
console.log(`\nAll guarantee checks passed: ${reportPath}`);
