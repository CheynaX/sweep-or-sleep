# Submission kit — Sweep or Sleep (Solana Blitz v11)

Submit at build.magicblock.app (event 18, stage blitz), login Telegram
username **BosBa0**. Target submit 21 Dec, deadline 22 Dec 17:00 WIB.
Proof filled from app/proof.json (run #37, E2E green, VRF locked).

## Title
Sweep or Sleep — the liquidity sweep, as a 90-second PvP market

## Tagline
Call the sweep. Or sleep on it.

## Description (~150 words)

Every trader knows the sweep: price pokes through a liquidity level,
stops hunt, and snaps back — or it breaks through and runs. Sweep or
Sleep turns that moment into a 90-second PvP market on Solana.

Each round locks a liquidity level on SOL/USD. Players call SWEEP
(it reverses) or BREAKOUT (it runs) and flip positions gaslessly on a
MagicBlock Ephemeral Rollup as price attacks the level — flips are
free, but each one costs score, so timing is the skill. A shock
chosen by MagicBlock VRF (level shift, fakeout window, or double
timing) rewrites the round; nobody, including us, can pick it. Three
labelled bots keep every round alive, scores reward early conviction
over late panic, and the leaderboard commits to Solana devnet. Every
delegate, join, flip, and commit step is linked in the UI proof strip,
and the VRF shock randomness is shown on-chain in the round account. Proof,
not promises. Built by BosBa0 for Play the Market.

## Links
- Demo: https://cheynax.github.io/sweep-or-sleep/
- Repo: https://github.com/CheynaX/sweep-or-sleep
- Video: https://cheynax.github.io/sweep-or-sleep/video.html
- Program (devnet): https://explorer.solana.com/address/GU4GZCmoMHiEu61SwZX9muS8ooiASwU9eyR38tjAnBTW?cluster=devnet
- Proof txs (round #17974137, full signatures in app/proof.json):
  - Delegate Round PDA → ER (devnet-eu): [3WYn6nTS…](https://explorer.solana.com/tx/3WYn6nTS1LYik1q7RUPp8GQFJKxf2wdhw5uVFohYrfGPtPc2ByoqMZMFswyCGMhZ77Mo6V89WH2Lwq5TQh8ZLmt?cluster=devnet) `3WYn6nTS1LYik1q7RUPp8GQFJKxf2wdhw5uVFohYrfGPtPc2ByoqMZMFswyCGMhZ77Mo6V89WH2Lwq5TQh8ZLmt`
  - Start round + VRF shock request (ER): `4izQZ1RB…` (ER) `4izQZ1RBCDjrWKsSYYsS3NDfZFhmvDYnPqLGLDFuY6jrnsZ1JyyBwxZtpw7tV2dRHV5n8ML1q7J8LzyX9iB35Npu`
  - Join + call (ER, gasless): `zrBNeD17…` (ER) `zrBNeD17ZkumZmPV9SxxbgHgafupWEYjjTgjQUZV3fYBGhENDdr5ENdUpDsVMmTXmD4sVVxknhFeWW2vsbwxtow`
  - Flip position (ER, gasless): `446whDqU…` (ER) `446whDqU9CW4qRM24NwyTHKpR8wSpvxXQHBBYjZbevRciirWZm7vT4Xxy76GC5TRWsZoDL1j1Yr9s4QJ78wx7o45`
  - Settle (ER, same oracle feed): `2X1ZqHEf…` (ER) `2X1ZqHEfHH3MdnnCeYReUByTgEgPVzt9mk36o1Gb2F19wuuy6QEyit9Y14g2h3PWbCc2QMcYwgr9jDbiBCvwbQhg`
  - Commit + undelegate → devnet: `3sFVMj6S…` (ER) `3sFVMj6S6rdvLxjxR6WdiinLugmbDwzL2FQzwYrHqJG11sT7r3TnrCcuZ54ShLyT1pZSVUmKmUfZPKizKjP8PbYZ`
  - Finalize + leaderboard (devnet): [67jAfXQw…](https://explorer.solana.com/tx/67jAfXQwXmMfBZEU6TDj3Aboanacb2jQnJJRC3TMiAyv6kGSEqYZbzKeWmYxK48CqRScUJn44UmcEqeT3GFejPGc?cluster=devnet) `67jAfXQwXmMfBZEU6TDj3Aboanacb2jQnJJRC3TMiAyv6kGSEqYZbzKeWmYxK48CqRScUJn44UmcEqeT3GFejPGc`
  - VRF shock locked: type 1, 15 bps, randomness `d334b4df0042a7d943523699db2895ed33d4610dceca0eaf9ce036cd1c813055`

## What's next (one line)
Season leagues, more assets, and mainnet rounds with real stakes once
the devnet loop is battle-tested.

## Builder
BosBa0 · Play the Market · prize wallet filled at submit time only.
