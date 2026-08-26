// Test C in isolation: a freshly activated account holding zero TRX, with its full
// 600 free bandwidth quota, calls the sponsored gateway. Waits for the sponsor's
// Energy to regenerate to a safe margin first - a wasted attempt would consume the
// caller's entire daily bandwidth quota.
import { readFileSync } from "node:fs";
import { loadEnv, client, trx, waitForReceipt } from "./lib/env.mjs";

const env = loadEnv();
const abi = JSON.parse(
  readFileSync(new URL("../../tron/out/Probe.sol/ProbeOuter.json", import.meta.url), "utf8")
).abi;
const relay = client(env, env.RELAY2_PRIVATE_KEY);
const NEED = 6200; // measured intercept ~5,734 for run(0), plus margin

for (;;) {
  const r = await relay.trx.getAccountResources(env.ENERGY_SPONSOR_ADDRESS);
  const e = (r.EnergyLimit ?? 0) - (r.EnergyUsed ?? 0);
  console.log(`${new Date().toISOString()} sponsor Energy ${e}/${NEED}`);
  if (e >= NEED) break;
  await new Promise((x) => setTimeout(x, 60_000));
}

const rres = await relay.trx.getAccountResources(env.RELAY2_ADDRESS);
const balBefore = await relay.trx.getBalance(env.RELAY2_ADDRESS);
console.log(`relay ${env.RELAY2_ADDRESS}: ${trx(balBefore)} TRX, ` +
            `${(rres.freeNetLimit ?? 0) - (rres.freeNetUsed ?? 0)} free bandwidth`);

const c = relay.contract(abi, env.PROBEOUTER_ADDRESS);
const txid = await c.run(0).send({ feeLimit: 100e6, shouldPollResponse: false });
const info = await waitForReceipt(relay, txid);
const rc = info.receipt ?? {};
const balAfter = await relay.trx.getBalance(env.RELAY2_ADDRESS);

console.log(JSON.stringify({
  txid,
  result: rc.result,
  energy_usage_total: rc.energy_usage_total ?? 0,
  caller_staked_energy: rc.energy_usage ?? 0,
  caller_burned_TRX: trx(rc.energy_fee ?? 0),
  origin_paid_energy: rc.origin_energy_usage ?? 0,
  net_fee_TRX: trx(info.fee ?? 0),
  relay_TRX_before: trx(balBefore),
  relay_TRX_after: trx(balAfter),
}, null, 2));

console.log(rc.result === "SUCCESS" && trx(balAfter) === 0 && trx(balBefore) === 0
  ? "\nTEST C PASSED: zero-TRX account executed a sponsored nested call, 0 TRX before and after."
  : `\nTEST C DID NOT PASS: ${rc.result} ${info.resMessage ? Buffer.from(info.resMessage, "hex").toString() : ""}`);
