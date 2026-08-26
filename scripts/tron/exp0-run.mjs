// Experiment 0: does the ENTRY contract's consume_user_resource_percent govern
// Energy consumed in a NESTED call, or does each frame use its own contract's
// setting? The whole sponsored-gateway design depends on the former.
import { readFileSync } from "node:fs";
import { loadEnv, client, trx, waitForReceipt } from "./lib/env.mjs";

const env = loadEnv();
const abi = (n) =>
  JSON.parse(readFileSync(new URL(`../../tron/out/Probe.sol/${n}.json`, import.meta.url), "utf8")).abi;

const muun = client(env, env.MUUN_PRIVATE_KEY);
const relay = client(env, env.ZERO_TRX_RELAY_PRIVATE_KEY);
const N = Number(process.argv[2] ?? 100);

// Confirm the deployed settings are what we think they are.
for (const [name, addr] of [["ProbeInner", env.PROBEINNER_ADDRESS], ["ProbeOuter", env.PROBEOUTER_ADDRESS]]) {
  const r = await fetch(`${env.TRON_FULL_HOST}/wallet/getcontract`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ value: addr, visible: true }),
  });
  const c = await r.json();
  console.log(`${name.padEnd(10)} ${addr}  percent=${c.consume_user_resource_percent ?? 0}  origin=${c.origin_address}`);
}

// Preflight. Test C previously failed with OUT_OF_ENERGY not because of attribution
// but because Test B had drained the sponsor - the exhaustion mode the spec warns
// recovery tooling to check for. Make that explicit rather than misreading it.
const sres = await muun.trx.getAccountResources(env.ENERGY_SPONSOR_ADDRESS);
const sponsorEnergy = (sres.EnergyLimit ?? 0) - (sres.EnergyUsed ?? 0);
console.log(`sponsor Energy available: ${sponsorEnergy.toLocaleString()} (N=${N})\n`);


async function call(t, who, contractAddr, abiName, method, args, feeLimit = 100e6) {
  const c = t.contract(abi(abiName), contractAddr);
  let txid, err = null;
  try {
    txid = await c[method](...args).send({ feeLimit, shouldPollResponse: false });
  } catch (e) {
    return { who, error: String(e.message ?? e) };
  }
  const info = await waitForReceipt(t, txid);
  const r = info.receipt ?? {};
  return {
    who,
    txid,
    result: r.result ?? "(no vm result)",
    total: r.energy_usage_total ?? 0,
    callerStaked: r.energy_usage ?? 0,
    callerBurnedTRX: trx(r.energy_fee ?? 0),
    originPaid: r.origin_energy_usage ?? 0,
    resMessage: info.resMessage ? Buffer.from(info.resMessage, "hex").toString() : "",
  };
}

console.log(`--- Control A: MUUN -> ProbeInner.burn(${N}) directly (percent=100, caller pays) ---`);
const a = await call(muun, "MUUN", env.PROBEINNER_ADDRESS, "ProbeInner", "burn", [N]);
console.log(a, "\n");

console.log(`--- Test B: MUUN -> ProbeOuter.run(${N}) (entry percent=0; inner percent=100) ---`);
const b = await call(muun, "MUUN", env.PROBEOUTER_ADDRESS, "ProbeOuter", "run", [N]);
console.log(b, "\n");

console.log(`--- Test C: ZERO-TRX relay -> ProbeOuter.run(${N}) ---`);
const balBefore = await relay.trx.getBalance(env.ZERO_TRX_RELAY_ADDRESS);
const c = await call(relay, "ZERO_TRX_RELAY", env.PROBEOUTER_ADDRESS, "ProbeOuter", "run", [N]);
console.log(c);
console.log(`relay TRX before=${trx(balBefore)}\n`);

console.log("=== VERDICT ===");
const after = await muun.trx.getAccountResources(env.ENERGY_SPONSOR_ADDRESS);
const left = (after.EnergyLimit ?? 0) - (after.EnergyUsed ?? 0);

if (b.originPaid >= b.total && b.total > 0 && b.callerBurnedTRX === 0) {
  console.log(`ATTRIBUTION: transaction-level, against the ENTRY contract.`);
  console.log(`  ProbeInner alone (percent=100, origin MUUN) cost ${a.total} Energy, billed to the caller (${a.callerBurnedTRX} TRX burned).`);
  console.log(`  The same work via ProbeOuter (percent=0, origin ENERGY_SPONSOR) cost ${b.total} Energy,`);
  console.log(`  of which the entry contract's origin paid ${b.originPaid} and the caller paid ${b.callerBurnedTRX} TRX.`);
  console.log(`  => the entry contract's setting governs Energy in nested frames, including a`);
  console.log(`     percent=100 callee owned by a different account.\n`);
} else {
  console.log(`ATTRIBUTION: NOT transaction-level. origin paid ${b.originPaid} of ${b.total}. Design does not hold.\n`);
}

if (c.result === "SUCCESS" && c.callerStaked === 0 && c.callerBurnedTRX === 0) {
  console.log(`ZERO-TRX CALLER: succeeded. Held ${trx(balBefore)} TRX before and ${trx(await relay.trx.getBalance(env.ZERO_TRX_RELAY_ADDRESS))} after.`);
  console.log(`  => an activated account with no TRX executed a sponsored nested call for free.`);
  console.log(`\nDESIGN HOLDS.`);
} else if (String(c.resMessage).includes("Not enough energy") && sponsorEnergy < b.total) {
  console.log(`ZERO-TRX CALLER: OUT_OF_ENERGY, but from SPONSOR EXHAUSTION, not attribution.`);
  console.log(`  Sponsor had ${sponsorEnergy.toLocaleString()} Energy for a call needing ~${b.total}. Retry with more stake.`);
} else {
  console.log(`ZERO-TRX CALLER: ${c.result} ${c.resMessage}`);
}
console.log(`sponsor Energy remaining: ${left.toLocaleString()}`);
