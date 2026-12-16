# Sweep or Sleep

**Call the sweep. Or sleep on it.**

90 seconds. One liquidity level. Flip gasless. Survive the shock.

Built by **BosBa0** for Solana Blitz v11 — Play the Market (MagicBlock).

> Every trader knows the sweep: price pokes through a liquidity level,
> stops hunt, and snaps back — or it breaks through and runs. Sweep or
> Sleep turns that moment into a 90-second PvP market on Solana.

Demo: _link added at deploy_ · Video: _added before submit_ ·
Program (devnet): `4b3kRuNKWXYTerutEifwEJMpmXxta8PrXjbZzcuFGE9K`

## Play in 10 seconds

1. Open the demo. A round is already running.
2. Click **SWEEP** (it reverses) or **BREAKOUT** (it runs).
3. Flip anytime — flips are gasless. Survive the VRF shock.
4. Sharpest timing wins the round.

No login, no faucet, no wallet popups. A burner keypair is generated
in your browser; a labelled devnet sponsor pays base-layer fees.

## How a round works

Rounds run on a 100-second cycle (90s live + settle window),
`round_id = unix_ts / 100`, permissionless end to end — the first
visitor's browser creates, delegates and starts the round; anyone can
crank bots, price touches, settlement and finalization.

```
create_round (base) -> delegate_round -> ER (devnet-as)
  -> start_round: oracle snapshot, level = start + 15bps,
     3 bots seated, VRF shock requested
  -> join / flip / bot_move / touch_price   (gasless, in ER)
  -> callback_shock (VRF) locks the shock on-chain
  -> settle (same oracle feed) -> commit_and_undelegate
  -> finalize_round (base): season leaderboard updated
```

**Outcome** (from the MagicBlock SOL/USD oracle feed inside the ER —
the same feed the chart renders; the client never sends a price):

- **BREAKOUT** — price tagged the level and closed at/above it.
- **SWEEP** — price tagged the level and snapped back below it.
- **SLEEP** (NoTouch) — the level was never tagged; SWEEP calls win a
  smaller base.
- **VOID** — feed stale past the settle grace window; no scores,
  instead of settling on an old price.

**Score** (integer, on-chain): correct call pays
`base (1000, or 400 on SLEEP) + held_seconds_on_correct_side * 10
+ timing bonus (300 if your first call was correct before the level
was tagged, else 100; doubled by a Double Timing shock) - 15 per flip`,
floored at 0. Flips are free on-chain; they cost score, so timing is
the skill.

**VRF shock** — requested at round start from the ephemeral VRF queue,
locked by callback: **Level Shift** (level moves ±5–25 bps),
**Fakeout Window** (wider snap-back buffer), or **Double Timing**
(timing bonus ×2). The randomness is stored in the round account and
shown in the UI. Nobody, including us, can pick it.

**Bots** — Wick Hunter (sniper), Momentum Max (rider), Diamond Dina
(holder) fill every round so a lone judge still feels PvP. They are
labelled BOT, their strategy is computed on-chain in `bot_move`
(permissionless crank), and they never enter the season leaderboard.

## MagicBlock features used

| Feature | Where | Proof |
|---|---|---|
| Ephemeral Rollup delegation | One Round PDA delegated to devnet-as; all round state (8 player slots) lives in the ER | delegate tx in `app/proof.json` (CI-committed) + UI proof strip |
| Gasless flips | join/flip/bot/touch execute in the ER, signed locally by burner + sponsor, zero popups | flip tx + measured latency in `app/proof.json` |
| VRF | Shock requested in `start_round` via `DEFAULT_EPHEMERAL_QUEUE`, locked in `callback_shock` (`#[vrf_callback]` scoped identity) | request + callback tx in `app/proof.json`, randomness in UI; E2E hard-fails if the callback never locks |
| Commit / undelegate | Settled round committed back to devnet, ownership returns to the program | commit tx in `app/proof.json` |
| Oracle feed in ER | SOL/USD feed read on-chain for snapshot/extremes/settlement; chart reads the same account | feed `ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu` |

Versions pinned on purpose: Anchor 1.0.2, Solana 3.1.9, Rust 1.89,
`ephemeral-rollups-sdk =0.18.1` (features `anchor`, `vrf`) — the
validator-1.1.1 line that matches the public devnet-as/eu endpoints.
Unpinned resolves to 0.20.x (validator 2.0 only) and breaks.

## Architecture

- `programs/sweep-or-sleep` — Anchor program. Accounts: `Arena` PDA,
  `Round` PDA per bucket (fixed `[PlayerSlot; 8]`, no Vec/String in
  the delegated account), `Leaderboard` PDA on the base layer.
- `app/` — static demo (vanilla JS + Anchor via CDN, IDL loaded at
  runtime). Two connections: devnet base + devnet-as ER; reads the
  round from whichever layer currently owns it.
- `scripts/e2e.mjs` — full-round devnet gate test; prints every
  signature and writes `proof.json`.
- Trust boundaries: settlement price comes only from the pinned
  oracle feed account (key + owner checked, freshness enforced,
  manual PriceUpdateV2-shaped decode). The demo sponsor key in
  `app/config.js` is a devnet-only fee payer with a small balance —
  never a prize/main wallet. Points, not money; no custody, no SPL.

## Run it yourself

Prereqs: Solana 3.1.9, Anchor 1.0.2, Rust 1.89, Node 24, a funded
devnet wallet.

```bash
anchor build
cargo test -p sweep-or-sleep --lib     # scoring unit tests
anchor deploy --provider.cluster devnet
npm install
WALLET_PATH=~/.config/solana/id.json node scripts/e2e.mjs
# demo: serve app/ statically, e.g.
npx serve app
```

CI (`.github/workflows/build-deploy.yml`) builds on every push,
publishes the generated IDL into `app/idl.json`, and can deploy +
run the full-round E2E on demand.

## Honest limits / roadmap

Devnet only, points not money, one asset (SOL/USD), level always
above start price, bots cranked by whichever client is present.
Next: season leagues, more assets, both-side levels, mainnet rounds
with real stakes once the devnet loop is battle-tested.

AI-assisted build, disclosed. License: MIT.
