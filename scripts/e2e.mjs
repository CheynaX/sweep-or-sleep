// Full-round devnet E2E: create -> delegate (ER) -> start + VRF request
// -> join/flip/bots -> VRF callback locked -> settle -> commit +
// undelegate -> finalize leaderboard. Prints every signature and
// writes proof.json. This is the gate test for both MagicBlock
// integrations; a green run is the evidence quoted in the README.
// HARD GATE: if the VRF callback never locks the shock (round + grace
// period), this script exits 1. A round without a VRF shock is not
// proof of the VRF integration and must never report green.
//
// Usage: WALLET_PATH=path/to/devnet-wallet.json node scripts/e2e.mjs
// IDL is loaded locally (target/idl/sweep_or_sleep.json from
// `anchor build`, falling back to the committed app/idl.json) — never
// fetched from chain. Each CI deploy generates a fresh program ID, so
// the IDL's baked-in address goes stale and Anchor throws
// DeclaredProgramIdMismatch (4100); the address is therefore always
// overridden with the active program ID (env PROGRAM_ID, else
// app/config.js programId).

import * as anchor from "@coral-xyz/anchor";
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const BASE_RPC = process.env.BASE_RPC || "https://api.devnet.solana.com";
const ER_RPC = process.env.ER_RPC || "https://devnet-as.magicblock.app";
const VALIDATOR = new anchor.web3.PublicKey("MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57");
const PRICE_FEED = new anchor.web3.PublicKey("ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu");
const VRF_QUEUE = new anchor.web3.PublicKey("5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc");
const DELEGATION_PROGRAM = "DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh";
const CYCLE = 100;
// Extra seconds after end_ts to wait for a slow VRF callback before
// settling. Settle stays valid with a fresh feed; only a stale feed
// past end+30 voids, and the feed updates sub-second in the ER.
const VRF_GRACE_SECS = Number(process.env.VRF_GRACE_SECS || 180);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const proof = { steps: {} };
function record(name, sig, cluster) {
  proof.steps[name] = { sig, cluster };
  console.log(`${name}: ${sig} (${cluster})`);
}

const walletPath = process.env.WALLET_PATH;
if (!walletPath || !existsSync(walletPath)) {
  console.error("Set WALLET_PATH to a funded devnet keypair JSON.");
  process.exit(1);
}
const payer = anchor.web3.Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(readFileSync(walletPath, "utf8")))
);
const idlPath = existsSync("target/idl/sweep_or_sleep.json")
  ? "target/idl/sweep_or_sleep.json"
  : existsSync("app/idl.json")
    ? "app/idl.json"
    : null;
if (!idlPath) {
  console.error(
    "No local IDL found (target/idl/sweep_or_sleep.json or app/idl.json). " +
    "Run `anchor build` first; the IDL is never fetched from chain."
  );
  process.exit(1);
}
const idl = JSON.parse(readFileSync(idlPath, "utf8"));
// Active program ID wins over the IDL's baked-in address: CI deploys a
// fresh program keypair per run, so idl.address is routinely stale.
let activeProgramId = process.env.PROGRAM_ID || null;
if (!activeProgramId && existsSync("app/config.js")) {
  const m = readFileSync("app/config.js", "utf8").match(
    /programId:\s*"([1-9A-HJ-NP-Za-km-z]{32,44})"/
  );
  if (m) activeProgramId = m[1];
}
if (activeProgramId && activeProgramId !== idl.address) {
  console.log(
    `IDL ${idlPath} address ${idl.address} overridden with active program ${activeProgramId}`
  );
  idl.address = activeProgramId;
}
const programId = new anchor.web3.PublicKey(idl.address);
proof.programId = programId.toBase58();
proof.payer = payer.publicKey.toBase58();

function programFor(rpc) {
  const connection = new anchor.web3.Connection(rpc, "confirmed");
  const provider = new anchor.AnchorProvider(
    connection,
    new anchor.Wallet(payer),
    { commitment: "confirmed" }
  );
  return { connection, program: new anchor.Program(idl, provider) };
}
const base = programFor(BASE_RPC);
const er = programFor(ER_RPC);

const [arena] = anchor.web3.PublicKey.findProgramAddressSync(
  [Buffer.from("arena")], programId
);
const [leaderboard] = anchor.web3.PublicKey.findProgramAddressSync(
  [Buffer.from("leaderboard"), Buffer.from([1, 0, 0, 0])], programId
);
function roundPda(id) {
  const le = Buffer.alloc(8);
  le.writeBigUInt64LE(BigInt(id));
  return anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("round"), le], programId
  )[0];
}

// Arena (idempotent).
if (!(await base.connection.getAccountInfo(arena))) {
  const sig = await base.program.methods
    .initializeArena()
    .accountsPartial({ authority: payer.publicKey, arena })
    .rpc();
  record("initializeArena", sig, "devnet");
} else {
  console.log("arena exists");
}

// Pick a bucket with enough runway; otherwise wait for the next one.
let roundId = Math.floor(Date.now() / 1000 / CYCLE);
const secsIntoBucket = Math.floor(Date.now() / 1000) % CYCLE;
if (secsIntoBucket > 70) {
  const wait = (CYCLE - secsIntoBucket + 2) * 1000;
  console.log(`waiting ${wait / 1000}s for next bucket`);
  await sleep(wait);
  roundId = Math.floor(Date.now() / 1000 / CYCLE);
}
const round = roundPda(roundId);
proof.roundId = roundId;
proof.roundPda = round.toBase58();
console.log(`round ${roundId} pda ${round.toBase58()}`);

const existing = await base.connection.getAccountInfo(round);
if (!existing) {
  const sig = await base.program.methods
    .createRound(new anchor.BN(roundId))
    .accountsPartial({ payer: payer.publicKey, arena, round })
    .rpc();
  record("createRound", sig, "devnet");
}
const afterCreate = await base.connection.getAccountInfo(round);
if (afterCreate.owner.toBase58() !== DELEGATION_PROGRAM) {
  const sig = await base.program.methods
    .delegateRound(new anchor.BN(roundId))
    .accountsPartial({ payer: payer.publicKey, round })
    .remainingAccounts([{ pubkey: VALIDATOR, isSigner: false, isWritable: false }])
    .rpc();
  record("delegateRound", sig, "devnet");
  await sleep(3000); // let the ER pick up the delegated account
} else {
  console.log("round already delegated");
}

let state = await er.program.account.round.fetch(round);
if (state.state === 0) {
  const sig = await er.program.methods
    .startRound(new anchor.BN(roundId))
    .accountsPartial({
      payer: payer.publicKey, round,
      priceFeed: PRICE_FEED, oracleQueue: VRF_QUEUE,
    })
    .rpc();
  record("startRound+vrfRequest", sig, "er");
  state = await er.program.account.round.fetch(round);
}
console.log(
  `live: start=${state.startPrice.toString()} level=${state.levelPrice.toString()} ` +
  `endTs=${state.endTs.toString()} players=${state.playerCount}`
);

// Human burner joins and flips once (gasless, payer sponsors fees).
const human = anchor.web3.Keypair.generate();
proof.human = human.publicKey.toBase58();
{
  const t0 = Date.now();
  const sig = await er.program.methods
    .joinAndCall(new anchor.BN(roundId), 1)
    .accountsPartial({ payer: payer.publicKey, player: human.publicKey, round, priceFeed: PRICE_FEED })
    .signers([human])
    .rpc();
  record("joinAndCall", sig, "er");
  proof.joinMs = Date.now() - t0;
  console.log(`join latency ${proof.joinMs}ms`);
}
await sleep(3500);
{
  const t0 = Date.now();
  const sig = await er.program.methods
    .flip(new anchor.BN(roundId), 2)
    .accountsPartial({ payer: payer.publicKey, player: human.publicKey, round, priceFeed: PRICE_FEED })
    .signers([human])
    .rpc();
  record("flip", sig, "er");
  proof.flipMs = Date.now() - t0;
  console.log(`flip latency ${proof.flipMs}ms`);
}

// Crank bots + price, watch for the VRF callback, until the round ends.
// Shock state is polled every 2s on its own fetch so a callback landing
// between crank iterations is never missed (the old loop only checked
// once per ~4s+ crank cycle and raced the end_ts break).
let shockSeen = false;
let shockLockedAt = null;
const roundStartedAt = Math.floor(Date.now() / 1000);
function noteShock(state) {
  if (state.shockState === 2 && !shockSeen) {
    shockSeen = true;
    shockLockedAt = Math.floor(Date.now() / 1000);
    proof.shock = {
      type: state.shockType,
      magnitudeBps: state.shockMagnitudeBps.toString(),
      randomness: Buffer.from(state.shockRandomness).toString("hex"),
      lockedAfterSecs: shockLockedAt - roundStartedAt,
    };
    console.log("VRF shock locked:", proof.shock);
  }
}
let crankTick = 0;
while (true) {
  state = await er.program.account.round.fetch(round);
  noteShock(state);
  const now = Math.floor(Date.now() / 1000);
  if (now >= state.endTs.toNumber()) break;
  if (crankTick % 2 === 0) {
    for (const slot of [0, 1, 2]) {
      try {
        await er.program.methods
          .botMove(new anchor.BN(roundId), slot)
          .accountsPartial({ payer: payer.publicKey, round, priceFeed: PRICE_FEED })
          .rpc();
      } catch (e) { /* bot no-op races are fine */ }
    }
    try {
      await er.program.methods
        .touchPrice(new anchor.BN(roundId))
        .accountsPartial({ payer: payer.publicKey, round, priceFeed: PRICE_FEED })
        .rpc();
    } catch (e) { /* stale feed moments are fine */ }
  }
  crankTick++;
  await sleep(2000);
}

// Grace period: a slow oracle must not turn into a false "no VRF"
// result. Poll shock state until it locks or the grace expires.
if (!shockSeen) {
  const deadline = state.endTs.toNumber() + VRF_GRACE_SECS;
  console.log(
    `shock not locked at end_ts; waiting up to ${VRF_GRACE_SECS}s grace for VRF callback`
  );
  while (Math.floor(Date.now() / 1000) < deadline) {
    await sleep(2000);
    state = await er.program.account.round.fetch(round);
    noteShock(state);
    if (shockSeen) break;
  }
}
proof.vrfCallbackObserved = shockSeen;

{
  const sig = await er.program.methods
    .settle(new anchor.BN(roundId))
    .accountsPartial({ payer: payer.publicKey, round, priceFeed: PRICE_FEED })
    .rpc();
  record("settle", sig, "er");
}
state = await er.program.account.round.fetch(round);
noteShock(state); // callback may have landed between last poll and settle
proof.vrfCallbackObserved = shockSeen;
proof.outcome = state.outcome;
proof.voided = state.voided;
proof.finalPrice = state.finalPrice.toString();
proof.scores = state.players
  .filter((p) => p.kind !== 0)
  .map((p) => ({
    authority: p.authority.toBase58(), kind: p.kind, call: p.call,
    flips: p.flipCount, score: p.score.toString(),
  }));
console.log("settled:", JSON.stringify(proof.scores));

{
  const sig = await er.program.methods
    .commitAndUndelegateRound(new anchor.BN(roundId))
    .accountsPartial({ payer: payer.publicKey, round })
    .rpc();
  record("commitAndUndelegate", sig, "er");
}
await sleep(5000); // base layer catches up with the commit
{
  const sig = await base.program.methods
    .finalizeRound(new anchor.BN(roundId))
    .accountsPartial({ payer: payer.publicKey, arena, round, leaderboard })
    .rpc();
  record("finalizeRound", sig, "devnet");
}
const board = await base.program.account.leaderboard.fetch(leaderboard);
proof.leaderboard = {
  roundsFinalized: board.roundsFinalized.toString(),
  entries: board.entries
    .filter((e) => e.rounds > 0)
    .map((e) => ({
      authority: e.authority.toBase58(),
      totalScore: e.totalScore.toString(), wins: e.wins, rounds: e.rounds,
    })),
};
console.log("leaderboard:", JSON.stringify(proof.leaderboard));
// Locate the VRF callback transaction itself on the ER so the README
// can link it: scan recent signatures touching the round PDA and match
// the program log line emitted by callback_shock.
if (shockSeen) {
  try {
    const sigs = await er.connection.getSignaturesForAddress(round, { limit: 50 });
    for (const { signature } of sigs) {
      const tx = await er.connection.getTransaction(signature, {
        maxSupportedTransactionVersion: 0,
      });
      const logs = tx?.meta?.logMessages || [];
      if (logs.some((l) => l.includes("VRF shock locked"))) {
        proof.shockCallbackTx = signature;
        record("vrfCallback", signature, "er");
        break;
      }
    }
    if (!proof.shockCallbackTx)
      console.warn("shock locked on-chain but callback tx not found in last 50 round signatures");
  } catch (e) {
    console.warn("callback tx scan failed:", e.message);
  }
}

writeFileSync("proof.json", JSON.stringify(proof, null, 2));
if (!shockSeen) {
  console.error(
    `E2E FAILED — VRF callback never locked the shock (round ${roundId}, ` +
    `waited round + ${VRF_GRACE_SECS}s grace). proof.json written with ` +
    `vrfCallbackObserved=false. Check the ephemeral VRF queue oracle ` +
    `for the Asia validator before rerunning.`
  );
  process.exit(1);
}
console.log("E2E GREEN — proof.json written");
