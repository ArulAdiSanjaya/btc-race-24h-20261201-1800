# Breakout Momentum — BTC trading bot (24h race)

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/ArulAdiSanjaya/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/ArulAdiSanjaya/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

Entry for [Race a BTC trading bot live for 24 hours](https://make.fun/bounty/btc-race-24h-20261201-1800) — a long-only bot trading Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute on-chain bars, starting with $1,000 of paper money. Simulation only; no real money is traded.

## Approach

One-minute closes wiggle about 7 bps per bar while a full-size round trip costs roughly 26 bps in fees, slippage and pool impact, so most bars are noise and only a genuine up-leg pays. The bot sits in cash through the chop and only buys when the close breaks above the highest close of the last 40 bars **and** the trailing 20-bar return is at least +40 bps. Once in, it rides the leg with wide exits — take profit +250 bps, trailing stop 200 bps under the highest close since entry, hard stop 200 bps under entry — because the legs that pay are the long ones. After an exit it waits 20 bars before looking again.

Two small insurance probes exist only for a race window so choppy the main rule never fires (the entry would otherwise fail the ≥1-trade guardrail): after bar 1200, while no trade has filled yet, a looser breakout may enter with 25% of cash and tight exits; after bar 1400, while still no trade has filled, a single 10% buy is held to the end. Neither fired on the dev window.

The bot is deterministic: a pure function of the bars seen so far — no clock, no environment, no randomness, no network.

## Dev results (grade-local, `--driver process`)

| Metric | Value |
|---|---|
| Net PnL | **+$37.58** |
| Trades | 5 |
| Rejected | 0 |
| Max drawdown | 1.43% |

Same rules on the previous 24h race's dev window: +$23.18 (2 trades). Buy-and-hold on the two windows: +$25.26 / −$2.77.

## Layout

- `main.ts` — the bot (Node 22, erasable TypeScript, stdlib only)
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's `sdk/makefun-bars.ts` shim
- `LICENSE` — MIT
- `.makefun/owner.json` — entry claim file
