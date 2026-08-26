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
const paymasterAddress = getAddress(requiredEnv("RECOVERY_PAYMASTER_ADDRESS"));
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
const paymasterAbi = await artifactAbi("RecoveryPaymaster.sol", "RecoveryPaymaster");
const entryPointAbi = await artifactAbi("IEntryPoint.sol", "IEntryPoint");
const accountAbi = await artifactAbi("Simple7702Account.sol", "Simple7702Account");

await assertPlataberget(publicClient);
const [entryPointCode] = await Promise.all([
  assertContract(publicClient, entryPointAddress, "EntryPoint"),
  assertContract(publicClient, vaultAddress, "MuunUSDTVault"),
  assertContract(publicClient, tokenAddress, "MockUSDT"),
  assertContract(publicClient, paymasterAddress, "RecoveryPaymaster"),
  assertContract(publicClient, accountImplementation, "Simple7702Account"),
]);

const [
  owner,
  paymasterVault,
  paymasterEntryPoint,
  implementationEntryPoint,
  claimantEthBefore,
  feeEstimate,
  maxCostCap,
  availableDeposit,
] =
  await Promise.all([
    publicClient.readContract({ address: vaultAddress, abi: vaultAbi, functionName: "owner" }),
    publicClient.readContract({ address: paymasterAddress, abi: paymasterAbi, functionName: "vault" }),
    publicClient.readContract({ address: paymasterAddress, abi: paymasterAbi, functionName: "entryPoint" }),
    publicClient.readContract({ address: accountImplementation, abi: accountAbi, functionName: "entryPoint" }),
    publicClient.getBalance({ address: claimant.address }),
    publicClient.estimateFeesPerGas(),
    publicClient.readContract({
      address: paymasterAddress,
      abi: paymasterAbi,
      functionName: "maxCostPerUserOp",
    }),
    publicClient.readContract({
      address: entryPointAddress,
      abi: entryPointAbi,
      functionName: "balanceOf",
      args: [paymasterAddress],
    }),
  ]);
if (getAddress(owner) !== muun.address) throw new Error("MUUN_PRIVATE_KEY does not control vault owner");
if (getAddress(paymasterVault) !== vaultAddress) throw new Error("paymaster is configured for another vault");
if (getAddress(paymasterEntryPoint) !== entryPointAddress) throw new Error("paymaster EntryPoint mismatch");
if (getAddress(implementationEntryPoint) !== entryPointAddress) throw new Error("account EntryPoint mismatch");
if (claimantEthBefore !== 0n) throw new Error("recovery claimant must hold exactly zero ETH");

const verificationGas = bigintEnv("RECOVERY_VERIFICATION_GAS_LIMIT", 350_000n);
const callGas = bigintEnv("RECOVERY_CALL_GAS_LIMIT", 350_000n);
const paymasterVerificationGas = bigintEnv("PAYMASTER_VERIFICATION_GAS_LIMIT", 350_000n);
const preVerificationGas = bigintEnv("PRE_VERIFICATION_GAS", 100_000n);
const maxPriorityFeePerGas = bigintEnv(
  "MAX_PRIORITY_FEE_PER_GAS",
  feeEstimate.maxPriorityFeePerGas ?? 1_000_000_000n,
);
const maxFeePerGas = bigintEnv("MAX_FEE_PER_GAS", feeEstimate.maxFeePerGas ?? maxPriorityFeePerGas);
const declaredMaxCost =
  (verificationGas + callGas + paymasterVerificationGas + preVerificationGas) * maxFeePerGas;
if (declaredMaxCost > maxCostCap) {
  throw new Error(
    `declared UserOperation maxCost ${declaredMaxCost} wei exceeds paymaster cap ${maxCostCap} wei; ` +
      "deploy a paymaster with a higher MAX_COST_PER_USER_OP or lower the gas/fee envelope",
  );
}
if (availableDeposit <= declaredMaxCost) {
  throw new Error(
    `paymaster deposit ${availableDeposit} wei does not exceed UserOperation maxCost ${declaredMaxCost} wei`,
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
    args: [paymasterAddress],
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
  paymasterAddress,
  toHex(paymasterVerificationGas, { size: 16 }),
  toHex(0n, { size: 16 }),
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
  publicClient.readContract({ address: entryPointAddress, abi: entryPointAbi, functionName: "balanceOf", args: [paymasterAddress] }),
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
if (sponsoredCost !== userOpEvent.args.actualGasCost) throw new Error("paymaster deposit delta mismatch");
if (beneficiaryCredit !== sponsoredCost) throw new Error("beneficiary did not receive EntryPoint fees");
if ((codeAfter ?? "0x").toLowerCase() !== expectedDelegation) throw new Error("7702 delegation code mismatch");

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
  paymasterDepositBefore: depositBefore,
  paymasterDepositAfter: depositAfter,
  claimantEthBefore,
  claimantEthAfter,
  assertions: {
    noPrerequisiteClaimantTransaction: authorizationNonce === 0,
    recipientTokenDelta: recipientTokenAfter - recipientTokenBefore,
    reservedReturnedToBaseline: true,
    reservationDeleted: true,
    paymasterPaidGas: true,
    beneficiaryReceivedEntryPointFees: true,
    delegationInstalled: true,
  },
  entryPointCodeBytes: (entryPointCode.length - 2) / 2,
});

console.log(`Recovery path complete: ${reportPath}`);
console.log(`handleOps: ${recovered.metric.transactionHash}`);
console.log(`UserOp:   ${userOpHash}`);
