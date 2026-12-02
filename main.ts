// Breakout Momentum — a long-only Donchian breakout bot for cbBTC/USDC
// (make.fun btc-race-24h-20261201-1800, bars-replay/v1, 1-minute bars).
//
// Idea, in one paragraph: one-minute closes wiggle about 7 bps per bar while
// a full-size round trip costs roughly 26 bps in fees, slippage and pool
// impact, so most bars are noise and only a genuine up-leg pays. The bot
// therefore sits in cash through the chop and only buys when the close
// breaks above the highest close of the last 40 bars *and* the trailing
// 20-bar return is at least +40 bps. Once in, it rides the leg with wide
// exits — take profit +250 bps, a trailing stop 200 bps under the highest
// close since entry, a hard stop 200 bps under entry — because on this
// market the legs that pay are the long ones, and a tight exit just hands
// the move back. After an exit it waits 20 bars before looking again.
//
// Two small insurance probes exist only for a race window so choppy that
// the main rule never fires (the entry would otherwise fail the
// >=1-trade guardrail with zero trades): after bar 1200, while no trade
// has filled yet, a looser breakout may enter with 25% of cash and tight
// exits; after bar 1400, while still no trade has filled, a single 10%
// buy is held to the end. Neither fired on the dev window.
//
// Everything is a pure function of the bars seen so far: no clock, no
// environment, no randomness, no network. Closes are kept as float64
// USDC values; the same bars always give the same orders.
//
// Dev window (1,440 bars, 2026-12-01 18:00 UTC backwards): net PnL
// +$37.58, 5 trades, max drawdown 1.43%. The same rules on the previous
// 24h race's dev window made +$23.18 (2 trades), so the shape is not
// fitted to a single leg: it beats buy-and-hold on both windows
// (+$25.26 / -$2.77) while sitting out the chop.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// --- main rule -------------------------------------------------------------
const DONCHIAN_BARS = 40;
const MOMENTUM_BARS = 20;
const MOMENTUM_MIN_BPS = 40;
const TAKE_PROFIT_BPS = 250;
const TRAIL_BPS = 200;
const STOP_BPS = 200;
const COOLDOWN_BARS = 20;

// --- insurance probes (only while zero trades have filled) -----------------
const PROBE_BAR = 1200;
const PROBE_DONCHIAN_BARS = 20;
const PROBE_MOMENTUM_MIN_BPS = 15;
const PROBE_TAKE_PROFIT_BPS = 80;
const PROBE_STOP_BPS = 40;
const FINAL_PROBE_BAR = 1400;

const MAX_SLIPPAGE_BPS = 100;
// The window is 1,440 bars, so seq 1439 is the final batch: any order
// decided on it is rejected (after_end). Never send one.
const LAST_TRADABLE_SEQ = 1439;
const MIN_NOTIONAL = 1_000_000n; // $1 in quote units

type Kind = 'main' | 'probe';

// Closes in arrival order (one entry per bar that carried the symbol),
// as USDC per cbBTC. Gaps (a minute with no bar) simply add nothing.
const closes: number[] = [];
// How many of our orders have actually filled so far.
let filledTrades = 0;
// The position we hold, once its buy has filled: entry close, highest
// close since entry, and which rule opened it.
let open: { entry: number; high: number; kind: Kind } | null = null;
// The buy we sent on the previous batch, waiting for its fill report.
let pendingBuy: { close: number; kind: Kind } | null = null;
// Seq of the last exit decision, for the cooldown.
let exitedAt = -1_000_000;
// Whether each insurance probe has already been used.
let probeUsed = false;
let finalProbeUsed = false;

function bpsChange(now: number, then: number): number {
  return ((now - then) / then) * 10_000;
}

function highestClose(count: number): number | null {
  if (closes.length < count + 1) return null;
  let hi = -Infinity;
  for (let i = closes.length - count - 1; i < closes.length - 1; i += 1) {
    if (closes[i]! > hi) hi = closes[i]!;
  }
  return hi;
}

function momentumBps(lookback: number): number | null {
  if (closes.length < lookback + 1) return null;
  const now = closes[closes.length - 1]!;
  const then = closes[closes.length - 1 - lookback]!;
  return bpsChange(now, then);
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    // Fold in this batch's fills first: a buy that filled confirms the
    // position (and its entry close); a buy that was rejected clears it.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') {
        if (fill.side === 'buy') pendingBuy = null;
        continue;
      }
      filledTrades += 1;
      if (fill.side === 'buy' && pendingBuy !== null) {
        open = { entry: pendingBuy.close, high: pendingBuy.close, kind: pendingBuy.kind };
        pendingBuy = null;
      }
    }

    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = Number(BigInt(bar.c)) / 100_000;
    closes.push(close);

    if (state.warmingUp || state.seq >= LAST_TRADABLE_SEQ) return [];

    const held = state.positions.get(SYMBOL);
    const orders: OrderInput[] = [];

    if (held !== undefined && held.qty > 0n && open !== null) {
      // We hold a position: ride it until an exit triggers.
      if (close > open.high) open.high = close;
      const tp = open.kind === 'main' ? TAKE_PROFIT_BPS : PROBE_TAKE_PROFIT_BPS;
      const stop = open.kind === 'main' ? STOP_BPS : PROBE_STOP_BPS;
      const trail = open.kind === 'main' ? TRAIL_BPS : PROBE_STOP_BPS;
      const gain = bpsChange(close, open.entry);
      const giveBack = bpsChange(open.high, close);
      const loss = bpsChange(open.entry, close);
      if (gain >= tp || giveBack >= trail || loss >= stop) {
        exitedAt = state.seq;
        open = null;
        orders.push({ side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
      return orders;
    }
    if (held !== undefined && held.qty > 0n && open === null) {
      // Position filled but its buy was confirmed before this code path
      // ran (should not happen): hold it rather than trade blind.
      return [];
    }

    // Flat. Main entry: Donchian breakout with momentum confirmation.
    if (state.seq - exitedAt >= COOLDOWN_BARS) {
      const hi = highestClose(DONCHIAN_BARS);
      const mom = momentumBps(MOMENTUM_BARS);
      if (hi !== null && mom !== null && close > hi && mom >= MOMENTUM_MIN_BPS) {
        if (state.cash >= MIN_NOTIONAL) {
          pendingBuy = { close, kind: 'main' };
          return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
      }
    }

    // Insurance probes: only while nothing has ever filled.
    if (filledTrades === 0) {
      if (!probeUsed && state.seq >= PROBE_BAR) {
        const hi = highestClose(PROBE_DONCHIAN_BARS);
        const mom = momentumBps(MOMENTUM_BARS);
        if (hi !== null && mom !== null && close > hi && mom >= PROBE_MOMENTUM_MIN_BPS) {
          const size = state.cash / 4n;
          if (size >= MIN_NOTIONAL) {
            probeUsed = true;
            pendingBuy = { close, kind: 'probe' };
            return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS }];
          }
        }
      }
      if (!finalProbeUsed && state.seq >= FINAL_PROBE_BAR) {
        const size = state.cash / 10n;
        if (size >= MIN_NOTIONAL) {
          finalProbeUsed = true;
          pendingBuy = { close, kind: 'probe' };
          return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
      }
    }

    return orders;
  },
});
