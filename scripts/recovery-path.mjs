import {
  concatHex,
  encodeFunctionData,
  getAddress,
  hashTypedData,
  parseEventLogs,
  parseUnits,
  toHex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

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
const entryPointAddress = getAddress(requiredEnv("ENTRY_POINT_ADDRESS"));
const accountImplementation = getAddress(requiredEnv("SIMPLE_7702_ACCOUNT_ADDRESS"));
const recipient = getAddress(requiredEnv("RECOVERY_RECIPIENT_ADDRESS"));
const muunKey = privateKeyEnv("MUUN_PRIVATE_KEY");
const bundlerKey = privateKeyEnv("BUNDLER_PRIVATE_KEY");
const claimantKey =
  privateKeyEnv("RECOVERY_CLAIMANT_PRIVATE_KEY", { optional: true }) ?? generatePrivateKey();
const claimant = privateKeyToAccount(claimantKey);
const amount = parseUnits(process.env.AMOUNT_USDT ?? "10", 6);
const ttl = bigintEnv("RESERVATION_TTL_SECONDS", 3_600n);

const { account: muun, publicClient, walletClient: muunWallet } = clients(muunKey);
const { account: bundler, walletClient: bundlerWallet } = clients(bundlerKey);
const vaultAbi = await artifactAbi("MuunUSDTVault.sol", "MuunUSDTVault");
const tokenAbi = await artifactAbi("MockUSDT.sol", "MockUSDT");
const entryPointAbi = await artifactAbi("IEntryPoint.sol", "IEntryPoint");
const accountAbi = await artifactAbi("Simple7702Account.sol", "Simple7702Account");

await assertPlataberget(publicClient);
const [entryPointCode] = await Promise.all([
  assertContract(publicClient, entryPointAddress, "EntryPoint"),
  assertContract(publicClient, vaultAddress, "MuunUSDTVault"),
  assertContract(publicClient, tokenAddress, "MockUSDT"),
  assertContract(publicClient, accountImplementation, "Simple7702Account"),
]);

const vaultRead = (functionName, args = []) =>
  publicClient.readContract({ address: vaultAddress, abi: vaultAbi, functionName, args });

const [
  owner,
  vaultEntryPoint,
  vaultAccountImplementation,
  implementationEntryPoint,
  claimantEthBefore,
  feeEstimate,
  maxCostCap,
  exitGasEnvelope,
  inFlightBefore,
  vaultEthBalance,
  availableDeposit,
  depositInfo,
] = await Promise.all([
  vaultRead("owner"),
  vaultRead("entryPoint"),
  vaultRead("accountImplementation"),
  publicClient.readContract({ address: accountImplementation, abi: accountAbi, functionName: "entryPoint" }),
  publicClient.getBalance({ address: claimant.address }),
  publicClient.estimateFeesPerGas(),
  vaultRead("EMERGENCY_EXIT_COST"),
  vaultRead("EXIT_GAS_ENVELOPE"),
  vaultRead("inFlight"),
  publicClient.getBalance({ address: vaultAddress }),
  vaultRead("sponsorshipDeposit"),
  publicClient.readContract({
    address: entryPointAddress,
    abi: entryPointAbi,
    functionName: "getDepositInfo",
    args: [vaultAddress],
  }),
]);
if (getAddress(owner) !== muun.address) throw new Error("MUUN_PRIVATE_KEY does not control vault owner");
if (getAddress(vaultEntryPoint) !== entryPointAddress) throw new Error("vault EntryPoint mismatch");
if (getAddress(vaultAccountImplementation) !== accountImplementation) {
  throw new Error(
    "vault pins a different 7702 delegate; SIMPLE_7702_ACCOUNT_ADDRESS does not match the vault",
  );
}
if (getAddress(implementationEntryPoint) !== entryPointAddress) throw new Error("account EntryPoint mismatch");
if (claimantEthBefore !== 0n) throw new Error("recovery claimant must hold exactly zero ETH");

// The paymaster reads its own storage during validation, so it must be staked for a bundler to
// accept the operation, and `lock` refuses new swaps while it is not.
if (!depositInfo.staked) throw new Error("vault is not staked on the EntryPoint");

// One budget per live reservation, the one about to be locked included. depositTo is
// permissionless, so this credits the vault's deposit without going through vault code.
const requiredAfterLock = (inFlightBefore + 1n) * maxCostCap;
if (availableDeposit < requiredAfterLock) {
  const shortfall = requiredAfterLock - availableDeposit;
  console.log(`crediting ${shortfall} wei to the vault's EntryPoint deposit`);
  await sendAndMeasure(publicClient, () =>
    muunWallet.writeContract({
      address: entryPointAddress,
      abi: entryPointAbi,
      functionName: "depositTo",
      args: [vaultAddress],
      value: shortfall,
    }),
  );
}

const verificationGas = bigintEnv("RECOVERY_VERIFICATION_GAS_LIMIT", 250_000n);
const callGas = bigintEnv("RECOVERY_CALL_GAS_LIMIT", 250_000n);
const paymasterVerificationGas = bigintEnv("PAYMASTER_VERIFICATION_GAS_LIMIT", 100_000n);
const preVerificationGas = bigintEnv("PRE_VERIFICATION_GAS", 100_000n);
// Kept at zero: validation returns an empty context, so postOp is never called. It is named here
// so it cannot drift out of the maxCost formula below.
const paymasterPostOpGas = 0n;
const maxPriorityFeePerGas = bigintEnv(
  "MAX_PRIORITY_FEE_PER_GAS",
  feeEstimate.maxPriorityFeePerGas ?? 1_000_000_000n,
);
const maxFeePerGas = bigintEnv("MAX_FEE_PER_GAS", feeEstimate.maxFeePerGas ?? maxPriorityFeePerGas);
const declaredGas =
  verificationGas + callGas + paymasterVerificationGas + paymasterPostOpGas + preVerificationGas;
const declaredMaxCost = declaredGas * maxFeePerGas;
if (declaredGas > exitGasEnvelope) {
  throw new Error(
    `declared gas ${declaredGas} exceeds the vault's EXIT_GAS_ENVELOPE ${exitGasEnvelope}`,
  );
}
if (declaredMaxCost > maxCostCap) {
  throw new Error(
    `declared UserOperation maxCost ${declaredMaxCost} wei exceeds EMERGENCY_EXIT_COST ${maxCostCap} wei; ` +
      "lower the gas/fee envelope or redeploy with a higher MAX_SPONSORED_FEE_PER_GAS",
  );
}

const latestBlock = await publicClient.getBlock();
const expiry = latestBlock.timestamp + ttl;
const swapId = freshSwapId();
const reservedBefore = await publicClient.readContract({
  address: vaultAddress,
  abi: vaultAbi,
  functionName: "reserved",
});
const recipientTokenBefore = await publicClient.readContract({
  address: tokenAddress,
  abi: tokenAbi,
  functionName: "balanceOf",
  args: [recipient],
});

const locked = await sendAndMeasure(publicClient, () =>
  muunWallet.writeContract({
    address: vaultAddress,
    abi: vaultAbi,
    functionName: "lock",
    args: [swapId, claimant.address, amount, expiry],
  }),
);

// `lock` itself guarantees this, so a shortfall here is a bug rather than something to repair.
const depositAfterLock = await vaultRead("sponsorshipDeposit");
if (depositAfterLock < declaredMaxCost) {
  throw new Error(
    `deposit ${depositAfterLock} wei is below the operation's maxCost ${declaredMaxCost} wei ` +
      "even though lock succeeded; the funding guarantee is not holding",
  );
}

const [userOpNonce, authorizationNonce, depositBefore] = await Promise.all([
  publicClient.readContract({
    address: entryPointAddress,
    abi: entryPointAbi,
    functionName: "getNonce",
    args: [claimant.address, 0n],
  }),
  publicClient.getTransactionCount({ address: claimant.address, blockTag: "pending" }),
  publicClient.readContract({
    address: entryPointAddress,
    abi: entryPointAbi,
    functionName: "balanceOf",
    args: [vaultAddress],
  }),
]);

const pack128 = (high, low) => concatHex([toHex(high, { size: 16 }), toHex(low, { size: 16 })]);
const innerCall = encodeFunctionData({
  abi: vaultAbi,
  functionName: "claimSelf",
  args: [swapId, amount, recipient, expiry],
});
const outerCall = encodeFunctionData({
  abi: accountAbi,
  functionName: "execute",
  args: [vaultAddress, 0n, innerCall],
});
const paymasterAndData = concatHex([
  vaultAddress,
  toHex(paymasterVerificationGas, { size: 16 }),
  toHex(paymasterPostOpGas, { size: 16 }),
]);
const accountGasLimits = pack128(verificationGas, callGas);
const gasFees = pack128(maxPriorityFeePerGas, maxFeePerGas);

const userOp = {
  sender: claimant.address,
  nonce: userOpNonce,
  initCode: "0x7702",
  callData: outerCall,
  accountGasLimits,
  preVerificationGas,
  gasFees,
  paymasterAndData,
  signature: "0x",
};

// EntryPoint v0.9 hashes the 7702 delegate address in place of the 0x7702 marker.
const userOpHash = hashTypedData({
  domain: {
    name: "ERC4337",
    version: "1",
    chainId: await publicClient.getChainId(),
    verifyingContract: entryPointAddress,
  },
  types: {
    PackedUserOperation: [
      { name: "sender", type: "address" },
      { name: "nonce", type: "uint256" },
      { name: "initCode", type: "bytes" },
      { name: "callData", type: "bytes" },
      { name: "accountGasLimits", type: "bytes32" },
      { name: "preVerificationGas", type: "uint256" },
      { name: "gasFees", type: "bytes32" },
      { name: "paymasterAndData", type: "bytes" },
    ],
  },
  primaryType: "PackedUserOperation",
  message: { ...userOp, initCode: accountImplementation },
});
userOp.signature = await claimant.sign({ hash: userOpHash });

const authorization = await claimant.signAuthorization({
  address: accountImplementation,
  chainId: await publicClient.getChainId(),
  nonce: authorizationNonce,
});
const beneficiary = getAddress(process.env.BUNDLER_BENEFICIARY ?? bundler.address);
const [beneficiaryBefore, bundlerBefore] = await Promise.all([
  publicClient.getBalance({ address: beneficiary }),
  publicClient.getBalance({ address: bundler.address }),
]);
const handleOpsData = encodeFunctionData({
  abi: entryPointAbi,
  functionName: "handleOps",
  args: [[userOp], beneficiary],
});

const recovered = await sendAndMeasure(publicClient, () =>
  bundlerWallet.sendTransaction({
    to: entryPointAddress,
    data: handleOpsData,
    gas: bigintEnv("OUTER_HANDLE_OPS_GAS_LIMIT", 2_000_000n),
    authorizationList: [authorization],
  }),
);

const userOpEvents = parseEventLogs({
  abi: entryPointAbi,
  logs: recovered.receipt.logs,
  eventName: "UserOperationEvent",
});
const userOpEvent = userOpEvents.find((event) => event.args.userOpHash === userOpHash);
if (!userOpEvent) throw new Error("UserOperationEvent was not emitted");
if (!userOpEvent.args.success) throw new Error("UserOperation execution failed");

const [claimantEthAfter, recipientTokenAfter, reservedAfter, reservationAfter, depositAfter, codeAfter,
  beneficiaryAfter, bundlerAfter] = await Promise.all([
  publicClient.getBalance({ address: claimant.address }),
  publicClient.readContract({ address: tokenAddress, abi: tokenAbi, functionName: "balanceOf", args: [recipient] }),
  publicClient.readContract({ address: vaultAddress, abi: vaultAbi, functionName: "reserved" }),
  publicClient.readContract({ address: vaultAddress, abi: vaultAbi, functionName: "reservations", args: [swapId] }),
  publicClient.readContract({ address: entryPointAddress, abi: entryPointAbi, functionName: "balanceOf", args: [vaultAddress] }),
  publicClient.getCode({ address: claimant.address }),
  publicClient.getBalance({ address: beneficiary }),
  publicClient.getBalance({ address: bundler.address }),
]);

const sponsoredCost = depositBefore - depositAfter;
const outerTransactionCost =
  recovered.receipt.gasUsed * (recovered.receipt.effectiveGasPrice ?? maxFeePerGas);
const beneficiaryCredit = beneficiary === bundler.address
  ? bundlerAfter - bundlerBefore + outerTransactionCost
  : beneficiaryAfter - beneficiaryBefore;
const expectedDelegation = concatHex(["0xef0100", accountImplementation]).toLowerCase();

if (claimantEthAfter !== 0n) throw new Error("claimant received or spent ETH");
if (recipientTokenAfter - recipientTokenBefore !== amount) throw new Error("recovery token delta is incorrect");
if (reservedAfter !== reservedBefore) throw new Error("reserved total did not return to baseline");
if (reservationAfter !== ZERO_BYTES32) throw new Error("reservation was not deleted");
if (sponsoredCost !== userOpEvent.args.actualGasCost) throw new Error("vault deposit delta mismatch");
if (beneficiaryCredit !== sponsoredCost) throw new Error("beneficiary did not receive EntryPoint fees");
if ((codeAfter ?? "0x").toLowerCase() !== expectedDelegation) throw new Error("7702 delegation code mismatch");

const [inFlightAfter, requiredAfter] = await Promise.all([
  vaultRead("inFlight"),
  vaultRead("requiredSponsorship"),
]);
if (inFlightAfter !== inFlightBefore) throw new Error("in-flight counter did not return to baseline");
if (depositAfter < requiredAfter) throw new Error("deposit no longer backs the remaining swaps");

// One sponsored attempt per claimant: the EntryPoint has advanced this sender's nonce, and the
// vault declines the sequence it would now accept. Checked by eth_call, so it costs nothing.
const retryOp = { ...userOp, nonce: 1n, signature: "0x" };
const retryRejection = await publicClient.readContract({
  address: vaultAddress,
  abi: vaultAbi,
  functionName: "sponsorshipRejection",
  args: [retryOp, declaredMaxCost],
});
const rejectNonce = await vaultRead("REJECT_NONCE");
if (retryRejection !== rejectNonce) throw new Error("a second sponsored attempt was not declined");

const reportPath = await writeReport("eth-recovery-path.json", {
  network: "Platåberget Glamsterdam",
  chainId: await publicClient.getChainId(),
  swapId,
  claimant: claimant.address,
  recoveryRecipient: recipient,
  bundler: bundler.address,
  beneficiary,
  amount,
  recipientTokenBalanceBefore: recipientTokenBefore,
  expiry,
  lock: locked.metric,
  recovery: {
    ...recovered.metric,
    userOperationHash: userOpHash,
    actualGasCost: userOpEvent.args.actualGasCost,
    actualGasUsed: userOpEvent.args.actualGasUsed,
  },
  vaultDepositBefore: depositBefore,
  vaultDepositAfter: depositAfter,
  emergencyExitCost: maxCostCap,
  exitGasEnvelope,
  declaredGas,
  declaredMaxCost,
  vaultEthBalanceBefore: vaultEthBalance,
  claimantEthBefore,
  claimantEthAfter,
  assertions: {
    noPrerequisiteClaimantTransaction: authorizationNonce === 0,
    recipientTokenDelta: recipientTokenAfter - recipientTokenBefore,
    reservedReturnedToBaseline: true,
    reservationDeleted: true,
    paymasterPaidGas: true,
    inFlightReturnedToBaseline: true,
    depositStillBacksRemainingSwaps: true,
    secondSponsoredAttemptDeclined: true,
    beneficiaryReceivedEntryPointFees: true,
    delegationInstalled: true,
  },
  entryPointCodeBytes: (entryPointCode.length - 2) / 2,
});

console.log(`Recovery path complete: ${reportPath}`);
console.log(`handleOps: ${recovered.metric.transactionHash}`);
console.log(`UserOp:   ${userOpHash}`);
