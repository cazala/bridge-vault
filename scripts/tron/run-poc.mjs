// TRON last-leg PoC. Mirrors scripts/run-poc.mjs on the Ethereum side:
//   Happy path    - lock, then a relayed TIP-712 claimBySig paid for by Muun.
//   Recovery path - lock, then a claim broadcast by a THIRD PARTY holding zero TRX
//                   through SponsoredClaimGateway, whose Energy the sponsor pays.
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { encodeAbiParameters } from "viem";
import { sign } from "viem/accounts";
import tronwebPkg from "tronweb";
import { loadEnv, client, trx, waitForReceipt, freshBalance } from "./lib/env.mjs";

const env = loadEnv();
const abiOf = (dir, name) =>
  JSON.parse(readFileSync(new URL(`../../tron/out/${dir}/${name}.json`, import.meta.url), "utf8")).abi;

const AMOUNT = Math.round(Number(env.AMOUNT_USDT ?? 10) * 1e6);
const TTL = Number(env.RESERVATION_TTL_SECONDS ?? 3600);

const deployer = client(env, env.DEPLOYER_PRIVATE_KEY);
const muun = client(env, env.MUUN_PRIVATE_KEY);
const { TronWeb } = tronwebPkg;

// A zero-TRX relay needs ~312 Bandwidth per contract call out of a 600/day rolling
// quota, so an account gets roughly one attempt per 24h. Rather than depend on a
// reused account's quota, mint a fresh one per run and activate it with
// createAccount, which leaves it holding exactly zero TRX.
async function freshZeroTrxRelay() {
  const a = TronWeb.createRandom();
  const pk = a.privateKey.replace(/^0x/, "");
  const addr = TronWeb.address.fromPrivateKey(pk);
  const tx = await deployer.transactionBuilder.createAccount(addr, env.DEPLOYER_ADDRESS);
  const r = await deployer.trx.sendRawTransaction(await deployer.trx.sign(tx));
  if (r.code) throw new Error(Buffer.from(r.message, "hex").toString());
  await waitForReceipt(deployer, r.txid);
  return { pk, addr };
}

// Fresh recipients per run so the cold/warm measurement is repeatable: a recipient
// warmed by a previous run would silently turn the cold case into a warm one.
function freshAddress() {
  const a = TronWeb.createRandom();
  const pk = a.privateKey.replace(/^0x/, "");
  return { pk, addr: TronWeb.address.fromPrivateKey(pk) };
}

const tokenAbi = abiOf("MockTetherUSDT.sol", "MockTetherUSDT");
const vaultAbi = abiOf("MuunUSDTVault.sol", "MuunUSDTVault");
const gatewayAbi = abiOf("SponsoredClaimGateway.sol", "SponsoredClaimGateway");

const TOKEN = env.TRON_TOKEN_ADDRESS, VAULT = env.TRON_VAULT_ADDRESS, GATEWAY = env.TRON_GATEWAY_ADDRESS;
const hex32 = (b) => "0x" + Buffer.from(b).toString("hex");
const freshSwapId = () => hex32(crypto.getRandomValues(new Uint8Array(32)));
const norm = (h) => (h.startsWith("0x") ? h : "0x" + h);

async function sponsorEnergy() {
  const r = await muun.trx.getAccountResources(env.ENERGY_SPONSOR_ADDRESS);
  return (r.EnergyLimit ?? 0) - (r.EnergyUsed ?? 0);
}
async function usdtBalance(who) {
  const c = deployer.contract(tokenAbi, TOKEN);
  return Number((await c.balanceOf(who).call()).toString());
}

/** Sends a contract call and returns a normalised measurement record. */
async function measure(t, contractAddr, abi, method, args, label, feeLimit = 150e6) {
  const c = t.contract(abi, contractAddr);
  const submittedAt = Date.now();
  const txid = await c[method](...args).send({ feeLimit, shouldPollResponse: false });
  const info = await waitForReceipt(t, txid);
  const r = info.receipt ?? {};
  const block = await t.trx.getBlock(info.blockNumber).catch(() => null);
  const blockTs = block?.block_header?.raw_data?.timestamp ?? info.blockTimeStamp;
  if (r.result && r.result !== "SUCCESS") {
    throw new Error(`${label} failed: ${r.result} ${info.resMessage ? Buffer.from(info.resMessage, "hex").toString() : ""}`);
  }
  return {
    label, txid,
    blockNumber: info.blockNumber,
    energyTotal: r.energy_usage_total ?? 0,
    energyFromCallerStake: r.energy_usage ?? 0,
    energyPaidByOrigin: r.origin_energy_usage ?? 0,
    energyBurnedTrx: trx(r.energy_fee ?? 0),
    // net_usage is populated only when free/staked Bandwidth covered the tx; when the
    // account has none left it burns TRX instead and only net_fee appears. Report the
    // byte count either way, at the documented 1,000 sun/byte.
    bandwidthUsed: r.net_usage ?? 0,
    bandwidthBurnedTrx: trx(r.net_fee ?? 0),
    bandwidthBytes: (r.net_usage ?? 0) || Math.round((r.net_fee ?? 0) / 1000),
    bandwidthWasFree: (r.net_usage ?? 0) > 0,
    totalFeeTrx: trx(info.fee ?? 0),
    submittedAt: new Date(submittedAt).toISOString(),
    approximateSecondsToInclusion: blockTs ? Math.round((blockTs - submittedAt) / 100) / 10 : null,
  };
}

/** lock -> sign -> claim, returning the two measurements. */
async function runSwap({ name, claimantKey, claimantAddr, recipient, viaGateway }) {
  const swapId = freshSwapId();
  const expiry = Math.floor(Date.now() / 1000) + TTL;

  const lock = await measure(muun, VAULT, vaultAbi, "lock",
    [swapId, claimantAddr, AMOUNT, expiry], `${name}:lock`);

  const vaultRead = muun.contract(vaultAbi, VAULT);
  const digest = norm((await vaultRead.claimDigest(swapId, AMOUNT, recipient, expiry).call()).toString());
  const signature = await sign({ hash: digest, privateKey: norm(claimantKey), to: "hex" });

  const recipientBefore = await usdtBalance(recipient);
  const sponsorBefore = await sponsorEnergy();

  const claim = viaGateway
    ? await measure(relay, GATEWAY, gatewayAbi, "claim", [swapId, AMOUNT, recipient, expiry, signature], `${name}:gateway.claim`)
    : await measure(muun, VAULT, vaultAbi, "claimBySig", [swapId, AMOUNT, recipient, expiry, signature], `${name}:claimBySig`);

  const recipientAfter = await usdtBalance(recipient);
  const sponsorAfter = await sponsorEnergy();
  const stillReserved = await vaultRead.isReservation(swapId, claimantAddr, AMOUNT, expiry).call();

  return {
    name, swapId, expiry, claimant: claimantAddr, recipient,
    recipientColdBefore: recipientBefore === 0,
    delivered: recipientAfter - recipientBefore,
    reservationCleared: stillReserved === false,
    sponsorEnergyBefore: sponsorBefore,
    sponsorEnergyAfter: sponsorAfter,
    lock, claim,
  };
}

// ---------------------------------------------------------------- liquidity
const vaultBal = await usdtBalance(VAULT);
if (vaultBal < AMOUNT * 4) {
  const tokenOwner = deployer.contract(tokenAbi, TOKEN);
  await waitForReceipt(deployer, await tokenOwner.mint(1_000_000e6).send({ feeLimit: 100e6, shouldPollResponse: false }));
  await waitForReceipt(deployer, await tokenOwner.transfer(VAULT, 1_000_000e6).send({ feeLimit: 100e6, shouldPollResponse: false }));
  console.log(`seeded vault with 1,000,000 mock USDT`);
}
console.log(`vault liquidity: ${(await usdtBalance(VAULT) / 1e6).toLocaleString()} USDT`);

const baselineReserved = Number((await muun.contract(vaultAbi, VAULT).reserved().call()).toString());

// ---------------------------------------------------------------- happy path
// Two runs into the SAME recipient: the first initialises its balance slot, the
// second reuses it. The delta is TRON's equivalent of the Glamsterdam state-growth
// charge isolated in the Ethereum report.
const happyRecipient = freshAddress().addr;
const happyClaimant = freshAddress();
console.log("\nhappy path, cold recipient...");
const happyCold = await runSwap({
  name: "happy-cold",
  claimantKey: happyClaimant.pk,
  claimantAddr: happyClaimant.addr,
  recipient: happyRecipient,
  viaGateway: false,
});
console.log(`  lock ${happyCold.lock.energyTotal} energy | claimBySig ${happyCold.claim.energyTotal} energy`);

console.log("happy path, warm recipient...");
const happyWarm = await runSwap({
  name: "happy-warm",
  claimantKey: happyClaimant.pk,
  claimantAddr: happyClaimant.addr,
  recipient: happyRecipient,
  viaGateway: false,
});
console.log(`  lock ${happyWarm.lock.energyTotal} energy | claimBySig ${happyWarm.claim.energyTotal} energy`);

// ---------------------------------------------------------------- recovery
console.log("\nrecovery path via SponsoredClaimGateway, broadcast by a zero-TRX account...");

// Preflight the sponsor. A wasted broadcast costs the claimant their whole daily
// Bandwidth quota, so recovery tooling must never fire blind at a drained sponsor.
const needed = Math.round(happyCold.claim.energyTotal * 1.15);
for (let waited = 0; ; waited += 60) {
  const available = await sponsorEnergy();
  if (available >= needed) {
    console.log(`  sponsor preflight: ${available.toLocaleString()} Energy available, need ~${needed.toLocaleString()}`);
    break;
  }
  if (waited === 0) {
    console.log(`  sponsor has ${available.toLocaleString()} Energy, need ~${needed.toLocaleString()}; waiting for regeneration`);
  } else if (waited % 600 === 0) {
    console.log(`  ...${available.toLocaleString()}/${needed.toLocaleString()} after ${waited / 60} min`);
  }
  await new Promise((r) => setTimeout(r, 60_000));
}

const { pk: relayPk, addr: relayAddr } = await freshZeroTrxRelay();
const relay = client(env, relayPk);
const recoveryRecipient = freshAddress().addr;
const recoveryClaimant = freshAddress();
const relayBefore = await freshBalance(relay, relayAddr);
const relayRes = await relay.trx.getAccountResources(relayAddr);
const recovery = await runSwap({
  name: "recovery",
  claimantKey: recoveryClaimant.pk,
  claimantAddr: recoveryClaimant.addr,
  recipient: recoveryRecipient,
  viaGateway: true,
});
const relayAfter = await freshBalance(relay, relayAddr);
const claimantBalance = await freshBalance(relay, recoveryClaimant.addr);
console.log(`  lock ${recovery.lock.energyTotal} energy | gateway.claim ${recovery.claim.energyTotal} energy`);

// ---------------------------------------------------------------- assertions
const finalReserved = Number((await muun.contract(vaultAbi, VAULT).reserved().call()).toString());
const checks = [
  ["happy cold delivered exactly the amount", happyCold.delivered === AMOUNT],
  ["happy warm delivered exactly the amount", happyWarm.delivered === AMOUNT],
  ["recovery delivered exactly the amount", recovery.delivered === AMOUNT],
  ["happy recipient slot was cold then warm", happyCold.recipientColdBefore && !happyWarm.recipientColdBefore],
  ["recovery recipient slot was cold", recovery.recipientColdBefore],
  ["all three reservations cleared", happyCold.reservationCleared && happyWarm.reservationCleared && recovery.reservationCleared],
  ["reserved() returned to baseline", finalReserved === baselineReserved],
  ["relay held 0 TRX before the recovery", relayBefore === 0],
  ["relay held 0 TRX after the recovery", relayAfter === 0],
  ["relay burned no TRX for the recovery", recovery.claim.totalFeeTrx === 0],
  ["recovery Energy was paid by the gateway's origin", recovery.claim.energyPaidByOrigin === recovery.claim.energyTotal],
  ["recovery caller contributed no Energy", recovery.claim.energyFromCallerStake === 0],
  ["sponsor Energy was debited", recovery.sponsorEnergyAfter < recovery.sponsorEnergyBefore],
  ["claimant P never needed a balance", claimantBalance === 0],
  ["happy path Energy was NOT sponsored", happyWarm.claim.energyPaidByOrigin === 0],
];
console.log();
for (const [what, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${what}`);
const failures = checks.filter(([, ok]) => !ok);

// ------------------------------------------------------- real-USDT cross-check
// The vault is measured against a replica of TetherToken's transfer path. Simulate
// a transfer on the REAL Nile USDT (same TetherToken implementation as mainnet) to
// confirm the replica reproduces the cold/warm Energy structure.
async function simulateRealUsdt(to) {
  const holder = "TKGRE6oiU3rEzasue4MsB6sCXXSTx9BAe3";
  const evm = (b) => "0x" + deployer.address.toHex(b).slice(2);
  const parameter = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [evm(to), 1_000_000n]).slice(2);
  const r = await fetch(`${env.TRON_FULL_HOST}/wallet/triggerconstantcontract`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(env.TRONGRID_API_KEY ? { "TRON-PRO-API-KEY": env.TRONGRID_API_KEY } : {}) },
    body: JSON.stringify({
      owner_address: holder, contract_address: env.USDT_ADDRESS, visible: true,
      function_selector: "transfer(address,uint256)", parameter,
    }),
  });
  return (await r.json()).energy_used ?? null;
}
const realUsdt = {
  contract: env.USDT_ADDRESS,
  coldRecipientEnergy: await simulateRealUsdt(freshAddress().addr),
  warmRecipientEnergy: await simulateRealUsdt("TKGRE6oiU3rEzasue4MsB6sCXXSTx9BAe3"),
};
console.log(`\nreal Nile USDT simulated transfer: ${realUsdt.coldRecipientEnergy} energy cold / ${realUsdt.warmRecipientEnergy} warm`);

// ---------------------------------------------------------------- report json
const out = {
  network: env.TRON_NETWORK ?? "nile",
  runDate: new Date().toISOString(),
  amountUsdt: AMOUNT / 1e6,
  contracts: { token: TOKEN, vault: VAULT, gateway: GATEWAY },
  accounts: {
    muunRelayer: env.MUUN_ADDRESS,
    energySponsor: env.ENERGY_SPONSOR_ADDRESS,
    zeroTrxRelay: relayAddr,
    happyClaimant: happyClaimant.addr,
    recoveryClaimant: recoveryClaimant.addr,
  },
  relayBandwidthBefore: (relayRes.freeNetLimit ?? 0) - (relayRes.freeNetUsed ?? 0),
  relayTrxBefore: trx(relayBefore),
  relayTrxAfter: trx(relayAfter),
  happyCold, happyWarm, recovery, realUsdt,
  checks: Object.fromEntries(checks),
};
await mkdir(resolve("reports"), { recursive: true });
await writeFile(resolve("reports", "tron-poc.json"), JSON.stringify(out, null, 2) + "\n");
console.log(`\nwrote reports/tron-poc.json`);
if (failures.length) {
  console.error(`\n${failures.length} assertion(s) failed`);
  process.exitCode = 1;
}
