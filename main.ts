// Quick-Tide: an early-flow scalper for pump.fun bonding curves.
// Entry point: the grader runs `node /bot/main.ts`; runBot speaks the
// agent-fun/replay/v2 protocol over stdin/stdout (hello, then one batch per
// slot, then done) and the strategy in strategy.ts answers each batch with
// its orders. Nothing here touches the network, the clock, or any randomness:
// the same hello seed replays to byte-identical orders, which is what the
// harness requires of its two executions.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
