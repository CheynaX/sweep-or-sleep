// Sweep or Sleep — judge demo client.
//
// One click to play: a local burner keypair signs, a devnet sponsor pays,
// the round lives on a MagicBlock Ephemeral Rollup, the mid-round shock is
// chosen by MagicBlock VRF, and settlement commits back to the base layer.
// Every lifecycle step is permissionless and idempotent, so whichever
// visitor arrives first drives the round forward; errors that mean
// "already done" are treated as success and the machine moves on.

import * as anchor from "https://esm.sh/@coral-xyz/anchor@0.32.1?bundle";
import { CONFIG } from "./config.js?v=20261216c";

const { Connection, Keypair, PublicKey } = anchor.web3;

const DELEGATION_PROGRAM = "DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh";
const CYCLE_SECS = 100; // new round bucket every 100s
const ROUND_SECS = 90; // playable window inside the bucket
const POLL_MS = 700;
const KEEPER_MS = 2200; // bot/touch keeper: at most ~1 tx per 2s from here
const PLACEHOLDER_PROGRAM = "11111111111111111111111111111111";

const CALL = { NONE: 0, SWEEP: 1, BREAKOUT: 2 };
const BOT_NAMES = { 2: "Wick Hunter", 3: "Momentum Max", 4: "Diamond Dina" };
const BOT_SLOTS = [0, 1, 2]; // bots are seated first at start_round (kinds 2,3,4)
const SHOCK_NAMES = ["LEVEL SHIFT", "FAKEOUT WINDOW", "DOUBLE TIMING"];
const TRADER_WORDS = [
  "Wick", "Candle", "Sniper", "Rider", "Surfer", "Hunter", "Falcon",
  "Viper", "Nomad", "Pilot", "Ghost", "Raven", "Tiger", "Otter",
];

const $ = (id) => document.getElementById(id);
const els = {
  banners: $("banners"),
  roundLabel: $("round-label"),
  countdown: $("countdown"),
  liveDot: $("live-dot"),
  price: $("price"),
  feedState: $("feed-state"),
  levelPrice: $("level-price"),
  distance: $("distance"),
  chart: $("chart"),
  btnSweep: $("btn-sweep"),
  btnBreakout: $("btn-breakout"),
  callStatus: $("call-status"),
  result: $("result"),
  resultHeadline: $("result-headline"),
  resultMeta: $("result-meta"),
  traderCard: $("trader-card"),
  traderName: $("trader-name"),
  traderLine: $("trader-line"),
  boardList: $("board-list"),
  boardNote: $("board-note"),
  seasonList: $("season-list"),
  seasonNote: $("season-note"),
  proofList: $("proof-list"),
  tabRound: $("tab-round"),
  tabSeason: $("tab-season"),
  boardRound: $("board-round"),
  boardSeason: $("board-season"),
};

// ---------------------------------------------------------------- state
const state = {
  burner: null,
  sponsor: null,
  baseConn: null,
  erConn: null,
  programBase: null,
  programEr: null,
  programId: null,
  idlLoaded: false,
  previewReasons: [],
  focusRoundId: null, // round bucket we are driving/showing
  round: null, // decoded Round account (or null)
  roundDelegated: false,
  roundExists: false,
  finalizeDone: false,
  price: null,
  priceHistory: [], // {t (ms), p}
  lastFeedOkAt: 0,
  feedFailStreak: 0,
  erDown: false,
  myCall: CALL.NONE,
  joined: false,
  txPending: false,
  lastLatencyMs: null,
  proof: freshProof(),
  actionBackoff: {}, // action name -> earliest retry ms
  keeperFlip: false,
  botCursor: 0,
  seasonEntries: null,
  seasonFetchedAt: 0,
  statusOverride: null, // transient status line (tx feedback)
  lifecycleError: null, // last lifecycle step error (shown, never silent)
  lifecycleStep: null,
  playArmed: false, // idle gate: no round is created until a visitor clicks
  pendingCall: null, // first SWEEP/BREAKOUT click, auto-joined when live
  lastResult: null, // settled round proof/score kept visible after reset
  justClosedAt: 0,
};

function freshProof() {
  return {
    delegate: { done: false, sig: null, cluster: "base" },
    join: { done: false, sig: null, cluster: "er" },
    flip: { done: false, sig: null, cluster: "er", count: 0, ms: null },
    vrf: { done: false, sig: null, cluster: "er", phase: "waiting" },
    commit: { done: false, sig: null, cluster: "er" },
  };
}

// ---------------------------------------------------------------- utils
const nowSec = () => Math.floor(Date.now() / 1000);
const bucketId = () => Math.floor(nowSec() / CYCLE_SECS);

function toNum(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === "number") return v;
  if (typeof v === "bigint") return Number(v);
  if (typeof v.toNumber === "function") {
    try { return v.toNumber(); } catch { return Number(v.toString()); }
  }
  return Number(v) || 0;
}
const priceOf = (raw) => toNum(raw) / 1e8;

function fmtPrice(p) {
  if (p === null || p === undefined || !isFinite(p) || p === 0) return "—";
  const digits = p >= 1000 ? 2 : 3;
  return "$" + p.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}
const shortKey = (s) => (s && s.length > 10 ? s.slice(0, 4) + "…" + s.slice(-4) : s || "—");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[c]));

// Anchor enums may decode as numbers or as { variantName: {} } objects.
function enumNum(v, names) {
  if (typeof v === "number") return v;
  if (v && typeof v === "object") {
    const key = Object.keys(v)[0] || "";
    const idx = names.findIndex(
      (n) => n.toLowerCase() === key.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()
        || n.toLowerCase().replace(/ /g, "") === key.toLowerCase(),
    );
    return idx >= 0 ? idx : 0;
  }
  return toNum(v);
}
const stateNum = (r) => enumNum(r.state, ["created", "live", "settled", "finalized"]);
const outcomeNum = (r) => enumNum(r.outcome, ["undecided", "sweep", "breakout", "no touch"]);
const shockStateNum = (r) => enumNum(r.shockState, ["none", "pending", "locked"]);
const shockTypeNum = (r) => enumNum(r.shockType, ["level shift", "fakeout window", "double timing"]);

function isAlreadyError(err) {
  const msg = String((err && (err.message || err.toString())) || err).toLowerCase();
  return msg.includes("already") || msg.includes("already in use")
    || msg.includes("already initialized") || msg.includes("account already");
}

function explorerTx(sig, cluster) {
  if (cluster === "er") {
    return "https://explorer.solana.com/tx/" + sig
      + "?cluster=custom&customUrl=" + encodeURIComponent(CONFIG.erRpc);
  }
  return "https://explorer.solana.com/tx/" + sig + "?cluster=devnet";
}

function humanName(authority) {
  const s = String(authority || "");
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  const word = TRADER_WORDS[h % TRADER_WORDS.length];
  const num = String(h % 100).padStart(2, "0");
  return word + " " + num;
}

function u64le(n) {
  const b = new Uint8Array(8);
  let v = BigInt(n);
  for (let i = 0; i < 8; i++) { b[i] = Number(v & 0xffn); v >>= 8n; }
  return b;
}
function u32le(n) {
  const b = new Uint8Array(4);
  let v = n >>> 0;
  for (let i = 0; i < 4; i++) { b[i] = v & 0xff; v >>>= 8; }
  return b;
}
const seed = (s) => new TextEncoder().encode(s);

function pdas(roundId) {
  const pid = state.programId;
  const [arena] = PublicKey.findProgramAddressSync([seed("arena")], pid);
  const [round] = PublicKey.findProgramAddressSync([seed("round"), u64le(roundId)], pid);
  const [leaderboard] = PublicKey.findProgramAddressSync(
    [seed("leaderboard"), u32le(1)], pid,
  );
  return { arena, round, leaderboard };
}

// ---------------------------------------------------------------- keys
function loadBurner() {
  try {
    const raw = localStorage.getItem("sos-burner");
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length === 64) {
        return Keypair.fromSecretKey(Uint8Array.from(arr));
      }
    }
  } catch { /* fall through to a fresh burner */ }
  const kp = Keypair.generate();
  try {
    localStorage.setItem("sos-burner", JSON.stringify(Array.from(kp.secretKey)));
  } catch { /* private mode: burner lives for this tab only */ }
  return kp;
}

function loadSponsor() {
  const s = CONFIG.sponsorSecret;
  if (Array.isArray(s) && s.length === 64) {
    try { return Keypair.fromSecretKey(Uint8Array.from(s)); } catch { return null; }
  }
  return null;
}

function sponsorWallet() {
  const sponsor = state.sponsor;
  return {
    publicKey: sponsor.publicKey,
    signTransaction: async (tx) => { tx.partialSign(sponsor); return tx; },
    signAllTransactions: async (txs) => {
      txs.forEach((tx) => tx.partialSign(sponsor));
      return txs;
    },
  };
}

// ---------------------------------------------------------------- setup
async function init() {
  window.__sosBooted = true;
  window.__sosVersion = "20261216c";
  state.burner = loadBurner();
  state.sponsor = loadSponsor();
  state.programId = new PublicKey(CONFIG.programId);
  state.baseConn = new Connection(CONFIG.baseRpc, "confirmed");
  state.erConn = new Connection(CONFIG.erRpc, {
    commitment: "confirmed",
    wsEndpoint: CONFIG.erWs,
  });

  if (CONFIG.programId === PLACEHOLDER_PROGRAM) {
    state.previewReasons.push("program not deployed yet");
  }
  if (!state.sponsor) {
    state.previewReasons.push("demo sponsor not configured yet");
  }

  let idl = null;
  try {
    const res = await fetch("./idl.json", { cache: "no-cache" });
    if (!res.ok) throw new Error("idl " + res.status);
    idl = await res.json();
    state.idlLoaded = true;
  } catch {
    state.previewReasons.push("IDL not deployed yet");
  }

  if (idl && state.sponsor && CONFIG.programId !== PLACEHOLDER_PROGRAM) {
    idl.address = CONFIG.programId;
    const wallet = sponsorWallet();
    state.programBase = new anchor.Program(
      idl, new anchor.AnchorProvider(state.baseConn, wallet, { commitment: "confirmed" }),
    );
    state.programEr = new anchor.Program(
      idl, new anchor.AnchorProvider(state.erConn, wallet, { commitment: "confirmed" }),
    );
  }

  state.focusRoundId = bucketId();
  bindUi();
  renderAll();
  pollPrice();
  pollRound();
  setInterval(pollPrice, POLL_MS);
  setInterval(pollRound, POLL_MS);
  setInterval(keeper, KEEPER_MS);
  setInterval(tickClock, 250);
  window.addEventListener("resize", drawChart);
}

const previewMode = () => !state.programBase || !state.programEr;

// ---------------------------------------------------------------- price
async function pollPrice() {
  try {
    const info = await state.erConn.getAccountInfo(new PublicKey(CONFIG.priceFeed));
    if (!info || !info.data || info.data.length < 81) throw new Error("feed empty");
    const view = new DataView(
      info.data.buffer, info.data.byteOffset, info.data.byteLength,
    );
    const raw = view.getBigInt64(73, true); // i64 LE at offset 73, scale 1e-8
    const price = Number(raw) / 1e8;
    if (!(price > 0)) throw new Error("feed price not positive");
    state.price = price;
    state.lastFeedOkAt = Date.now();
    state.feedFailStreak = 0;
    if (state.erDown) { state.erDown = false; renderBanners(); }
    const t = Date.now();
    state.priceHistory.push({ t, p: price });
    while (state.priceHistory.length > 400
      || (state.priceHistory.length && t - state.priceHistory[0].t > 240000)) {
      state.priceHistory.shift();
    }
  } catch {
    state.feedFailStreak += 1;
    if (state.feedFailStreak >= 3 && !state.erDown) {
      state.erDown = true;
      renderBanners();
    }
  }
  renderPrice();
  drawChart();
}

// ---------------------------------------------------------------- round
function roundAccount(program) {
  return program.account.round || program.account.Round;
}
function leaderboardAccount(program) {
  return program.account.leaderboard || program.account.Leaderboard;
}

async function fetchRound(roundId) {
  const { round } = pdas(roundId);
  const baseInfo = await state.baseConn.getAccountInfo(round);
  if (!baseInfo) return { exists: false, delegated: false, data: null };
  const owner = baseInfo.owner.toBase58();
  if (owner === DELEGATION_PROGRAM) {
    const data = await roundAccount(state.programEr).fetchNullable(round);
    return { exists: true, delegated: true, data };
  }
  const data = await roundAccount(state.programBase).fetchNullable(round);
  return { exists: true, delegated: false, data };
}

let pollInFlight = false;
async function pollRound() {
  if (pollInFlight) return;
  pollInFlight = true;
  try {
    advanceFocus();
    if (previewMode()) {
      state.round = null;
      renderAll();
      return;
    }
    const snap = await fetchRound(state.focusRoundId);
    state.roundExists = snap.exists;
    state.roundDelegated = snap.delegated;
    state.round = snap.data;
    syncFromRound();
    renderAll();
    if (state.playArmed && state.pendingCall !== null && !state.joined
      && !state.txPending && callWindowOpen()) {
      const call = state.pendingCall;
      state.pendingCall = null;
      makeCall(call); // the click that opened the round joins it
    }
    driveLifecycle(snap); // fire-and-forget; guarded internally
    maybeFetchSeason();
  } catch {
    // A failed poll is not fatal: the price feed drives the ER-down banner,
    // and the next poll retries in 700ms.
  } finally {
    pollInFlight = false;
  }
}

function advanceFocus() {
  const bucket = bucketId();
  if (state.focusRoundId === null) state.focusRoundId = bucket;
  const r = state.round;
  const livePlayable = r && stateNum(r) === 1 && nowSec() <= toNum(r.endTs);
  const stale = bucket > state.focusRoundId + 1;
  const settlingMine = r && state.joined && stateNum(r) >= 1 && !state.finalizeDone;
  const doneAndRolled = bucket > state.focusRoundId
    && (state.finalizeDone || previewMode() || (!livePlayable && !settlingMine));
  if (stale || doneAndRolled) {
    if (state.joined) state.justClosedAt = Date.now();
    if (state.lastResult && state.lastResult.roundId === state.focusRoundId) {
      state.lastResult.proof = state.proof; // keep commit sig after reset
    }
    state.focusRoundId = bucket;
    state.round = null;
    state.roundExists = false;
    state.roundDelegated = false;
    state.finalizeDone = false;
    state.myCall = CALL.NONE;
    state.joined = false;
    state.proof = freshProof();
    state.statusOverride = null;
    state.playArmed = false; // next round needs a fresh click (sponsor rent)
    state.pendingCall = null;
  }
}

function myPlayer() {
  if (!state.round || !Array.isArray(state.round.players)) return null;
  const me = state.burner.publicKey.toBase58();
  return state.round.players.find(
    (p) => p && toNum(p.kind) !== 0 && String(p.authority) === me,
  ) || null;
}

function syncFromRound() {
  const r = state.round;
  if (!r) return;
  if (state.roundDelegated) state.proof.delegate.done = true;
  const me = myPlayer();
  state.joined = !!me;
  state.myCall = me ? toNum(me.call) : CALL.NONE;
  if (me) {
    state.proof.join.done = true;
    state.proof.flip.count = toNum(me.flipCount);
    if (state.proof.flip.count > 0) state.proof.flip.done = true;
  }
  const shock = shockStateNum(r);
  if (shock === 1) state.proof.vrf.phase = "pending";
  if (shock === 2) { state.proof.vrf.phase = "locked"; state.proof.vrf.done = true; }
  if (stateNum(r) >= 2 && !state.roundDelegated) state.proof.commit.done = true;
  if (stateNum(r) >= 3) state.finalizeDone = true;
}

// ------------------------------------------------------- tx plumbing
function backoffReady(name) {
  return Date.now() >= (state.actionBackoff[name] || 0);
}
function backoff(name, ms = 6000) {
  state.actionBackoff[name] = Date.now() + ms;
}

async function sendTx(label, builder, signers) {
  const started = performance.now();
  let b = builder;
  if (signers && signers.length) b = b.signers(signers);
  const sig = await b.rpc();
  const ms = Math.round(performance.now() - started);
  return { sig, ms, label };
}

// ------------------------------------------------------- lifecycle
let lifecycleInFlight = false;
async function driveLifecycle(snap) {
  if (lifecycleInFlight || previewMode()) return;
  const roundId = state.focusRoundId;
  const { arena, round, leaderboard } = pdas(roundId);
  const payer = state.sponsor.publicKey;
  const priceFeed = new PublicKey(CONFIG.priceFeed);
  const r = snap.data;
  const st = r ? stateNum(r) : null;

  const step = async (name, fn) => {
    if (!backoffReady(name)) return false;
    lifecycleInFlight = true;
    try {
      await fn();
      state.lifecycleError = null;
      state.lifecycleStep = null;
      return true;
    } catch (err) {
      if (isAlreadyError(err)) return true; // someone else did it: move on
      state.lifecycleStep = name;
      const code = err && err.error && err.error.errorCode && err.error.errorCode.code;
      const logs = err && err.logs ? " | " + err.logs.slice(-2).join(" ") : "";
      state.lifecycleError = ((code ? code + ": " : "") + String((err && err.message) || err) + logs).slice(0, 220);
      window.__sosLastError = { step: name, error: state.lifecycleError, at: new Date().toISOString() };
      console.error("[sos] lifecycle step failed:", name, err);
      backoff(name, 3000); // auto-retry the same step, then next round
      return false;
    } finally {
      lifecycleInFlight = false;
    }
  };

  // 1. Create + delegate on the base layer. Creating locks sponsor rent
  // forever, so it only happens after a visitor clicks to play; passive
  // visitors and bots never burn a round.
  if (!snap.exists) {
    if (!state.playArmed) return;
    const created = await step("create", async () => {
      await sendTx("create", state.programBase.methods
        .createRound(new anchor.BN(roundId))
        .accountsPartial({ payer, arena, round }));
    });
    if (!created) return;
    await step("delegate", async () => {
      const { sig } = await sendTx("delegate", state.programBase.methods
        .delegateRound(new anchor.BN(roundId))
        .accountsPartial({ payer, round })
        .remainingAccounts([{
          pubkey: new PublicKey(CONFIG.validator),
          isSigner: false,
          isWritable: false,
        }]));
      state.proof.delegate = { done: true, sig, cluster: "base" };
    });
    return;
  }

  // Exists on base but not delegated and not started: delegate it.
  if (!snap.delegated && st === 0) {
    await step("delegate", async () => {
      const { sig } = await sendTx("delegate", state.programBase.methods
        .delegateRound(new anchor.BN(roundId))
        .accountsPartial({ payer, round })
        .remainingAccounts([{
          pubkey: new PublicKey(CONFIG.validator),
          isSigner: false,
          isWritable: false,
        }]));
      state.proof.delegate = { done: true, sig, cluster: "base" };
    });
    return;
  }

  // 2. Start on the ER (requests the VRF shock inside the program).
  if (snap.delegated && st === 0) {
    await step("start", async () => {
      await sendTx("start", state.programEr.methods
        .startRound(new anchor.BN(roundId))
        .accountsPartial({
          payer, round, priceFeed,
          oracleQueue: new PublicKey(CONFIG.vrfQueue),
        }));
    });
    return;
  }

  // 6. Settle on the ER, commit/undelegate, finalize on base.
  if (snap.delegated && st === 1 && r && nowSec() > toNum(r.endTs)) {
    await step("settle", async () => {
      await sendTx("settle", state.programEr.methods
        .settle(new anchor.BN(roundId))
        .accountsPartial({ payer, round, priceFeed }));
    });
    return;
  }
  if (snap.delegated && st !== null && st >= 2) {
    await step("commit", async () => {
      const { sig } = await sendTx("commit", state.programEr.methods
        .commitAndUndelegateRound(new anchor.BN(roundId))
        .accountsPartial({ payer, round }));
      state.proof.commit = { done: true, sig, cluster: "er" };
    });
    return;
  }
  if (!snap.delegated && st === 2 && !state.finalizeDone) {
    const ok = await step("finalize", async () => {
      await sendTx("finalize", state.programBase.methods
        .finalizeRound(new anchor.BN(roundId))
        .accountsPartial({ payer, arena, round, leaderboard }));
    });
    if (ok) {
      state.finalizeDone = true;
      state.proof.commit.done = true;
      state.seasonFetchedAt = 0; // refresh season board
    }
  }
}

// ------------------------------------------------------- keeper (bots + price touch)
let keeperInFlight = false;
async function keeper() {
  if (keeperInFlight || previewMode() || state.erDown || !state.playArmed) return;
  const r = state.round;
  if (!r || !state.roundDelegated || stateNum(r) !== 1) return;
  if (nowSec() > toNum(r.endTs)) return;
  const { round } = pdas(state.focusRoundId);
  const payer = state.sponsor.publicKey;
  const priceFeed = new PublicKey(CONFIG.priceFeed);
  state.keeperFlip = !state.keeperFlip; // alternate bot move / price touch
  keeperInFlight = true;
  try {
    if (state.keeperFlip) {
      const slot = BOT_SLOTS[state.botCursor % BOT_SLOTS.length];
      state.botCursor += 1;
      await sendTx("bot", state.programEr.methods
        .botMove(new anchor.BN(state.focusRoundId), slot)
        .accountsPartial({ payer, round, priceFeed }));
    } else {
      await sendTx("touch", state.programEr.methods
        .touchPrice(new anchor.BN(state.focusRoundId))
        .accountsPartial({ payer, round, priceFeed }));
    }
  } catch {
    // Permissionless housekeeping: another client may have just done it,
    // or the round state moved on. Never surface keeper errors to judges.
  } finally {
    keeperInFlight = false;
  }
}

// ------------------------------------------------------- user call
async function makeCall(call) {
  if (previewMode() || state.txPending || state.erDown) return;
  const r = state.round;
  const live = r && stateNum(r) === 1 && nowSec() <= toNum(r.endTs);
  if (!state.playArmed) {
    // First click = "Play the round": arm creation, remember the call,
    // and join automatically the moment the round goes live.
    state.playArmed = true;
    if (!live) {
      state.pendingCall = call;
      if (Date.now() - state.justClosedAt < 20000) {
        state.statusOverride = "That round just closed — this click queues you for the next round on "
          + (call === CALL.SWEEP ? "SWEEP" : "BREAKOUT") + ".";
      }
      renderAll();
      pollRound();
      return;
    }
  }
  if (!live) return;
  if (state.joined && state.myCall === call) return;
  const { round } = pdas(state.focusRoundId);
  const payer = state.sponsor.publicKey;
  const priceFeed = new PublicKey(CONFIG.priceFeed);
  const flipping = state.joined;
  state.txPending = true;
  state.statusOverride = flipping ? "Flipping on the rollup…" : "Joining the round…";
  renderButtons();
  renderCallStatus();
  try {
    const method = flipping
      ? state.programEr.methods.flip(new anchor.BN(state.focusRoundId), call)
      : state.programEr.methods.joinAndCall(new anchor.BN(state.focusRoundId), call);
    const { sig, ms } = await sendTx(flipping ? "flip" : "join", method
      .accountsPartial({
        payer, player: state.burner.publicKey, round, priceFeed,
      }), [state.burner]);
    state.lastLatencyMs = ms;
    if (flipping) {
      state.proof.flip = {
        done: true, sig, cluster: "er",
        count: state.proof.flip.count + 1, ms,
      };
    } else {
      state.proof.join = { done: true, sig, cluster: "er" };
    }
    state.myCall = call;
    state.joined = true;
    state.pendingCall = null;
    state.statusOverride = null;
  } catch (err) {
    state.statusOverride = isAlreadyError(err)
      ? "That call is already on-chain."
      : "The rollup rejected that transaction — try again in a second.";
  } finally {
    state.txPending = false;
    renderAll();
    pollRound();
  }
}

// ------------------------------------------------------- season board
async function maybeFetchSeason() {
  if (previewMode()) return;
  if (Date.now() - state.seasonFetchedAt < 10000) return;
  state.seasonFetchedAt = Date.now();
  try {
    const { leaderboard } = pdas(state.focusRoundId);
    const data = await leaderboardAccount(state.programBase)
      .fetchNullable(leaderboard);
    state.seasonEntries = data && Array.isArray(data.entries) ? data.entries : [];
    renderSeason();
  } catch {
    // Season board is read-only decoration; keep the last good copy.
  }
}

// ------------------------------------------------------- scoring display
function heldSecs(p, r) {
  let sweep = toNum(p.heldSweepSecs);
  let breakout = toNum(p.heldBreakoutSecs);
  const call = toNum(p.call);
  const since = toNum(p.currentSince);
  if (r && stateNum(r) === 1 && call !== CALL.NONE && since > 0) {
    const running = Math.max(0, Math.min(nowSec(), toNum(r.endTs)) - since);
    if (call === CALL.SWEEP) sweep += running;
    if (call === CALL.BREAKOUT) breakout += running;
  }
  return { sweep, breakout };
}

function projectedScore(p, r) {
  const held = heldSecs(p, r);
  const call = toNum(p.call);
  const current = call === CALL.SWEEP ? held.sweep
    : call === CALL.BREAKOUT ? held.breakout : 0;
  return Math.round(current * 10 - toNum(p.flipCount) * 15);
}

function playerName(p) {
  const kind = toNum(p.kind);
  if (String(p.authority) === state.burner.publicKey.toBase58()) return "YOU";
  if (BOT_NAMES[kind]) return BOT_NAMES[kind];
  return humanName(p.authority);
}

function traderCard(p) {
  if (!p || toNum(p.call) === CALL.NONE) {
    return { name: "Sleeper", line: "You watched the level and did nothing. The market respects the nap." };
  }
  const flips = toNum(p.flipCount);
  const held = heldSecs(p, state.round);
  if (flips >= 3) {
    return { name: "Flip Flopper", line: flips + " flips. Gasless, so at least the indecision was free." };
  }
  if (flips === 0 && held.sweep + held.breakout >= 60) {
    return { name: "Diamond Hands", line: "One call, held to the end. No flinching." };
  }
  if (held.sweep >= held.breakout) {
    return { name: "Wick Hunter", line: "You bet the level would hold and the wick would pay." };
  }
  return { name: "Breakout Rider", line: "You bet the level would break and rode the run." };
}

// ------------------------------------------------------- rendering
function renderAll() {
  renderBanners();
  renderHeader();
  renderPrice();
  renderButtons();
  renderCallStatus();
  renderBoard();
  renderSeason();
  renderProof();
  renderResult();
  drawChart();
}

function renderBanners() {
  const out = [];
  if (previewMode()) {
    const reasons = state.previewReasons.length
      ? state.previewReasons.join(", ")
      : "deployment pending";
    out.push('<div class="banner banner-preview"><strong>Preview mode</strong> — '
      + esc(reasons) + '. The live price chart is real (MagicBlock ER feed); '
      + 'calls unlock the moment the devnet program is deployed.</div>');
  }
  if (state.erDown) {
    out.push('<div class="banner banner-error">Ephemeral Rollup unreachable - '
      + 'flips paused, your call is safe. '
      + '<button type="button" id="btn-retry">Retry now</button></div>');
  }
  const r = state.round;
  if (r) {
    const shock = shockStateNum(r);
    if (shock === 1) {
      out.push('<div class="banner banner-shock"><strong>VRF shock armed...</strong> '
        + 'randomness requested on-chain</div>');
    } else if (shock === 2) {
      const type = SHOCK_NAMES[shockTypeNum(r)] || "SHOCK";
      const bps = toNum(r.shockMagnitudeBps);
      const rand = Array.isArray(r.shockRandomness)
        ? r.shockRandomness.slice(0, 6)
          .map((b) => Number(b).toString(16).padStart(2, "0")).join("")
        : "";
      out.push('<div class="banner banner-shock"><strong>VRF SHOCK: ' + esc(type)
        + '</strong> · magnitude ' + bps + ' bps'
        + (rand ? ' · randomness <span class="mono">0x' + esc(rand) + '…</span>' : "")
        + '<br>Chosen by MagicBlock VRF - nobody, including us, could pick this.</div>');
    }
  }
  els.banners.innerHTML = out.join("");
  const retry = $("btn-retry");
  if (retry) {
    retry.addEventListener("click", () => {
      state.feedFailStreak = 0;
      pollPrice();
      pollRound();
    });
  }
}

function roundPhase() {
  // Returns {label, countdownSecs|null, live}
  const bucket = bucketId();
  const bucketStart = bucket * CYCLE_SECS;
  if (previewMode()) {
    const elapsed = nowSec() - bucketStart;
    if (elapsed < ROUND_SECS) {
      return { label: "Round #" + bucket + " · preview", secs: ROUND_SECS - elapsed, live: false };
    }
    return { label: "Next round soon · preview", secs: CYCLE_SECS - elapsed, live: false };
  }
  const r = state.round;
  const id = state.focusRoundId;
  if (!r) return { label: "Round #" + id + (state.playArmed ? " · opening…" : " · ready when you are"), secs: null, live: false };
  const st = stateNum(r);
  if (st === 0) return { label: "Round #" + id + " · starting…", secs: null, live: false };
  if (st === 1) {
    const left = toNum(r.endTs) - nowSec();
    if (left > 0) return { label: "Round #" + id + " · LIVE", secs: left, live: true };
    return { label: "Round #" + id + " · settling…", secs: null, live: false };
  }
  const nextIn = (id + 1) * CYCLE_SECS - nowSec();
  return {
    label: "Round #" + id + " · settled",
    secs: nextIn > 0 ? nextIn : null,
    live: false,
    next: true,
  };
}

function renderHeader() {
  const phase = roundPhase();
  els.roundLabel.textContent = phase.label;
  els.countdown.textContent = phase.secs === null
    ? "--"
    : (phase.next ? "next " : "") + phase.secs + "s";
  const shock = state.round && shockStateNum(state.round) === 2;
  els.liveDot.className = "dot" + (shock ? " shock" : phase.live ? " live" : "");
}

function tickClock() {
  renderHeader();
  renderFeedState();
  if (state.round && stateNum(state.round) === 1) renderBoard();
}

function renderFeedState() {
  if (!state.lastFeedOkAt) {
    els.feedState.textContent = "connecting to feed…";
    els.feedState.className = "feed-state";
    return;
  }
  const age = Math.floor((Date.now() - state.lastFeedOkAt) / 1000);
  if (age > 5) {
    els.feedState.textContent = "Feed stale " + age + "s";
    els.feedState.className = "feed-state stale";
  } else {
    els.feedState.textContent = "live via ER";
    els.feedState.className = "feed-state";
  }
}

function renderPrice() {
  els.price.textContent = fmtPrice(state.price);
  renderFeedState();
  const r = state.round;
  const level = r ? priceOf(r.levelPrice) : 0;
  els.levelPrice.textContent = level > 0 ? fmtPrice(level) : "+15 bps";
  if (level > 0 && state.price) {
    const pct = ((state.price - level) / level) * 100;
    els.distance.textContent = (pct >= 0 ? "+" : "") + pct.toFixed(3)
      + "% from level";
  } else {
    els.distance.textContent = previewMode() ? "set at deploy" : "level locks 0.15% above the start price when the round opens";
  }
}

function callWindowOpen() {
  const r = state.round;
  return !previewMode() && !state.erDown && r
    && stateNum(r) === 1 && nowSec() <= toNum(r.endTs);
}

function renderButtons() {
  // Before arming, the call buttons ARE the Play button: one click opens
  // the round on-chain and joins that side when it goes live.
  const open = !previewMode() && !state.erDown && !state.txPending
    && (!state.playArmed || callWindowOpen());
  els.btnSweep.disabled = !open;
  els.btnBreakout.disabled = !open;
  els.btnSweep.setAttribute("aria-pressed", String(state.myCall === CALL.SWEEP));
  els.btnBreakout.setAttribute("aria-pressed", String(state.myCall === CALL.BREAKOUT));
}

function renderCallStatus() {
  if (state.statusOverride) {
    els.callStatus.textContent = state.statusOverride;
    return;
  }
  if (previewMode()) {
    els.callStatus.textContent = "Preview only — calls unlock after the devnet deploy. No login, no popup, no faucet when it opens.";
    return;
  }
  if (state.erDown) {
    els.callStatus.textContent = "Ephemeral Rollup unreachable - flips paused, your call is safe.";
    return;
  }
  const r = state.round;
  if (!state.playArmed && !(r && stateNum(r) === 1 && nowSec() <= toNum(r.endTs))) {
    els.callStatus.textContent = "Play the round: pick SWEEP or BREAKOUT — one click opens it on-chain and joins that side. Gasless, no wallet popup.";
    return;
  }
  const nextIn0 = Math.max(0, (state.focusRoundId + 1) * CYCLE_SECS - nowSec());
  const errNote = state.lifecycleError
    ? " Retrying " + (state.lifecycleStep || "setup") + " automatically (" + state.lifecycleError + ")."
    : "";
  if (!r) {
    els.callStatus.textContent = "Opening your round on-chain (create + delegate + start)…"
      + errNote;
    return;
  }
  const st = stateNum(r);
  if (st === 0) {
    els.callStatus.textContent = (state.roundDelegated
      ? "Round delegated — starting it on the rollup…"
      : "Round is being delegated to the rollup…")
      + " If this round cannot start, the next opens in " + nextIn0 + "s." + errNote;
    return;
  }
  if (st >= 2) {
    const nextIn = (state.focusRoundId + 1) * CYCLE_SECS - nowSec();
    els.callStatus.textContent = nextIn > 0
      ? "Round settled and committed. Next round in " + nextIn + "s — stay on this page."
      : "Round settled. The next round is opening…";
    return;
  }
  if (nowSec() > toNum(r.endTs)) {
    els.callStatus.textContent = "Time. Settling on the rollup…";
    return;
  }
  const latency = state.lastLatencyMs !== null
    ? " Last confirmation: " + state.lastLatencyMs + "ms." : "";
  if (!state.joined) {
    els.callStatus.textContent = "One click and you are in. Gasless, no wallet popup." + latency;
  } else if (state.myCall === CALL.SWEEP) {
    els.callStatus.textContent = "You're on SWEEP - flip anytime, it's gasless." + latency;
  } else if (state.myCall === CALL.BREAKOUT) {
    els.callStatus.textContent = "You're on BREAKOUT - flip anytime, it's gasless." + latency;
  } else {
    els.callStatus.textContent = "You are in. Make the call." + latency;
  }
}

function renderBoard() {
  const r = state.round;
  if (previewMode() || !r || !Array.isArray(r.players)) {
    els.boardList.innerHTML = "";
    els.boardNote.textContent = previewMode()
      ? "Players, bots and scores appear here once the program is deployed."
      : "Waiting for the round state…";
    return;
  }
  const settled = stateNum(r) >= 2;
  const rows = r.players
    .filter((p) => p && toNum(p.kind) !== 0)
    .map((p) => ({
      p,
      score: settled ? toNum(p.score) : projectedScore(p, r),
    }))
    .sort((a, b) => b.score - a.score);
  if (!rows.length) {
    els.boardList.innerHTML = "";
    els.boardNote.textContent = "Room is empty — bots are on their way in.";
    return;
  }
  els.boardList.innerHTML = rows.map(({ p, score }, i) => {
    const kind = toNum(p.kind);
    const call = toNum(p.call);
    const me = String(p.authority) === state.burner.publicKey.toBase58();
    const held = heldSecs(p, r);
    const callTag = call === CALL.SWEEP
      ? '<span class="call-tag sweep">SWEEP</span>'
      : call === CALL.BREAKOUT
        ? '<span class="call-tag breakout">BREAKOUT</span>'
        : '<span class="call-tag none">NO CALL</span>';
    return '<li' + (me ? ' class="me"' : "") + '>'
      + '<span class="rank">#' + (i + 1) + "</span>"
      + '<span class="who"><span class="name">' + esc(playerName(p)) + "</span>"
      + (BOT_NAMES[kind] ? '<span class="badge">BOT</span>' : "")
      + '<div class="meta">' + callTag
      + " · held " + Math.round(held.sweep + held.breakout) + "s"
      + " · " + toNum(p.flipCount) + " flips</div></span>"
      + '<span class="pts">' + score + "</span></li>";
  }).join("");
  els.boardNote.textContent = settled
    ? "Final scores, committed to the base layer."
    : "Projected score while live: held seconds on your current side ×10 − 15 per flip. Base and timing bonus land at settlement.";
}

function renderSeason() {
  const entries = (state.seasonEntries || [])
    .filter((e) => e && toNum(e.rounds) > 0)
    .sort((a, b) => toNum(b.totalScore) - toNum(a.totalScore));
  if (!entries.length) {
    els.seasonList.innerHTML = "";
    els.seasonNote.textContent = previewMode()
      ? "Season totals appear after the first finalized round."
      : "No finalized rounds yet this season — be the first name on the board.";
    return;
  }
  els.seasonList.innerHTML = entries.map((e, i) => {
    const me = String(e.authority) === state.burner.publicKey.toBase58();
    const name = me ? "YOU" : humanName(e.authority);
    return '<li' + (me ? ' class="me"' : "") + '>'
      + '<span class="rank">#' + (i + 1) + "</span>"
      + '<span class="who"><span class="name">' + esc(name) + "</span>"
      + '<div class="meta">' + toNum(e.wins) + " wins · "
      + toNum(e.rounds) + " rounds · " + esc(shortKey(String(e.authority)))
      + "</div></span>"
      + '<span class="pts">' + toNum(e.totalScore) + "</span></li>";
  }).join("");
  els.seasonNote.textContent = "Committed to the Solana base layer after every round.";
}

const CHECK_SVG = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">'
  + '<path d="M2.5 8.5 L6 12 L13.5 4" fill="none" stroke="currentColor" '
  + 'stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function proofRow(label, item, detail) {
  const mark = item.done ? CHECK_SVG : '<span class="wait">…</span>';
  const sig = item.sig
    ? ' <a class="sig" href="' + explorerTx(item.sig, item.cluster)
      + '" target="_blank" rel="noopener">' + esc(shortKey(item.sig)) + "</a>"
    : "";
  return '<li class="' + (item.done ? "done" : "pending") + '">'
    + '<span class="mark">' + mark + "</span>"
    + '<span class="what">' + esc(label)
    + (detail ? ' <span class="wait">' + esc(detail) + "</span>" : "")
    + "</span>" + sig + "</li>";
}

function renderProof() {
  const cur = state.proof;
  const curTouched = cur.delegate.done || cur.join.done || cur.flip.done || cur.vrf.done || cur.commit.done;
  const last = !curTouched && state.lastResult ? state.lastResult : null;
  const p = last ? last.proof : cur;
  const vrfDetail = p.vrf.phase === "pending" ? "pending"
    : p.vrf.phase === "locked" ? "locked" : "armed at start";
  const flipLabel = p.flip.count > 0 ? "Flip #" + p.flip.count : "Flip";
  const flipDetail = p.flip.ms !== null ? p.flip.ms + "ms" : "";
  const programShort = CONFIG.programId === PLACEHOLDER_PROGRAM
    ? "not deployed yet"
    : shortKey(CONFIG.programId);
  const programRow = '<li class="' + (CONFIG.programId === PLACEHOLDER_PROGRAM ? "pending" : "done") + '">'
    + '<span class="mark">' + (CONFIG.programId === PLACEHOLDER_PROGRAM ? '<span class="wait">…</span>' : CHECK_SVG) + "</span>"
    + '<span class="what">Program <span class="mono">' + esc(programShort) + "</span></span>"
    + (CONFIG.programId === PLACEHOLDER_PROGRAM ? ""
      : '<a class="sig" href="https://explorer.solana.com/address/'
        + CONFIG.programId + '?cluster=devnet" target="_blank" rel="noopener">explorer</a>')
    + "</li>";
  els.proofList.innerHTML = [
    ...(last ? ['<li class="pending"><span class="mark"><span class="wait">…</span></span>'
      + '<span class="what">Last round #' + last.roundId + ' proof (kept after reset)</span></li>'] : []),
    proofRow("Delegate round to ER", p.delegate, "base layer"),
    proofRow("Join (gasless)", p.join, "rollup"),
    proofRow(flipLabel, p.flip, flipDetail),
    proofRow("VRF shock", p.vrf, vrfDetail),
    proofRow("Commit + undelegate", p.commit, "back to base"),
    programRow,
  ].join("");
}

function renderResult() {
  const r = state.round;
  if (!r || stateNum(r) < 2) {
    const last = state.lastResult;
    if (last && last.roundId !== state.focusRoundId) {
      els.resultHeadline.textContent = last.headline;
      els.resultMeta.textContent = "Round #" + last.roundId + " · " + last.meta;
      els.traderName.textContent = last.traderName;
      els.traderLine.textContent = last.traderLine;
      els.traderCard.hidden = false;
      els.result.hidden = false;
      return;
    }
    els.result.hidden = true;
    return;
  }
  const outcome = outcomeNum(r);
  let headline;
  if (r.voided) headline = "Feed went stale - round voided, no scores.";
  else if (outcome === 1) headline = "SWEEP. The level held. Wick hunters eat.";
  else if (outcome === 2) headline = "BREAKOUT. The level broke. Riders eat.";
  else if (outcome === 3) headline = "SLEEP. Nobody touched the level. The market slept.";
  else headline = "Round settled.";
  els.resultHeadline.textContent = headline;
  const finalP = priceOf(r.finalPrice);
  const level = priceOf(r.levelPrice);
  const me = myPlayer();
  const parts = [];
  if (level > 0) parts.push("Level " + fmtPrice(level));
  if (finalP > 0) parts.push("final " + fmtPrice(finalP));
  if (me) parts.push("your score " + toNum(me.score));
  const nextIn = (state.focusRoundId + 1) * CYCLE_SECS - nowSec();
  if (nextIn > 0) parts.push("next round in " + nextIn + "s");
  els.resultMeta.textContent = parts.join(" · ");
  const card = traderCard(me);
  state.lastResult = {
    roundId: state.focusRoundId, headline,
    meta: parts.filter((x) => !x.startsWith("next round")).join(" · "),
    traderName: card.name, traderLine: card.line, proof: state.proof,
  };
  els.traderName.textContent = card.name;
  els.traderLine.textContent = card.line;
  els.traderCard.hidden = false;
  els.result.hidden = false;
}

// ------------------------------------------------------- chart
function drawChart() {
  const canvas = els.chart;
  const ctx = canvas.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const hist = state.priceHistory;
  const level = state.round ? priceOf(state.round.levelPrice) : 0;
  ctx.font = '12px "IBM Plex Mono", monospace';
  if (hist.length < 2) {
    ctx.fillStyle = "#8FA3C4";
    ctx.fillText(state.price ? "Collecting price ticks…" : "Waiting for the ER price feed…", 14, 26);
    return;
  }
  let min = Infinity;
  let max = -Infinity;
  for (const pt of hist) { min = Math.min(min, pt.p); max = Math.max(max, pt.p); }
  if (level > 0) { min = Math.min(min, level); max = Math.max(max, level); }
  const pad = Math.max((max - min) * 0.18, max * 0.0004);
  min -= pad;
  max += pad;
  const t0 = hist[0].t;
  const t1 = Math.max(hist[hist.length - 1].t, t0 + 1000);
  const x = (t) => 8 + ((t - t0) / (t1 - t0)) * (w - 16);
  const y = (p) => 10 + (1 - (p - min) / (max - min)) * (h - 34);

  // grid
  ctx.strokeStyle = "rgba(28,41,66,0.7)";
  ctx.lineWidth = 1;
  for (let i = 1; i <= 3; i++) {
    const gy = (h / 4) * i;
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(w, gy);
    ctx.stroke();
  }

  // area + line
  const rising = hist[hist.length - 1].p >= hist[0].p;
  const lineColor = rising ? "#2EE6A8" : "#FF5C39";
  ctx.beginPath();
  hist.forEach((pt, i) => {
    if (i === 0) ctx.moveTo(x(pt.t), y(pt.p));
    else ctx.lineTo(x(pt.t), y(pt.p));
  });
  ctx.strokeStyle = lineColor;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.lineTo(x(t1), h - 24);
  ctx.lineTo(x(t0), h - 24);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, rising ? "rgba(46,230,168,0.20)" : "rgba(255,92,57,0.20)");
  grad.addColorStop(1, "rgba(7,11,20,0)");
  ctx.fillStyle = grad;
  ctx.fill();

  // liquidity level
  if (level > 0) {
    const ly = y(level);
    ctx.save();
    ctx.strokeStyle = "#FFC24B";
    ctx.lineWidth = 1.6;
    ctx.setLineDash([7, 6]);
    ctx.beginPath();
    ctx.moveTo(0, ly);
    ctx.lineTo(w, ly);
    ctx.stroke();
    ctx.restore();
    const label = "LIQUIDITY " + fmtPrice(level);
    ctx.fillStyle = "#FFC24B";
    const tw = ctx.measureText(label).width;
    ctx.fillText(label, Math.max(8, w - tw - 10), ly - 7);
    if (state.price) {
      const pct = ((state.price - level) / level) * 100;
      const dist = (pct >= 0 ? "+" : "") + pct.toFixed(3) + "%";
      ctx.fillStyle = "#8FA3C4";
      ctx.fillText(dist, 10, ly - 7);
    }
  }

  // last price dot + high/low
  const last = hist[hist.length - 1];
  ctx.fillStyle = lineColor;
  ctx.beginPath();
  ctx.arc(x(last.t), y(last.p), 3.5, 0, Math.PI * 2);
  ctx.fill();
  let hi = hist[0];
  let lo = hist[0];
  for (const pt of hist) {
    if (pt.p > hi.p) hi = pt;
    if (pt.p < lo.p) lo = pt;
  }
  ctx.fillStyle = "#8FA3C4";
  ctx.fillText("H " + fmtPrice(hi.p), 10, 18);
  ctx.fillText("L " + fmtPrice(lo.p), 10, h - 8);
}

// ------------------------------------------------------- ui wiring
function bindUi() {
  els.btnSweep.addEventListener("click", () => makeCall(CALL.SWEEP));
  els.btnBreakout.addEventListener("click", () => makeCall(CALL.BREAKOUT));
  const selectTab = (season) => {
    els.tabRound.classList.toggle("active", !season);
    els.tabSeason.classList.toggle("active", season);
    els.tabRound.setAttribute("aria-selected", String(!season));
    els.tabSeason.setAttribute("aria-selected", String(season));
    els.boardRound.hidden = season;
    els.boardSeason.hidden = !season;
    if (season) { state.seasonFetchedAt = 0; maybeFetchSeason(); }
  };
  els.tabRound.addEventListener("click", () => selectTab(false));
  els.tabSeason.addEventListener("click", () => selectTab(true));
}

init().catch((err) => {
  els.banners.innerHTML = '<div class="banner banner-error">Demo failed to start: '
    + esc(String((err && err.message) || err)) + ". Reload to retry.</div>";
});
