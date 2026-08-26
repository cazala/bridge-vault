// Redeploys both probes and stakes the sponsor's remaining TRX for Energy.
import { readFileSync } from "node:fs";
import { loadEnv, client, trx, waitForReceipt, saveEnv, stableBalance } from "./lib/env.mjs";

const env = loadEnv();
const artifact = (n) =>
  JSON.parse(readFileSync(new URL(`../../tron/out/Probe.sol/${n}.json`, import.meta.url), "utf8"));

const sponsor = client(env, env.ENERGY_SPONSOR_PRIVATE_KEY);
const muun = client(env, env.MUUN_PRIVATE_KEY);

async function deploy(t, name, opts, params = []) {
  const a = artifact(name);
  const c = await t.contract().new({
    abi: a.abi,
    bytecode: a.bytecode.object.replace(/^0x/, ""),
    feeLimit: 100 * 1e6,
    callValue: 0,
    parameters: params,
    ...opts,
  });
  const addr = t.address.fromHex(c.address);
  saveEnv(`${name.toUpperCase()}_ADDRESS`, addr);
  console.log(`${name.padEnd(10)} -> ${addr}  userFeePercentage=${opts.userFeePercentage}`);
  return addr;
}

// ProbeInner: origin MUUN, caller pays 100%.
const inner = await deploy(muun, "ProbeInner", { userFeePercentage: 100, originEnergyLimit: 1e7 });
// ProbeOuter: origin ENERGY_SPONSOR, deployer pays 100%.
await deploy(sponsor, "ProbeOuter", { userFeePercentage: 0, originEnergyLimit: 1e7 }, [inner]);

// Stake whatever is left, keeping a small liquid reserve for bandwidth.
const bal = await stableBalance(sponsor, env.ENERGY_SPONSOR_ADDRESS);
const stake = Math.floor(trx(bal)) - 15;
if (stake > 0) {
  const tx = await sponsor.transactionBuilder.freezeBalanceV2(stake * 1e6, "ENERGY", env.ENERGY_SPONSOR_ADDRESS);
  const r = await sponsor.trx.sendRawTransaction(await sponsor.trx.sign(tx));
  if (r.code) throw new Error(Buffer.from(r.message, "hex").toString());
  await waitForReceipt(sponsor, r.txid ?? r.transaction?.txID);
}
const res = await sponsor.trx.getAccountResources(env.ENERGY_SPONSOR_ADDRESS);
console.log(`sponsor: staked ${stake} more TRX -> ${((res.EnergyLimit ?? 0) - (res.EnergyUsed ?? 0)).toLocaleString()} Energy available`);
