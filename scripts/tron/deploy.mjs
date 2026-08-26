// Deploys the TRON PoC contracts. Idempotent: anything already recorded in
// .env.nile is skipped.
import { readFileSync } from "node:fs";
import { loadEnv, client, trx, waitForReceipt, saveEnv, freshBalance } from "./lib/env.mjs";

const env = loadEnv();
const art = (dir, name) =>
  JSON.parse(readFileSync(new URL(`../../tron/out/${dir}/${name}.json`, import.meta.url), "utf8"));

const deployer = client(env, env.DEPLOYER_PRIVATE_KEY);
const sponsor = client(env, env.ENERGY_SPONSOR_PRIVATE_KEY);

async function deploy(t, key, dir, name, opts, params = []) {
  if (env[key]) {
    console.log(`${name.padEnd(22)} already at ${env[key]}`);
    return env[key];
  }
  const a = art(dir, name);
  const c = await t.contract().new({
    abi: a.abi,
    bytecode: a.bytecode.object.replace(/^0x/, ""),
    feeLimit: 400 * 1e6,
    callValue: 0,
    parameters: params,
    ...opts,
  });
  const addr = t.address.fromHex(c.address);
  saveEnv(key, addr);
  env[key] = addr;
  console.log(`${name.padEnd(22)} -> ${addr}  percent=${opts.userFeePercentage}`);
  return addr;
}

// 1-2. Token and vault: ordinary contracts, caller pays Energy (percent=100).
const token = await deploy(deployer, "TRON_TOKEN_ADDRESS", "MockTetherUSDT.sol", "MockTetherUSDT",
  { userFeePercentage: 100, originEnergyLimit: 1e7 });
const vault = await deploy(deployer, "TRON_VAULT_ADDRESS", "MuunUSDTVault.sol", "MuunUSDTVault",
  { userFeePercentage: 100, originEnergyLimit: 1e7 }, [token, env.MUUN_ADDRESS]);

// 3. Gateway. Its origin must be the sponsor, but a deploy is paid by the caller,
//    and the caller spends STAKED Energy before burning TRX. Deploying straight
//    from the sponsor would therefore consume the very Energy pool the gateway
//    exists to spend - and at ~78 Energy/min of regeneration that is a ~12h stall.
//    So: delegate the stake away, deploy (forcing a TRX burn), delegate it back.
if (!env.TRON_GATEWAY_ADDRESS) {
  const acct = await sponsor.trx.getAccount(env.ENERGY_SPONSOR_ADDRESS);
  const frozenTotal = (acct.frozenV2 ?? []).find((f) => f.type === "ENERGY")?.amount ?? 0;
  // Stake backing Energy already consumed this window cannot be delegated away,
  // so subtract it (plus a margin) or the actuator rejects the delegation.
  const r0 = await sponsor.trx.getAccountResources(env.ENERGY_SPONSOR_ADDRESS);
  const perTrx = (r0.TotalEnergyLimit ?? 1) / (r0.TotalEnergyWeight ?? 1);
  const lockedByUse = Math.ceil(((r0.EnergyUsed ?? 0) / perTrx)) * 1e6;
  const frozen = frozenTotal - lockedByUse - 5e6;
  console.log(`\nparking ${trx(frozen)} of ${trx(frozenTotal)} TRX sponsor stake on DEPLOYER for the deploy...`);

  const del = await sponsor.transactionBuilder.delegateResource(
    frozen, env.DEPLOYER_ADDRESS, "ENERGY", env.ENERGY_SPONSOR_ADDRESS, false);
  const dr = await sponsor.trx.sendRawTransaction(await sponsor.trx.sign(del));
  if (dr.code) throw new Error(Buffer.from(dr.message, "hex").toString());
  await waitForReceipt(sponsor, dr.txid);

  const res = await sponsor.trx.getAccountResources(env.ENERGY_SPONSOR_ADDRESS);
  console.log(`sponsor Energy now ${((res.EnergyLimit ?? 0) - (res.EnergyUsed ?? 0)).toLocaleString()} (expected ~0)`);

  await deploy(sponsor, "TRON_GATEWAY_ADDRESS", "SponsoredClaimGateway.sol", "SponsoredClaimGateway",
    { userFeePercentage: 0, originEnergyLimit: 1e7 }, [vault]);

  console.log("returning stake to sponsor...");
  const und = await sponsor.transactionBuilder.undelegateResource(
    frozen, env.DEPLOYER_ADDRESS, "ENERGY", env.ENERGY_SPONSOR_ADDRESS);
  const ur = await sponsor.trx.sendRawTransaction(await sponsor.trx.sign(und));
  if (ur.code) throw new Error(Buffer.from(ur.message, "hex").toString());
  await waitForReceipt(sponsor, ur.txid);
}

const res = await sponsor.trx.getAccountResources(env.ENERGY_SPONSOR_ADDRESS);
console.log(`\nsponsor Energy: ${((res.EnergyLimit ?? 0) - (res.EnergyUsed ?? 0)).toLocaleString()} available / ${(res.EnergyLimit ?? 0).toLocaleString()} per day`);
for (const r of ["DEPLOYER", "ENERGY_SPONSOR", "MUUN"]) {
  console.log(`${r.padEnd(15)} ${trx(await freshBalance(deployer, env[`${r}_ADDRESS`])).toFixed(2)} TRX`);
}
