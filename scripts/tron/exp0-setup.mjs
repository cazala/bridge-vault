// Experiment 0 setup: stake Energy on the sponsor, deploy the two probes with
// DIFFERENT origin accounts and opposite sponsorship settings, activate a
// zero-TRX caller. Idempotent: re-running skips work already done.
import { readFileSync } from "node:fs";
import { loadEnv, client, trx, waitForReceipt, saveEnv } from "./lib/env.mjs";

const env = loadEnv();
const artifact = (n) =>
  JSON.parse(readFileSync(new URL(`../../tron/out/Probe.sol/${n}.json`, import.meta.url), "utf8"));

const sponsor = client(env, env.ENERGY_SPONSOR_PRIVATE_KEY);
const muun = client(env, env.MUUN_PRIVATE_KEY);
const deployer = client(env, env.DEPLOYER_PRIVATE_KEY);

const STAKE_TRX = 300;

// 1. Stake for Energy on the sponsor. The sponsor is the origin of ProbeOuter,
//    and the origin's *staked* Energy is what pays the developer's share.
const res = await sponsor.trx.getAccountResources(env.ENERGY_SPONSOR_ADDRESS);
const available = (res.EnergyLimit ?? 0) - (res.EnergyUsed ?? 0);
if (available < 100_000) {
  const tx = await sponsor.transactionBuilder.freezeBalanceV2(
    STAKE_TRX * 1e6, "ENERGY", env.ENERGY_SPONSOR_ADDRESS
  );
  const signed = await sponsor.trx.sign(tx);
  const r = await sponsor.trx.sendRawTransaction(signed);
  await waitForReceipt(sponsor, r.txid ?? r.transaction?.txID);
  const after = await sponsor.trx.getAccountResources(env.ENERGY_SPONSOR_ADDRESS);
  const got = (after.EnergyLimit ?? 0) - (after.EnergyUsed ?? 0);
  console.log(`staked ${STAKE_TRX} TRX -> ${got.toLocaleString()} Energy (${(got / STAKE_TRX).toFixed(1)} Energy/TRX)`);
} else {
  console.log(`sponsor already has ${available.toLocaleString()} Energy`);
}

// 2. ProbeInner, origin = MUUN, caller pays 100%.
async function deploy(t, name, opts, params = []) {
  const key = `${name.toUpperCase()}_ADDRESS`;
  if (env[key]) return console.log(`${name} already at ${env[key]}`), env[key];
  const a = artifact(name);
  const c = await t.contract().new({
    abi: a.abi,
    bytecode: a.bytecode.object.replace(/^0x/, ""),
    feeLimit: 300 * 1e6,
    callValue: 0,
    parameters: params,
    ...opts,
  });
  const addr = t.address.fromHex(c.address);
  saveEnv(key, addr);
  env[key] = addr;
  console.log(`${name.padEnd(10)} deployed at ${addr}  (userFeePercentage=${opts.userFeePercentage})`);
  return addr;
}

const innerAddr = await deploy(muun, "ProbeInner", { userFeePercentage: 100, originEnergyLimit: 1e7 });
await deploy(sponsor, "ProbeOuter", { userFeePercentage: 0, originEnergyLimit: 1e7 }, [innerAddr]);

// 3. Activate the zero-TRX caller WITHOUT giving it a balance. createAccount
//    costs the funder 1 TRX and leaves the new account holding exactly nothing.
const relay = env.ZERO_TRX_RELAY_ADDRESS;
if ((await deployer.trx.getBalance(relay)) === 0) {
  const acct = await deployer.trx.getAccount(relay).catch(() => ({}));
  if (!acct || !acct.address) {
    const tx = await deployer.transactionBuilder.createAccount(relay, env.DEPLOYER_ADDRESS);
    const signed = await deployer.trx.sign(tx);
    const r = await deployer.trx.sendRawTransaction(signed);
    await waitForReceipt(deployer, r.txid ?? r.transaction?.txID);
    console.log(`activated ${relay} with 0 TRX balance`);
  } else {
    console.log(`${relay} already activated, balance 0 TRX`);
  }
}

const rres = await deployer.trx.getAccountResources(relay);
console.log(`relay: ${trx(await deployer.trx.getBalance(relay)).toFixed(6)} TRX, ` +
            `${(rres.freeNetLimit ?? 0) - (rres.freeNetUsed ?? 0)} free bandwidth, ` +
            `${(rres.EnergyLimit ?? 0) - (rres.EnergyUsed ?? 0)} energy`);
