//! Sweep or Sleep — the liquidity sweep, as a 90-second PvP market.
//!
//! One Round PDA holds the whole round (8 fixed player slots, 3 of them
//! labelled bots). The round is delegated to a MagicBlock Ephemeral
//! Rollup where calls/flips are gasless, a MagicBlock VRF shock is
//! requested at round start and locked by callback mid-round, and the
//! settled round is committed back to Solana devnet where a season
//! leaderboard is updated. Prices come only from the MagicBlock
//! SOL/USD oracle feed inside the ER — the same feed the demo chart
//! renders — so what players watch is what settles the round.
//!
//! Built by BosBa0 for Solana Blitz v11 (Play the Market).

use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::{commit, delegate, ephemeral, vrf, vrf_callback};
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::ephem::MagicIntentBundleBuilder;
use ephemeral_rollups_sdk::vrf::consts::program_identity_pubkey;
use ephemeral_rollups_sdk::vrf::instructions::{
    create_request_high_priority_scoped_randomness_ix_const, RequestRandomnessParams,
};
use ephemeral_rollups_sdk::vrf::types::SerializableAccountMeta;
use ephemeral_rollups_sdk::vrf::{self};

declare_id!("GU4GZCmoMHiEu61SwZX9muS8ooiASwU9eyR38tjAnBTW");

/// ER validator for devnet-eu. Rounds are pinned to this region so the
/// client endpoint and the delegation target can never drift apart.
pub const EU_VALIDATOR: Pubkey = pubkey!("MEUGGrYPxKk17hCr7wpT6s8dtNokZj5U2L57vjYMS8e");
/// MagicBlock pricing oracle program (owner of the feed accounts).
pub const PRICE_ORACLE_PROGRAM_ID: Pubkey = pubkey!("PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd");
/// SOL/USD feed (Pyth Lazer id "6"), exponent -8.
pub const SOL_USD_FEED: Pubkey = pubkey!("ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu");
/// PriceUpdateV2 layout: 8 disc + 32 write_authority + 1 verification
/// level + 32 feed_id, then price i64 @73, conf u64 @81,
/// exponent i32 @89 (reads +8 on MagicBlock feeds — not the scale),
/// publish_time i64 @93.
const PRICE_OFFSET: usize = 73;
const PUBLISH_TIME_OFFSET: usize = 93;
const MAX_PRICE_AGE_SECS: i64 = 15;

const SEASON: u32 = 1;
const ROUND_DURATION_SECS: i64 = 90;
const CYCLE_SECS: i64 = 100;
const LEVEL_OFFSET_BPS: u64 = 15;
const MAX_PLAYERS: usize = 8;
const MAX_FLIPS: u16 = 20;
const FLIP_COOLDOWN_SECS: i64 = 2;

const STATE_CREATED: u8 = 0;
const STATE_LIVE: u8 = 1;
const STATE_SETTLED: u8 = 2;
const STATE_FINALIZED: u8 = 3;

const CALL_NONE: u8 = 0;
const CALL_SWEEP: u8 = 1;
const CALL_BREAKOUT: u8 = 2;

const OUTCOME_UNDECIDED: u8 = 0;
const OUTCOME_SWEEP: u8 = 1;
const OUTCOME_BREAKOUT: u8 = 2;
const OUTCOME_NO_TOUCH: u8 = 3;

const SHOCK_NONE: u8 = 0;
const SHOCK_PENDING: u8 = 1;
const SHOCK_LOCKED: u8 = 2;
const SHOCK_LEVEL_SHIFT: u8 = 0;
const SHOCK_FAKEOUT_WINDOW: u8 = 1;
const SHOCK_DOUBLE_TIMING: u8 = 2;

const KIND_EMPTY: u8 = 0;
const KIND_HUMAN: u8 = 1;
const KIND_BOT_SNIPER: u8 = 2;
const KIND_BOT_MOMENTUM: u8 = 3;
const KIND_BOT_DIAMOND: u8 = 4;

/// Identity PDA this program signs VRF requests with (compile-time).
const PROGRAM_IDENTITY: Pubkey = program_identity_pubkey(&crate::ID);

#[ephemeral]
#[program]
pub mod sweep_or_sleep {
    use super::*;

    /// One-time arena setup on the base layer.
    pub fn initialize_arena(ctx: Context<InitializeArena>) -> Result<()> {
        let arena = &mut ctx.accounts.arena;
        arena.authority = ctx.accounts.authority.key();
        arena.season = SEASON;
        arena.round_duration_secs = ROUND_DURATION_SECS;
        arena.cycle_secs = CYCLE_SECS;
        arena.level_offset_bps = LEVEL_OFFSET_BPS;
        arena.bump = ctx.bumps.arena;
        Ok(())
    }

    /// Permissionless, idempotent round creation for the current or the
    /// next time bucket (round_id = unix_ts / cycle). Preparing the
    /// next round while the current one settles keeps the demo gapless.
    pub fn create_round(ctx: Context<CreateRound>, round_id: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let bucket = (now / ctx.accounts.arena.cycle_secs) as u64;
        require!(
            round_id == bucket || round_id == bucket + 1,
            SosError::RoundIdOutOfWindow
        );
        let round = &mut ctx.accounts.round;
        if round.round_id == 0 && round.state == STATE_CREATED {
            round.round_id = round_id;
            round.bump = ctx.bumps.round;
        }
        require!(round.round_id == round_id, SosError::RoundMismatch);
        Ok(())
    }

    /// Delegate the round PDA to the EU ER validator.
    pub fn delegate_round(ctx: Context<DelegateRound>, round_id: u64) -> Result<()> {
        let validator = ctx
            .remaining_accounts
            .first()
            .map(|acc| acc.key())
            .unwrap_or(EU_VALIDATOR);
        require_keys_eq!(validator, EU_VALIDATOR, SosError::WrongValidator);
        ctx.accounts.delegate_round(
            &ctx.accounts.payer,
            &[b"round", &round_id.to_le_bytes()],
            DelegateConfig {
                validator: Some(EU_VALIDATOR),
                ..Default::default()
            },
        )?;
        Ok(())
    }

    /// Start the round inside the ER: snapshot the oracle price, lock
    /// the liquidity level, seat the three bots, request the VRF shock.
    pub fn start_round(ctx: Context<StartRound>, round_id: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let price = read_sol_usd(&ctx.accounts.price_feed, now)?;
        let round = &mut ctx.accounts.round;
        require!(round.round_id == round_id, SosError::RoundMismatch);
        require!(round.state == STATE_CREATED, SosError::WrongState);

        round.state = STATE_LIVE;
        round.start_ts = now;
        round.end_ts = now + ROUND_DURATION_SECS;
        round.start_price = price;
        round.level_price = price + price * LEVEL_OFFSET_BPS as i64 / 10_000;
        round.high_price = price;
        round.low_price = price;
        round.shock_state = SHOCK_PENDING;

        // Seat bots. Authorities are deterministic marker pubkeys; bot
        // moves are permissionless and strategy is computed on-chain,
        // so no bot keypair exists anywhere.
        seat_bot(round, KIND_BOT_SNIPER, 0xB1, CALL_SWEEP, now);
        seat_bot(round, KIND_BOT_MOMENTUM, 0xB2, CALL_NONE, now);
        seat_bot(round, KIND_BOT_DIAMOND, 0xB3, CALL_SWEEP, now);

        let round_key = round.key();
        let level_price = round.level_price;
        // Request the shock now; the callback lands as its own ER tx
        // long before the halfway reveal. Queue MUST be the ephemeral
        // queue — the base-layer queue never calls back inside an ER.
        // Mirror the official roll-dice example exactly: caller_seed is
        // the seed repeated over all 32 bytes, oracle_queue comes from
        // the (constraint-pinned) account, and there are NO
        // callback_args — the callback reads round_id from the round
        // account itself. High-priority scoped request, like the
        // official rewards-delegated-vrf example: regular-priority
        // requests inside the ER were never fulfilled (runs #33/#35,
        // Asia and EU, shock still pending after a 180s grace).
        let mut caller_seed = [0u8; 32];
        for chunk in caller_seed.chunks_exact_mut(8) {
            chunk.copy_from_slice(&round_id.to_le_bytes());
        }
        let params = RequestRandomnessParams {
            payer: ctx.accounts.payer.key(),
            oracle_queue: ctx.accounts.oracle_queue.key(),
            callback_program_id: ID,
            callback_discriminator: instruction::CallbackShock::DISCRIMINATOR.to_vec(),
            caller_seed,
            accounts_metas: Some(vec![SerializableAccountMeta {
                pubkey: round_key,
                is_signer: false,
                is_writable: true,
            }]),
            callback_args: None,
            ..Default::default()
        };
        let ix =
            create_request_high_priority_scoped_randomness_ix_const(params, PROGRAM_IDENTITY);
        ctx.accounts
            .invoke_signed_vrf(&ctx.accounts.payer.to_account_info(), &ix)?;
        msg!("round {} live, level {}, VRF shock requested", round_id, level_price);
        Ok(())
    }

    /// Join the round with a first call (idempotent: re-joining with a
    /// different call behaves as a flip).
    pub fn join_and_call(ctx: Context<PlayerAction>, round_id: u64, call: u8) -> Result<()> {
        require_call(call)?;
        let now = Clock::get()?.unix_timestamp;
        let price = read_sol_usd(&ctx.accounts.price_feed, now)?;
        let round = &mut ctx.accounts.round;
        require_live(round, round_id, now)?;
        touch(round, price, now);
        let player_key = ctx.accounts.player.key();
        match find_player(round, &player_key) {
            Some(idx) => apply_flip(round, idx, call, now)?,
            None => {
                let idx = first_empty(round).ok_or(SosError::RoundFull)?;
                let slot = &mut round.players[idx];
                slot.authority = player_key;
                slot.kind = KIND_HUMAN;
                slot.call = call;
                slot.first_call = call;
                slot.first_call_ts = now;
                slot.last_flip_ts = now;
                slot.current_since = now;
                slot.name_seed = name_seed(&player_key);
                round.player_count += 1;
            }
        }
        Ok(())
    }

    /// Flip an existing call. Gasless in the ER; the cost is score.
    pub fn flip(ctx: Context<PlayerAction>, round_id: u64, call: u8) -> Result<()> {
        require_call(call)?;
        let now = Clock::get()?.unix_timestamp;
        let price = read_sol_usd(&ctx.accounts.price_feed, now)?;
        let round = &mut ctx.accounts.round;
        require_live(round, round_id, now)?;
        touch(round, price, now);
        let idx = find_player(round, &ctx.accounts.player.key())
            .ok_or(SosError::PlayerNotInRound)?;
        apply_flip(round, idx, call, now)
    }

    /// Permissionless price crank: keep high/low (and the level tag)
    /// honest even when nobody flips.
    pub fn touch_price(ctx: Context<TouchPrice>, round_id: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let price = read_sol_usd(&ctx.accounts.price_feed, now)?;
        let round = &mut ctx.accounts.round;
        require!(round.round_id == round_id, SosError::RoundMismatch);
        require!(round.state == STATE_LIVE, SosError::WrongState);
        touch(round, price, now);
        Ok(())
    }

    /// Permissionless bot move. Strategy is a pure function of price,
    /// level, shock and time — clients only crank it.
    pub fn bot_move(ctx: Context<TouchPrice>, round_id: u64, slot: u8) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let price = read_sol_usd(&ctx.accounts.price_feed, now)?;
        let round = &mut ctx.accounts.round;
        require_live(round, round_id, now)?;
        touch(round, price, now);
        let idx = slot as usize;
        require!(idx < MAX_PLAYERS, SosError::BadSlot);
        let kind = round.players[idx].kind;
        require!(kind >= KIND_BOT_SNIPER, SosError::BadSlot);
        let level = round.level_price;
        let current = round.players[idx].call;
        let elapsed = now - round.start_ts;
        let desired = match kind {
            // Wick Hunter: sweeps unless price holds well above level.
            KIND_BOT_SNIPER => {
                if round.shock_state == SHOCK_LOCKED
                    && round.shock_type == SHOCK_FAKEOUT_WINDOW
                {
                    CALL_SWEEP
                } else if price > level + level * 10 / 10_000 {
                    CALL_BREAKOUT
                } else {
                    CALL_SWEEP
                }
            }
            // Momentum Max: waits for the tag, rides breakouts, bails
            // when price falls back inside.
            KIND_BOT_MOMENTUM => {
                if current == CALL_NONE {
                    if round.tagged_ts > 0 || elapsed >= 40 {
                        CALL_BREAKOUT
                    } else {
                        CALL_NONE
                    }
                } else if price >= level {
                    CALL_BREAKOUT
                } else if price < level - level * 5 / 10_000 {
                    CALL_SWEEP
                } else {
                    current
                }
            }
            // Diamond Dina: one call, never flips.
            _ => current,
        };
        if desired != CALL_NONE && desired != current {
            if current == CALL_NONE {
                let s = &mut round.players[idx];
                s.call = desired;
                s.first_call = desired;
                s.first_call_ts = now;
                s.last_flip_ts = now;
                s.current_since = now;
            } else if now - round.players[idx].last_flip_ts >= 3 {
                // Bots ignore the human flip cap/cooldown rules beyond
                // a 3s anti-spam gap; score cost still applies.
                accrue(round, idx, now);
                let s = &mut round.players[idx];
                s.call = desired;
                s.flip_count = s.flip_count.saturating_add(1);
                s.last_flip_ts = now;
                s.current_since = now;
            }
        }
        Ok(())
    }

    /// VRF callback — only the VRF program can invoke this (the
    /// #[vrf_callback] macro checks the scoped identity signer; do not
    /// declare that field by hand or the check is skipped).
    pub fn callback_shock(ctx: Context<CallbackShock>, randomness: [u8; 32]) -> Result<()> {
        let round = &mut ctx.accounts.round;
        // No callback_args: the round account is the correlation. A
        // callback for a round that is not awaiting its shock (late,
        // duplicate, or superseded) is a safe no-op.
        if round.round_id == 0 || round.shock_state != SHOCK_PENDING {
            return Ok(());
        }
        let shock_type = vrf::rnd::random_u8_with_range(&randomness, 0, 2);
        let magnitude = 5 + (randomness[1] % 21) as i64; // 5..=25 bps
        let signed = if randomness[2] % 2 == 0 { magnitude } else { -magnitude };
        round.shock_type = shock_type;
        round.shock_magnitude_bps = signed;
        round.shock_randomness = randomness;
        round.shock_state = SHOCK_LOCKED;
        if shock_type == SHOCK_LEVEL_SHIFT {
            round.level_price += round.level_price * signed / 10_000;
            let now = Clock::get()?.unix_timestamp;
            if round.tagged_ts == 0 && round.high_price >= round.level_price {
                round.tagged_ts = now;
            }
        }
        msg!(
            "VRF shock locked: round {} type {} magnitude {}bps",
            round.round_id,
            shock_type,
            signed
        );
        Ok(())
    }

    /// Settle after end_ts from the same feed. A stale feed delays
    /// settlement; past end+30s the round voids instead of settling
    /// on an old price.
    pub fn settle(ctx: Context<TouchPrice>, round_id: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let round = &mut ctx.accounts.round;
        require!(round.round_id == round_id, SosError::RoundMismatch);
        require!(round.state == STATE_LIVE, SosError::WrongState);
        require!(now >= round.end_ts, SosError::RoundNotEnded);

        match read_sol_usd(&ctx.accounts.price_feed, now) {
            Ok(price) => {
                touch(round, price, now);
                round.final_price = price;
                let buffer_bps: i64 = if round.shock_state == SHOCK_LOCKED
                    && round.shock_type == SHOCK_FAKEOUT_WINDOW
                {
                    8
                } else {
                    3
                };
                let buffer = round.level_price * buffer_bps / 10_000;
                round.outcome = if round.high_price < round.level_price {
                    OUTCOME_NO_TOUCH
                } else if price >= round.level_price {
                    OUTCOME_BREAKOUT
                } else if price < round.level_price - buffer {
                    OUTCOME_SWEEP
                } else {
                    OUTCOME_SWEEP // tagged but failed to hold above: sweep
                };
            }
            Err(e) => {
                if now <= round.end_ts + 30 {
                    return Err(e);
                }
                round.voided = 1;
                round.outcome = OUTCOME_NO_TOUCH;
            }
        }

        let end = round.end_ts;
        for idx in 0..MAX_PLAYERS {
            if round.players[idx].kind == KIND_EMPTY {
                continue;
            }
            accrue(round, idx, end);
            round.players[idx].score = score_slot(round, idx);
        }
        round.state = STATE_SETTLED;
        msg!("round {} settled outcome {} voided {}", round_id, round.outcome, round.voided);
        Ok(())
    }

    /// Checkpoint-commit the round state to the base layer while it
    /// stays delegated (proof the ER state is real).
    pub fn commit_round(ctx: Context<CommitRound>, round_id: u64) -> Result<()> {
        require!(ctx.accounts.round.round_id == round_id, SosError::RoundMismatch);
        ctx.accounts.round.exit(&crate::ID)?;
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit(&[ctx.accounts.round.to_account_info()])
        .build_and_invoke()?;
        Ok(())
    }

    /// Commit the settled round and return ownership to the program
    /// on the base layer.
    pub fn commit_and_undelegate_round(
        ctx: Context<CommitRound>,
        round_id: u64,
    ) -> Result<()> {
        require!(ctx.accounts.round.round_id == round_id, SosError::RoundMismatch);
        require!(
            ctx.accounts.round.state == STATE_SETTLED,
            SosError::WrongState
        );
        ctx.accounts.round.exit(&crate::ID)?;
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit_and_undelegate(&[ctx.accounts.round.to_account_info()])
        .build_and_invoke()?;
        Ok(())
    }

    /// Base layer, after undelegation: fold human scores into the
    /// season leaderboard. Idempotent.
    pub fn finalize_round(ctx: Context<FinalizeRound>, round_id: u64) -> Result<()> {
        let round = &mut ctx.accounts.round;
        require!(round.round_id == round_id, SosError::RoundMismatch);
        if round.state == STATE_FINALIZED {
            return Ok(());
        }
        require!(round.state == STATE_SETTLED, SosError::WrongState);
        let board = &mut ctx.accounts.leaderboard;
        if board.season == 0 {
            board.season = SEASON;
            board.bump = ctx.bumps.leaderboard;
        }
        if round.voided == 0 {
            board.rounds_finalized += 1;
            // Round winner among humans (for the wins column).
            let mut best: i64 = -1;
            let mut winner: Option<Pubkey> = None;
            for slot in round.players.iter() {
                if slot.kind == KIND_HUMAN && slot.score > best {
                    best = slot.score;
                    winner = Some(slot.authority);
                }
            }
            let humans: Vec<(Pubkey, i64)> = round
                .players
                .iter()
                .filter(|s| s.kind == KIND_HUMAN)
                .map(|s| (s.authority, s.score))
                .collect();
            for (authority, score) in humans {
                upsert_entry(board, authority, score, winner == Some(authority));
            }
        }
        round.state = STATE_FINALIZED;
        Ok(())
    }
}

// ---------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------

fn require_call(call: u8) -> Result<()> {
    require!(call == CALL_SWEEP || call == CALL_BREAKOUT, SosError::BadCall);
    Ok(())
}

fn require_live(round: &Round, round_id: u64, now: i64) -> Result<()> {
    require!(round.round_id == round_id, SosError::RoundMismatch);
    require!(round.state == STATE_LIVE, SosError::WrongState);
    require!(now < round.end_ts, SosError::RoundEnded);
    Ok(())
}

fn touch(round: &mut Round, price: i64, now: i64) {
    if price > round.high_price {
        round.high_price = price;
    }
    if price < round.low_price || round.low_price == 0 {
        round.low_price = price;
    }
    if round.tagged_ts == 0 && round.high_price >= round.level_price {
        round.tagged_ts = now;
    }
}

fn find_player(round: &Round, key: &Pubkey) -> Option<usize> {
    round
        .players
        .iter()
        .position(|s| s.kind != KIND_EMPTY && s.authority == *key)
}

fn first_empty(round: &Round) -> Option<usize> {
    round.players.iter().position(|s| s.kind == KIND_EMPTY)
}

fn seat_bot(round: &mut Round, kind: u8, marker: u8, call: u8, now: i64) {
    if let Some(idx) = first_empty(round) {
        let authority = Pubkey::new_from_array([marker; 32]);
        let slot = &mut round.players[idx];
        slot.authority = authority;
        slot.kind = kind;
        slot.call = call;
        slot.first_call = call;
        slot.first_call_ts = if call == CALL_NONE { 0 } else { now };
        slot.last_flip_ts = now;
        slot.current_since = now;
        slot.name_seed = marker as u32;
        round.player_count += 1;
    }
}

/// Accrue held seconds for the slot's current call up to `until`
/// (clamped to the round end).
fn accrue(round: &mut Round, idx: usize, until: i64) {
    let slot = &mut round.players[idx];
    if slot.call == CALL_NONE || slot.current_since == 0 {
        return;
    }
    let until = until.min(round.end_ts);
    let held = (until - slot.current_since).max(0);
    match slot.call {
        CALL_SWEEP => slot.held_sweep_secs += held,
        CALL_BREAKOUT => slot.held_breakout_secs += held,
        _ => {}
    }
    slot.current_since = until;
}

fn apply_flip(round: &mut Round, idx: usize, call: u8, now: i64) -> Result<()> {
    if round.players[idx].call == call {
        return Ok(()); // same call: no-op, no flip cost
    }
    require!(
        now - round.players[idx].last_flip_ts >= FLIP_COOLDOWN_SECS,
        SosError::FlipCooldown
    );
    require!(round.players[idx].flip_count < MAX_FLIPS, SosError::FlipLimit);
    accrue(round, idx, now);
    let slot = &mut round.players[idx];
    slot.call = call;
    slot.flip_count += 1;
    slot.last_flip_ts = now;
    slot.current_since = now;
    Ok(())
}

/// Score = correct ? base + held_correct*10 + timing : 0, minus
/// 15/flip, floored at 0. NoTouch pays SWEEP a smaller base.
fn score_slot(round: &Round, idx: usize) -> i64 {
    if round.voided == 1 {
        return 0;
    }
    let slot = &round.players[idx];
    let correct_call = match round.outcome {
        OUTCOME_BREAKOUT => CALL_BREAKOUT,
        _ => CALL_SWEEP, // Sweep and NoTouch both reward the sweep call
    };
    if slot.call != correct_call {
        return 0;
    }
    let base: i64 = if round.outcome == OUTCOME_NO_TOUCH { 400 } else { 1000 };
    let held = if correct_call == CALL_SWEEP {
        slot.held_sweep_secs
    } else {
        slot.held_breakout_secs
    }
    .min(ROUND_DURATION_SECS);
    let early = slot.first_call == correct_call
        && (round.tagged_ts == 0 || slot.first_call_ts < round.tagged_ts);
    let mut timing: i64 = if early { 300 } else { 100 };
    if round.shock_state == SHOCK_LOCKED && round.shock_type == SHOCK_DOUBLE_TIMING {
        timing *= 2;
    }
    (base + held * 10 + timing - slot.flip_count as i64 * 15).max(0)
}

fn upsert_entry(board: &mut Leaderboard, authority: Pubkey, score: i64, won: bool) {
    for entry in board.entries.iter_mut() {
        if entry.authority == authority && entry.rounds > 0 {
            entry.total_score += score;
            entry.rounds += 1;
            if won {
                entry.wins += 1;
            }
            return;
        }
    }
    for entry in board.entries.iter_mut() {
        if entry.rounds == 0 {
            entry.authority = authority;
            entry.total_score = score;
            entry.rounds = 1;
            entry.wins = if won { 1 } else { 0 };
            return;
        }
    }
    // Board full: replace the lowest entry if this score beats it.
    if let Some(lowest) = board.entries.iter_mut().min_by_key(|e| e.total_score) {
        if score > lowest.total_score {
            lowest.authority = authority;
            lowest.total_score = score;
            lowest.rounds = 1;
            lowest.wins = if won { 1 } else { 0 };
        }
    }
}

fn name_seed(key: &Pubkey) -> u32 {
    let b = key.to_bytes();
    u32::from_le_bytes([b[0], b[1], b[2], b[3]])
}

/// Read SOL/USD from the MagicBlock oracle feed. Manual decode: the
/// account is PriceUpdateV2-shaped but owned by the pricing oracle,
/// so Anchor's typed account check would reject it (error 3007).
/// Key + owner are pinned here and freshness is enforced.
fn read_sol_usd(feed: &AccountInfo, now: i64) -> Result<i64> {
    require_keys_eq!(*feed.key, SOL_USD_FEED, SosError::WrongFeed);
    require_keys_eq!(*feed.owner, PRICE_ORACLE_PROGRAM_ID, SosError::WrongFeed);
    let data = feed.try_borrow_data()?;
    require!(data.len() >= PUBLISH_TIME_OFFSET + 8, SosError::WrongFeed);
    let price = i64::from_le_bytes(
        data[PRICE_OFFSET..PRICE_OFFSET + 8]
            .try_into()
            .map_err(|_| SosError::WrongFeed)?,
    );
    let publish_time = i64::from_le_bytes(
        data[PUBLISH_TIME_OFFSET..PUBLISH_TIME_OFFSET + 8]
            .try_into()
            .map_err(|_| SosError::WrongFeed)?,
    );
    require!(price > 0, SosError::InvalidPrice);
    require!(
        now - publish_time <= MAX_PRICE_AGE_SECS && publish_time - now <= MAX_PRICE_AGE_SECS,
        SosError::StalePrice
    );
    Ok(price)
}

// ---------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------

#[account]
pub struct Arena {
    pub authority: Pubkey,
    pub season: u32,
    pub round_duration_secs: i64,
    pub cycle_secs: i64,
    pub level_offset_bps: u64,
    pub bump: u8,
}
impl Arena {
    pub const SPACE: usize = 8 + 32 + 4 + 8 + 8 + 8 + 1;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default)]
pub struct PlayerSlot {
    pub authority: Pubkey,
    pub kind: u8,
    pub call: u8,
    pub first_call: u8,
    pub first_call_ts: i64,
    pub last_flip_ts: i64,
    pub current_since: i64,
    pub flip_count: u16,
    pub held_sweep_secs: i64,
    pub held_breakout_secs: i64,
    pub score: i64,
    pub name_seed: u32,
}

#[account]
pub struct Round {
    pub round_id: u64,
    pub state: u8,
    pub start_ts: i64,
    pub end_ts: i64,
    pub start_price: i64,
    pub level_price: i64,
    pub high_price: i64,
    pub low_price: i64,
    pub final_price: i64,
    pub outcome: u8,
    pub shock_state: u8,
    pub shock_type: u8,
    pub shock_magnitude_bps: i64,
    pub shock_randomness: [u8; 32],
    pub player_count: u8,
    pub players: [PlayerSlot; MAX_PLAYERS],
    pub bump: u8,
    pub voided: u8,
    pub tagged_ts: i64,
}
impl Round {
    // 8 disc + 109 header + 8*89 slots + 1 bump + 1 voided + 8 tagged
    pub const SPACE: usize = 8 + 109 + MAX_PLAYERS * 89 + 10;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default)]
pub struct LeaderEntry {
    pub authority: Pubkey,
    pub total_score: i64,
    pub wins: u32,
    pub rounds: u32,
}

#[account]
pub struct Leaderboard {
    pub season: u32,
    pub rounds_finalized: u64,
    pub entries: [LeaderEntry; 10],
    pub bump: u8,
}
impl Leaderboard {
    pub const SPACE: usize = 8 + 4 + 8 + 10 * 48 + 1;
}

// ---------------------------------------------------------------------
// Contexts
// ---------------------------------------------------------------------

#[derive(Accounts)]
pub struct InitializeArena<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(init, payer = authority, space = Arena::SPACE, seeds = [b"arena".as_ref()], bump)]
    pub arena: Account<'info, Arena>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(round_id: u64)]
pub struct CreateRound<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"arena".as_ref()], bump = arena.bump)]
    pub arena: Account<'info, Arena>,
    #[account(
        init_if_needed,
        payer = payer,
        space = Round::SPACE,
        seeds = [b"round".as_ref(), round_id.to_le_bytes().as_ref()],
        bump
    )]
    pub round: Account<'info, Round>,
    pub system_program: Program<'info, System>,
}

#[delegate]
#[derive(Accounts)]
#[instruction(round_id: u64)]
pub struct DelegateRound<'info> {
    pub payer: Signer<'info>,
    /// CHECK: round PDA being delegated; seeds pin the address.
    #[account(mut, del, seeds = [b"round".as_ref(), round_id.to_le_bytes().as_ref()], bump)]
    pub round: UncheckedAccount<'info>,
}

#[vrf]
#[derive(Accounts)]
#[instruction(round_id: u64)]
pub struct StartRound<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [b"round".as_ref(), round_id.to_le_bytes().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
    /// CHECK: validated against pinned feed key + oracle owner in code.
    pub price_feed: UncheckedAccount<'info>,
    /// CHECK: must be the ephemeral VRF queue (requests inside an ER).
    #[account(mut, constraint = oracle_queue.key() == vrf::consts::DEFAULT_EPHEMERAL_QUEUE)]
    pub oracle_queue: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(round_id: u64)]
pub struct PlayerAction<'info> {
    pub payer: Signer<'info>,
    pub player: Signer<'info>,
    #[account(mut, seeds = [b"round".as_ref(), round_id.to_le_bytes().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
    /// CHECK: validated in code.
    pub price_feed: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(round_id: u64)]
pub struct TouchPrice<'info> {
    pub payer: Signer<'info>,
    #[account(mut, seeds = [b"round".as_ref(), round_id.to_le_bytes().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
    /// CHECK: validated in code.
    pub price_feed: UncheckedAccount<'info>,
}

#[vrf_callback]
#[derive(Accounts)]
pub struct CallbackShock<'info> {
    #[account(mut)]
    pub round: Account<'info, Round>,
}

#[commit]
#[derive(Accounts)]
#[instruction(round_id: u64)]
pub struct CommitRound<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [b"round".as_ref(), round_id.to_le_bytes().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
}

#[derive(Accounts)]
#[instruction(round_id: u64)]
pub struct FinalizeRound<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"arena".as_ref()], bump = arena.bump)]
    pub arena: Account<'info, Arena>,
    #[account(mut, seeds = [b"round".as_ref(), round_id.to_le_bytes().as_ref()], bump = round.bump)]
    pub round: Account<'info, Round>,
    #[account(
        init_if_needed,
        payer = payer,
        space = Leaderboard::SPACE,
        seeds = [b"leaderboard".as_ref(), SEASON.to_le_bytes().as_ref()],
        bump
    )]
    pub leaderboard: Account<'info, Leaderboard>,
    pub system_program: Program<'info, System>,
}

#[error_code]
pub enum SosError {
    #[msg("round id outside the current/next bucket")]
    RoundIdOutOfWindow,
    #[msg("round id does not match the account")]
    RoundMismatch,
    #[msg("wrong round state for this instruction")]
    WrongState,
    #[msg("validator must be the devnet-eu ER validator")]
    WrongValidator,
    #[msg("call must be 1 (SWEEP) or 2 (BREAKOUT)")]
    BadCall,
    #[msg("round is full")]
    RoundFull,
    #[msg("player has not joined this round")]
    PlayerNotInRound,
    #[msg("flip cooldown (2s) not elapsed")]
    FlipCooldown,
    #[msg("flip limit reached - conviction time")]
    FlipLimit,
    #[msg("round already ended")]
    RoundEnded,
    #[msg("round has not ended yet")]
    RoundNotEnded,
    #[msg("bad bot slot")]
    BadSlot,
    #[msg("unexpected price feed account")]
    WrongFeed,
    #[msg("oracle price must be positive")]
    InvalidPrice,
    #[msg("oracle price is stale")]
    StalePrice,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn round_with(outcome: u8, shock_type: u8) -> Round {
        Round {
            round_id: 1,
            state: STATE_SETTLED,
            start_ts: 0,
            end_ts: 90,
            start_price: 100,
            level_price: 110,
            high_price: 115,
            low_price: 95,
            final_price: 105,
            outcome,
            shock_state: SHOCK_LOCKED,
            shock_type,
            shock_magnitude_bps: 10,
            shock_randomness: [7; 32],
            player_count: 1,
            players: [PlayerSlot::default(); MAX_PLAYERS],
            bump: 255,
            voided: 0,
            tagged_ts: 50,
        }
    }

    #[test]
    fn early_sweep_holder_scores_highest() {
        let mut r = round_with(OUTCOME_SWEEP, SHOCK_LEVEL_SHIFT);
        r.players[0].kind = KIND_HUMAN;
        r.players[0].call = CALL_SWEEP;
        r.players[0].first_call = CALL_SWEEP;
        r.players[0].first_call_ts = 5;
        r.players[0].held_sweep_secs = 85;
        // 1000 + 850 + 300 = 2150
        assert_eq!(score_slot(&r, 0), 2150);
    }

    #[test]
    fn wrong_side_scores_zero_and_flips_cost() {
        let mut r = round_with(OUTCOME_BREAKOUT, SHOCK_DOUBLE_TIMING);
        r.players[0].kind = KIND_HUMAN;
        r.players[0].call = CALL_BREAKOUT;
        r.players[0].first_call = CALL_SWEEP;
        r.players[0].first_call_ts = 5;
        r.players[0].held_breakout_secs = 30;
        r.players[0].flip_count = 4;
        // late timing 100*2 + 1000 + 300 - 60 = 1440
        assert_eq!(score_slot(&r, 0), 1440);
        r.players[0].call = CALL_SWEEP;
        assert_eq!(score_slot(&r, 0), 0);
    }

    #[test]
    fn no_touch_pays_sweep_small_base() {
        let mut r = round_with(OUTCOME_NO_TOUCH, SHOCK_LEVEL_SHIFT);
        r.tagged_ts = 0;
        r.players[0].kind = KIND_HUMAN;
        r.players[0].call = CALL_SWEEP;
        r.players[0].first_call = CALL_SWEEP;
        r.players[0].first_call_ts = 10;
        r.players[0].held_sweep_secs = 80;
        // 400 + 800 + 300 = 1500
        assert_eq!(score_slot(&r, 0), 1500);
    }
}
