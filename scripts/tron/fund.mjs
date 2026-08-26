// Distributes TRX from the faucet-funded DEPLOYER to the other PoC roles.
import { loadEnv, client, trx, waitForReceipt } from "./lib/env.mjs";

const env = loadEnv();
const t = client(env, env.DEPLOYER_PRIVATE_KEY);

// Sized for: gateway deploy + Energy stake (sponsor), lock + happy claims (muun).
const PLAN = [
  ["ENERGY_SPONSOR", 450],
  ["MUUN", 150],
];

const before = await t.trx.getBalance(env.DEPLOYER_ADDRESS);
console.log(`DEPLOYER before: ${trx(before).toFixed(6)} TRX\n`);

for (const [role, amount] of PLAN) {
  const to = env[`${role}_ADDRESS`];
  const bal = await t.trx.getBalance(to);
  if (bal > 0) {
    console.log(`${role} already holds ${trx(bal).toFixed(6)} TRX, skipping`);
    continue;
  }
  const txid = await t.trx.sendTransaction(to, amount * 1e6).then((r) => r.txid ?? r.transaction?.txID);
  const info = await waitForReceipt(t, txid);
  const fee = trx(info.fee ?? 0);
  console.log(`${role.padEnd(15)} +${amount} TRX  tx ${txid}  fee ${fee} TRX (activation + bandwidth)`);
}

const after = await t.trx.getBalance(env.DEPLOYER_ADDRESS);
console.log(`\nDEPLOYER after:  ${trx(after).toFixed(6)} TRX  (spent ${trx(before - after).toFixed(6)})`);
for (const role of ["ENERGY_SPONSOR", "MUUN"]) {
  console.log(`${role.padEnd(15)} ${trx(await t.trx.getBalance(env[`${role}_ADDRESS`])).toFixed(6)} TRX`);
}
