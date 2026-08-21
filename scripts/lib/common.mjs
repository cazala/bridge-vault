import "dotenv/config";

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  keccak256,
  toHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

export const PLATABERGET_CHAIN_ID = 7_091_047_534;
export const ZERO_BYTES32 = `0x${"00".repeat(32)}`;

export const plataberget = defineChain({
  id: PLATABERGET_CHAIN_ID,
  name: "Platåberget Glamsterdam",
  nativeCurrency: { name: "Test Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: {
    default: { http: [process.env.PLATABERGET_RPC_URL ?? "https://rpc.plataberget.ethpandaops.io"] },
  },
  blockExplorers: {
    default: { name: "Dora", url: "https://dora.plataberget.ethpandaops.io" },
  },
});

export function requiredEnv(name) {
  const value = process.env[name];
  if (!value || value === "0x" || /^0x0{40}$/i.test(value)) {
    throw new Error(`${name} is required and cannot be zero`);
  }
  return value;
}

export function privateKeyEnv(name, { optional = false } = {}) {
  const value = process.env[name];
  if (!value || value === "0x") {
    if (optional) return undefined;
    throw new Error(`${name} is required`);
  }
  return value.startsWith("0x") ? value : `0x${value}`;
}

export function bigintEnv(name, fallback) {
  const value = process.env[name];
  return value === undefined || value === "" ? fallback : BigInt(value);
}

export function clients(privateKey) {
  const account = privateKeyToAccount(privateKey);
  const transport = http(plataberget.rpcUrls.default.http[0]);
  return {
    account,
    // Avoid stale block counts when transactions are submitted back-to-back.
    publicClient: createPublicClient({ chain: plataberget, transport, cacheTime: 0 }),
    walletClient: createWalletClient({ account, chain: plataberget, transport }),
  };
}

export async function assertPlataberget(publicClient) {
  const chainId = await publicClient.getChainId();
  if (chainId !== PLATABERGET_CHAIN_ID) {
    throw new Error(`expected Platåberget chain ${PLATABERGET_CHAIN_ID}, got ${chainId}`);
  }
}

export async function assertContract(publicClient, address, label) {
  const code = await publicClient.getCode({ address });
  if (!code || code === "0x") throw new Error(`${label} has no code at ${address}`);
  return code;
}

export async function artifactAbi(sourceName, contractName) {
  const path = resolve("out", sourceName, `${contractName}.json`);
  const artifact = JSON.parse(await readFile(path, "utf8"));
  return artifact.abi;
}

export function freshSwapId() {
  return keccak256(toHex(randomBytes(32)));
}

export async function sendAndMeasure(publicClient, send) {
  const submittedFromBlock = await publicClient.getBlockNumber();
  const submittedAtMs = Date.now();
  const hash = await send();
  const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 1 });
  const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
  if (receipt.status !== "success") throw new Error(`transaction reverted: ${hash}`);

  // The receipt-observation duration includes RPC retries. The block timestamp
  // gives a closer, although clock-dependent, estimate of actual inclusion.
  const approximateSecondsToInclusion = Math.max(
    0,
    Math.round((Number(block.timestamp) * 1_000 - submittedAtMs)) / 1_000,
  );

  return {
    receipt,
    block,
    metric: {
      transactionHash: hash,
      gasUsed: receipt.gasUsed,
      submittedAt: new Date(submittedAtMs).toISOString(),
      confirmationBlock: receipt.blockNumber,
      confirmationTimestamp: block.timestamp,
      blocksToConfirm: receipt.blockNumber - submittedFromBlock,
      approximateSecondsToInclusion,
    },
  };
}

export async function writeReport(name, value) {
  const directory = resolve("reports");
  await mkdir(directory, { recursive: true });
  const path = resolve(directory, name);
  await writeFile(
    path,
    `${JSON.stringify(value, (_, item) => (typeof item === "bigint" ? item.toString() : item), 2)}\n`,
  );
  return path;
}
