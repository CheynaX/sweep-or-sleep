# Sweep or Sleep

**Call the sweep. Or sleep on it.**

90 seconds. One liquidity level. Flip gasless. Survive the shock.

Built by **BosBa0** for Solana Blitz v11 — Play the Market (MagicBlock).

> Every trader knows the sweep: price pokes through a liquidity level,
> stops hunt, and snaps back — or it breaks through and runs. Sweep or
> Sleep turns that moment into a 90-second PvP market on Solana.

Demo: https://cheynax.github.io/sweep-or-sleep/ · Video: https://cheynax.github.io/sweep-or-sleep/video.html ·
Program (devnet): [`GU4GZCmoMHiEu61SwZX9muS8ooiASwU9eyR38tjAnBTW`](https://explorer.solana.com/address/GU4GZCmoMHiEu61SwZX9muS8ooiASwU9eyR38tjAnBTW?cluster=devnet)

## Play in 10 seconds

1. Open the demo — the SOL/USD chart is live, no login, no wallet.
2. Click **SWEEP** (price pokes through the level and snaps back) or
   **BREAKOUT** (price breaks through and keeps going). That one click
   opens the round on-chain (create + delegate + start) and joins your
   side; if a round is already live, it joins that round directly.
3. Flip anytime — flips are gasless on the Ephemeral Rollup. Survive
   the VRF shock.
4. Sharpest timing wins the round; settlement commits back to devnet.

No login, no faucet, no wallet popups. A burner keypair is generated
in your browser; a labelled devnet sponsor pays base-layer fees.

## How a round works

Rounds run on a 100-second cycle (90s live + settle window),
`round_id = unix_ts / 100`, permissionless end to end — the first
visitor's browser creates, delegates and starts the round; anyone can
crank bots, price touches, settlement and finalization.

```
create_round (base) -> delegate_round -> ER (devnet-eu)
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
| Ephemeral Rollup delegation | One Round PDA delegated to devnet-eu; all round state (8 player slots) lives in the ER | delegate tx in proof table below |
| Gasless flips | join/flip/bot/touch execute in the ER, signed locally by burner + sponsor, zero popups | flip tx + latency in proof table below |
| VRF | Shock requested in `start_round` via `DEFAULT_EPHEMERAL_QUEUE`, locked in `callback_shock` (`#[vrf_callback]` scoped identity) | shock randomness + callback observed in proof below; E2E hard-fails if it never locks |
| Commit / undelegate | Settled round committed back to devnet, ownership returns to the program | commit tx in proof table below |
| Oracle feed in ER | SOL/USD feed read on-chain for snapshot/extremes/settlement; chart reads the same account | feed `ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu` |

Versions pinned on purpose: Anchor 1.0.2, Solana 3.1.9, Rust 1.89,
`ephemeral-rollups-sdk =0.18.1` (features `anchor`, `vrf`) — the
validator-1.1.1 line that matches the public devnet-eu endpoints.
Unpinned resolves to 0.20.x (validator 2.0 only) and breaks.


## Proof — one full round, on-chain (run #37, E2E green)

Program [`GU4GZCmoMHiEu61SwZX9muS8ooiASwU9eyR38tjAnBTW`](https://explorer.solana.com/address/GU4GZCmoMHiEu61SwZX9muS8ooiASwU9eyR38tjAnBTW?cluster=devnet) ·
round #17974137 · round PDA `5SWmCvqm7DNn5a2eDUK43s6vBnUFhe1ChTDJn23setn` ·
machine-readable: [`app/proof.json`](app/proof.json)

| Step | Tx | Signature |
|---|---|---|
| Delegate Round PDA → ER (devnet-eu) | [3WYn6nTS…](https://explorer.solana.com/tx/3WYn6nTS1LYik1q7RUPp8GQFJKxf2wdhw5uVFohYrfGPtPc2ByoqMZMFswyCGMhZ77Mo6V89WH2Lwq5TQh8ZLmt?cluster=devnet) | `3WYn6nTS1LYik1q7RUPp8GQFJKxf2wdhw5uVFohYrfGPtPc2ByoqMZMFswyCGMhZ77Mo6V89WH2Lwq5TQh8ZLmt` |
| Start round + VRF shock request (ER) | `4izQZ1RB…` (ER) | `4izQZ1RBCDjrWKsSYYsS3NDfZFhmvDYnPqLGLDFuY6jrnsZ1JyyBwxZtpw7tV2dRHV5n8ML1q7J8LzyX9iB35Npu` |
| Join + call (ER, gasless) | `zrBNeD17…` (ER) | `zrBNeD17ZkumZmPV9SxxbgHgafupWEYjjTgjQUZV3fYBGhENDdr5ENdUpDsVMmTXmD4sVVxknhFeWW2vsbwxtow` |
| Flip position (ER, gasless) | `446whDqU…` (ER) | `446whDqU9CW4qRM24NwyTHKpR8wSpvxXQHBBYjZbevRciirWZm7vT4Xxy76GC5TRWsZoDL1j1Yr9s4QJ78wx7o45` |
| Settle (ER, same oracle feed) | `2X1ZqHEf…` (ER) | `2X1ZqHEfHH3MdnnCeYReUByTgEgPVzt9mk36o1Gb2F19wuuy6QEyit9Y14g2h3PWbCc2QMcYwgr9jDbiBCvwbQhg` |
| Commit + undelegate → devnet | `3sFVMj6S…` (ER) | `3sFVMj6S6rdvLxjxR6WdiinLugmbDwzL2FQzwYrHqJG11sT7r3TnrCcuZ54ShLyT1pZSVUmKmUfZPKizKjP8PbYZ` |
| Finalize + leaderboard (devnet) | [67jAfXQw…](https://explorer.solana.com/tx/67jAfXQwXmMfBZEU6TDj3Aboanacb2jQnJJRC3TMiAyv6kGSEqYZbzKeWmYxK48CqRScUJn44UmcEqeT3GFejPGc?cluster=devnet) | `67jAfXQwXmMfBZEU6TDj3Aboanacb2jQnJJRC3TMiAyv6kGSEqYZbzKeWmYxK48CqRScUJn44UmcEqeT3GFejPGc` |

**VRF shock locked by callback** (`vrfCallbackObserved: true`):
type 1, magnitude 15 bps,
randomness `d334b4df0042a7d943523699db2895ed33d4610dceca0eaf9ce036cd1c813055` — requested in `start_round`
from the ephemeral VRF queue, locked on-chain in `callback_shock`.
Join latency 327 ms, flip latency 577 ms (measured in E2E).
Outcome 3 (SLEEP / NoTouch — the level was never tagged that round),
final price 5519228557 (oracle feed units),
leaderboard rounds finalized: 1.
ER signatures execute on the devnet-eu Ephemeral Rollup; devnet
signatures link to Solana Explorer. The E2E gate hard-fails if the
VRF callback never locks — this round passed it.

## Architecture

- `programs/sweep-or-sleep` — Anchor program. Accounts: `Arena` PDA,
  `Round` PDA per bucket (fixed `[PlayerSlot; 8]`, no Vec/String in
  the delegated account), `Leaderboard` PDA on the base layer.
- `app/` — static demo (vanilla JS + Anchor via CDN, IDL loaded at
  runtime). Two connections: devnet base + devnet-eu ER; reads the
  round from whichever layer currently owns it.
- `scripts/e2e.mjs` — full-round devnet gate test; prints every
  signature and writes `proof.json`.
- Trust boundaries: settlement price comes only from the pinned
  oracle feed account (key + owner checked, freshness enforced,
  manual PriceUpdateV2-shaped decode). The demo sponsor key in
  `app/config.js` is a devnet-only, public-by-design, disposable fee
  payer (anyone can read it; it is refilled for judging and must never
  hold mainnet funds) — never a prize/main wallet. Points, not money; no custody, no SPL.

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
