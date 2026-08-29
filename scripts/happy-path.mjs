import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { getAddress, parseUnits } from "viem";

import {
  artifactAbi,
  assertContract,
  assertPlataberget,
  bigintEnv,
  clients,
  freshSwapId,
  privateKeyEnv,
  requiredEnv,
  sendAndMeasure,
  writeReport,
  ZERO_BYTES32,
} from "./lib/common.mjs";

const vaultAddress = getAddress(requiredEnv("VAULT_ADDRESS"));
const tokenAddress = getAddress(requiredEnv("TOKEN_ADDRESS"));
const recipient = getAddress(requiredEnv("RECIPIENT_ADDRESS"));
const muunKey = privateKeyEnv("MUUN_PRIVATE_KEY");
const claimantKey = privateKeyEnv("HAPPY_CLAIMANT_PRIVATE_KEY", { optional: true }) ?? generatePrivateKey();
const claimant = privateKeyToAccount(claimantKey);
const amount = parseUnits(process.env.AMOUNT_USDT ?? "10", 6);
const ttl = bigintEnv("RESERVATION_TTL_SECONDS", 3_600n);

const { account: muun, publicClient, walletClient } = clients(muunKey);
const vaultAbi = await artifactAbi("MuunUSDTVault.sol", "MuunUSDTVault");
const tokenAbi = await artifactAbi("MockUSDT.sol", "MockUSDT");

await assertPlataberget(publicClient);
await Promise.all([
  assertContract(publicClient, vaultAddress, "MuunUSDTVault"),
  assertContract(publicClient, tokenAddress, "MockUSDT"),
]);

const vaultRead = (functionName, args = []) =>
  publicClient.readContract({ address: vaultAddress, abi: vaultAbi, functionName, args });

const [
  owner,
  configuredToken,
  freeLiquidity,
  latestBlock,
  entryPointAddress,
  exitCost,
  inFlightBefore,
  vaultEth,
  vaultDeposit,
] = await Promise.all([
  vaultRead("owner"),
  vaultRead("token"),
  vaultRead("freeLiquidity"),
  publicClient.getBlock(),
  vaultRead("entryPoint"),
  vaultRead("EMERGENCY_EXIT_COST"),
  vaultRead("inFlight"),
  publicClient.getBalance({ address: vaultAddress }),
  vaultRead("sponsorshipDeposit"),
]);
if (getAddress(owner) !== muun.address) throw new Error("MUUN_PRIVATE_KEY does not control vault owner");
if (getAddress(configuredToken) !== tokenAddress) throw new Error("TOKEN_ADDRESS does not match vault token");
if (freeLiquidity < amount) throw new Error("vault has insufficient free mUSDT liquidity");

// `lock` now also gates on sponsorship solvency and on the paymaster being staked. Check both
// here so a failure reads as a funding problem rather than an opaque revert.
const entryPointAbi = await artifactAbi("IEntryPoint.sol", "IEntryPoint");
const depositInfo = await publicClient.readContract({
  address: getAddress(entryPointAddress),
  abi: entryPointAbi,
  functionName: "getDepositInfo",
  args: [vaultAddress],
});
if (!depositInfo.staked) throw new Error("vault is not staked on the EntryPoint; lock will revert");

const requiredAfterLock = (inFlightBefore + 2n) * exitCost;
if (vaultEth + vaultDeposit < requiredAfterLock) {
  throw new Error(
    `vault holds ${vaultEth + vaultDeposit} wei but needs ${requiredAfterLock} wei to cover ` +
      `${inFlightBefore + 1n} in-flight swap(s) plus the standing top-up reserve; ` +
      "send ETH to the vault before locking",
  );
}

const swapId = freshSwapId();
const expiry = latestBlock.timestamp + ttl;
const reservedBefore = await publicClient.readContract({
  address: vaultAddress,
  abi: vaultAbi,
  functionName: "reserved",
});
const recipientBefore = await publicClient.readContract({
  address: tokenAddress,
  abi: tokenAbi,
  functionName: "balanceOf",
  args: [recipient],
});

const locked = await sendAndMeasure(publicClient, () =>
  walletClient.writeContract({
    address: vaultAddress,
    abi: vaultAbi,
    functionName: "lock",
    args: [swapId, claimant.address, amount, expiry],
  }),
);

// This local signing step emulates completion of the BTC/adaptor side. Only the
// destination-bound signature is handed to the Muun relayer transaction.
const signature = await claimant.signTypedData({
  domain: {
    name: "Muun USDT Vault",
    version: "1",
    chainId: await publicClient.getChainId(),
    verifyingContract: vaultAddress,
  },
  types: {
    Claim: [
      { name: "swapId", type: "bytes32" },
      { name: "amount", type: "uint256" },
      { name: "recipient", type: "address" },
      { name: "expiry", type: "uint48" },
    ],
  },
  primaryType: "Claim",
  message: { swapId, amount, recipient, expiry },
});

const claimed = await sendAndMeasure(publicClient, () =>
  walletClient.writeContract({
    address: vaultAddress,
    abi: vaultAbi,
    functionName: "claimBySig",
    args: [swapId, amount, recipient, expiry, signature],
  }),
);

const [recipientAfter, reservedAfter, reservationAfter] = await Promise.all([
  publicClient.readContract({ address: tokenAddress, abi: tokenAbi, functionName: "balanceOf", args: [recipient] }),
  publicClient.readContract({ address: vaultAddress, abi: vaultAbi, functionName: "reserved" }),
  publicClient.readContract({ address: vaultAddress, abi: vaultAbi, functionName: "reservations", args: [swapId] }),
]);

if (recipientAfter - recipientBefore !== amount) throw new Error("recipient mUSDT delta is incorrect");
if (reservedAfter !== reservedBefore) throw new Error("reserved total did not return to its initial value");
if (reservationAfter !== ZERO_BYTES32) throw new Error("reservation was not deleted");

const reportPath = await writeReport("eth-happy-path.json", {
  network: "Platåberget Glamsterdam",
  chainId: await publicClient.getChainId(),
  swapId,
  claimant: claimant.address,
  recipient,
  amount,
  recipientTokenBalanceBefore: recipientBefore,
  expiry,
  lock: locked.metric,
  claimBySig: claimed.metric,
  lockConfirmationToClaimConfirmationSeconds: Number(
    claimed.block.timestamp - locked.block.timestamp,
  ),
  adaptorCompletion: "emulated locally; excluded from network latency",
  assertions: {
    recipientTokenDelta: recipientAfter - recipientBefore,
    reservedReturnedToBaseline: true,
    reservationDeleted: true,
    relayReceivedOnlySignature: true,
  },
});

console.log(`Happy path complete: ${reportPath}`);
console.log(`lock:       ${locked.metric.transactionHash}`);
console.log(`claimBySig: ${claimed.metric.transactionHash}`);
