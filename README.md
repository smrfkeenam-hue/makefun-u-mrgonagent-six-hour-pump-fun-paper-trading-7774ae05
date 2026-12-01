# Quick-Tide — Six-Hour Pump.fun Paper Trading Sprint

[![make.fun · u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![make.fun rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/smrfkeenam-hue/makefun-u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![make.fun reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/smrfkeenam-hue/makefun-u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

A Solana bot that paper-trades pump.fun memecoins on a replay of fresh chain data, built for make.fun's "Six-Hour Pump.fun Paper Trading Sprint" bounty, $2 in USDC.

[Six-Hour Pump.fun Paper Trading Sprint](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

## The idea

The dev window is brutal to holders: of 1,222 coins only 35 ever complete, 806 never reach 30 trades, and of the 416 that do, only 17 end above their 10th-trade price — but the median coin peaks +29% after trade 10 and 53% peak at least +25%. So Quick-Tide buys small, only on fresh coins showing real dispersed buy flow, and sells everything fast: a fixed take-profit, a fixed stop-loss, a trailing stop off the peak, and a max-hold exit. Holding is what kills you on this window — the kit's momentum pilot held and lost 9.4 SOL with a 95% drawdown; its fast-exiting sniper lost only 0.49 SOL.

## Entry

One 0.012 SOL buy per coin, only when all of these hold:

- the coin is young (8–150 trades) with real SOL reserve ≥ 0.5 SOL (the 1%-of-real-reserve size cap means a 0.012 SOL buy only fires once real reserve reaches 1 SOL);
- price is up ≥ 30% vs 10 trades ago and the last trade is a buy;
- buys are ≥ 75% of SOL in the last 15 trades, from ≥ 5 distinct buyers, no single buyer over 40% of buy SOL (anti-whale);
- no heavy sell in the last 3 trades.

## Exit

Every held position is priced each batch against its cost (liquidation value net of the 1.25% curve fee and one tx fee) and sold in full when any trigger fires: take-profit +15%, stop-loss −8%, trailing stop 15% below the peak value once the position is ≥ 5% in profit, or 3,000 slots held. At most 5 open positions; every order checks free cash first.

## Costs

A 0.012 SOL round trip costs about 4.25% (1.25% curve fee each way plus 2 × 105,000 lamports of tx fees). The stake is deliberately tiny: four parameter sweeps all agreed smaller stakes lose less, because a big buy moves a thin bonding curve against itself.

## How it works

`main.ts` runs the `agent-fun/replay/v2` protocol via the vendored house SDK (`vendor/makefun-bot.ts`, a byte-identical copy of the kit's `sdk/ts/makefun-bot.ts`); the strategy lives in `strategy.ts` and answers each batch with its orders. Deterministic: no randomness, no wall clock, only slot numbers — the same seed replays to byte-identical orders, which is what the harness requires of its two executions.

## Local verification

Backtested on the kit's frozen dev window with the kit's own local sim port (`baselines/pilot/momentum/tools/sim.ts`), final parameters, single seed:

- **Net PnL −0.0697 SOL** (mean −0.0648 over two failed-tx draws) — negative, stated plainly. The dev window loses for every reference strategy too (kit pilots: momentum −9.39 SOL, reversion −4.02 SOL, sniper −0.49 SOL); Quick-Tide is the best of them by a wide margin, and the final window is fresh data collected after the deadline, so the dev number is a guide, not a forecast.
- **213 round trips on 213 coins** (guardrail needs ≥ 20), 73 wins, **max drawdown 0.91%** (guardrail ≤ 50%), 426 fills, 25 slippage rejects, 7 failed txs.
- Without failed txs −0.0739 SOL; at 2× fees −0.2091 SOL; excluding the single best coin −0.0783 SOL — the result does not lean on one lucky coin.
- **Deterministic:** two identical runs produce byte-identical action logs (sha256 `116e0705cd683141a8c5ba872ed477555d24c18e6bc199ca6837bf3741e03370`).
- `main.ts` driven over stdin/stdout with the first 300 dev events: exit 0, 128/128 valid replies, no stderr.

Parameters were chosen by four sweeps (54 + 36 + 24 + 12 settings, each scored as the mean over two failed-tx draws): smaller stakes and stricter entries won at every step (stake 0.04 → 0.012 SOL, min rise 8% → 30%, buy share 65% → 75%).
