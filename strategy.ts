// Quick-Tide: an early-flow scalper for pump.fun bonding curves.
//
// What the dev window taught me (measured, not guessed): of 1,222 coins only 35
// ever complete, 806 never reach 30 trades, and of the 416 that do, only 17 end
// above their 10th-trade price — but the median coin peaks +29% after trade 10
// and 53% peak at least +25%. So the money is in catching the early push and
// getting out fast; holding is what kills you (the kit's momentum pilot held
// and lost 9.4 SOL with a 95% drawdown; its sniper, which exits fast on small
// stakes, lost only 0.49 SOL). This strategy therefore buys small, only on
// fresh coins showing real dispersed buy flow, and sells everything at a
// fixed take-profit or stop-loss, plus a max-hold exit so a flat coin never
// sits on the book while the window moves on.
//
// Round-trip cost on a 0.012 SOL stake is about 4.25% (1.25% curve fee each
// way plus 2 x 105,000 lamports of tx fees), so TP +15% / SL -8% needs a
// ~50% hit rate on naive maths — but realized wins overshoot the take-profit
// (fills land above the trigger on mooning coins), which is why the swept
// dev result is far better than the naive breakeven suggests. One buy per
// coin, ever; at most 5 open positions; every order checks free cash first,
// so the bot can never spiral into insufficient-cash rejects. The stake is
// deliberately tiny: four parameter sweeps (54 + 36 + 24 + 12 settings, mean
// over two failed-tx draws) all agreed that smaller stakes lose less, because
// a big buy moves a thin bonding curve against itself — the 1%-of-real-reserve
// size cap means a 0.012 SOL stake only ever fires on coins with real reserve
// >= 1 SOL anyway, which is itself a useful traction filter.
//
// Deterministic by construction: no randomness, no wall clock, only the slot
// numbers the hello message and each batch carry. The same seed replays to
// byte-identical orders.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** SOL staked per buy. */
  stakeSol: number;
  /** Trades a coin must have before it can be entered. */
  minTrades: number;
  /** Trades after which a coin is too old to enter. */
  maxTrades: number;
  /** Minimum real SOL reserve (traction) at entry. */
  minRealSol: number;
  /** Minimum price rise vs 10 trades ago at entry. */
  minUp: number;
  /** Minimum buy share of SOL in the last 15 trades at entry. */
  minBuyShare: number;
  /** Minimum distinct buyers in the last 15 trades at entry. */
  minBuyers: number;
  /** Maximum share of buy SOL one user may hold in the window (anti-whale). */
  maxTopBuyerShare: number;
  /** Sell everything when liquidation value reaches cost * (1 + takeProfit). */
  takeProfit: number;
  /** Sell everything when liquidation value falls to cost * (1 - stopLoss). */
  stopLoss: number;
  /** Sell everything after this many slots held, however flat it looks. */
  maxHoldSlots: number;
  /** Sell everything when liquidation value falls this far below its peak since entry (only once in profit). */
  trailDrop: number;
  /** Max slippage on buys and sells, in bps. */
  slippageBps: number;
}

export const DEFAULT_PARAMS: Params = {
  stakeSol: 0.012,
  minTrades: 8,
  maxTrades: 150,
  minRealSol: 0.5,
  minUp: 0.3,
  minBuyShare: 0.75,
  minBuyers: 5,
  maxTopBuyerShare: 0.4,
  takeProfit: 0.15,
  stopLoss: 0.08,
  maxHoldSlots: 3000,
  trailDrop: 0.15,
  slippageBps: 1000,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;
const WINDOW = 15;

interface Trade {
  slot: number;
  price: number;
  buy: boolean;
  sol: number;
  user: string;
}

interface Tape {
  trades: Trade[];
  decided: boolean;
  firstSlot: number;
}

interface Held {
  sinceSlot: number;
  /** Highest value/cost ratio seen since entry; the trailing stop hangs off it. */
  peakRatio: number;
}

/** Liquidation value of `tokens` at the given virtual reserves, net of curve fee and one tx fee. */
function liquidationValue(tokens: bigint, vq: bigint, vt: bigint, txLamports: bigint): number {
  if (vt === 0n || tokens === 0n) return 0;
  const gross = (Number(tokens) * Number(vq)) / (Number(vt) + Number(tokens));
  return gross * (1 - CURVE_FEE) - Number(txLamports);
}

export function createStrategy(p: Params = DEFAULT_PARAMS): { onBatch(state: BotState, batch: Batch): OrderInput[] } {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  const stake = BigInt(Math.round(p.stakeSol * LAMPORTS));

  const tapeOf = (mint: Pubkey, slot: number): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { trades: [], decided: false, firstSlot: slot };
      tapes.set(mint, t);
    }
    return t;
  };

  /** True when the tape shows fresh, dispersed, real buy pressure. */
  const entrySignal = (t: Tape): boolean => {
    const n = t.trades.length;
    if (n < p.minTrades || n > p.maxTrades || t.decided) return false;
    const win = t.trades.slice(-WINDOW);
    // Price must be climbing: compare now with 10 trades ago.
    const ago = t.trades[Math.max(0, n - 11)];
    const last = t.trades[n - 1];
    if (ago === undefined || last === undefined || ago.price <= 0) return false;
    if (last.price / ago.price - 1 < p.minUp) return false;
    // Buys must dominate the recent flow, from many hands, none too big.
    let buySol = 0;
    let sellSol = 0;
    const byUser = new Map<string, number>();
    for (const tr of win) {
      if (tr.buy) {
        buySol += tr.sol;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      } else {
        sellSol += tr.sol;
      }
    }
    if (buySol + sellSol <= 0 || buySol / (buySol + sellSol) < p.minBuyShare) return false;
    if (byUser.size < p.minBuyers) return false;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    if (buySol > 0 && top / buySol > p.maxTopBuyerShare) return false;
    // No heavy sell in the last 3 trades: the push must still be alive.
    const tail = t.trades.slice(-3);
    for (const tr of tail) {
      if (!tr.buy && tr.sol > 0.2 * Math.max(buySol, 1e-9)) return false;
    }
    // The very last trade must be a buy: never chase into a sell.
    if (last.buy === false) return false;
    return true;
  };

  return {
    onBatch(state, batch) {
      const slot = batch.slot;
      const tx = state.txFeeLamports();
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;

      // Fold this batch's events into the tapes first, so decisions see them.
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          tapeOf(e.mint, e.slot);
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint, e.slot);
          const vt = Number(e.virtual_token_reserves);
          const vq = Number(e.virtual_quote_reserves);
          t.trades.push({
            slot: e.slot,
            price: vt > 0 ? vq / vt : 0,
            buy: e.is_buy,
            sol: Number(e.sol_amount) / LAMPORTS,
            user: e.user,
          });
          if (t.trades.length > 400) t.trades.splice(0, t.trades.length - 400);
        } else if (e.event === 'CompleteEvent') {
          tapes.delete(e.mint);
        }
      }

      // Forget positions the harness closed for us (complete / flatten).
      for (const [mint] of held) {
        if (!state.positions.has(mint)) held.delete(mint);
      }
      // Record newly filled buys.
      for (const f of batch.fills) {
        if (f.side === 'buy' && f.status === 'filled' && state.positions.has(f.mint)) {
          if (!held.has(f.mint)) held.set(f.mint, { sinceSlot: slot, peakRatio: 1 });
        }
      }

      const pendingSell = new Set<Pubkey>();
      const pendingBuy = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        if (po.order.side === 'sell') pendingSell.add(po.order.mint);
        else pendingBuy.add(po.order.mint);
      }

      // Exits first: every held position is priced against its cost.
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      for (const [mint, h] of held) {
        if (orders.length >= cap) break;
        if (pendingSell.has(mint)) continue;
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined || curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk !== undefined ? BigInt(mk.virtual_quote_reserves) : curve.virtual_quote_reserves;
        const vt = mk !== undefined ? BigInt(mk.virtual_token_reserves) : curve.virtual_token_reserves;
        const value = liquidationValue(pos.token_amount, vq, vt, tx);
        const cost = Number(pos.cost_lamports);
        if (cost <= 0) continue;
        const ratio = value / cost;
        // Trail the peak: a coin that ran up then fades gets sold near its top
        // instead of riding all the way back down through the stop-loss.
        if (ratio > h.peakRatio) h.peakRatio = ratio;
        const trailed = h.peakRatio >= 1.05 && ratio <= h.peakRatio * (1 - p.trailDrop);
        const heldTooLong = slot - h.sinceSlot >= p.maxHoldSlots;
        if (ratio >= 1 + p.takeProfit || ratio <= 1 - p.stopLoss || heldTooLong || trailed) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.slippageBps });
          pendingSell.add(mint);
        }
      }

      // Entries: one small buy per qualifying coin, while slots and cash allow.
      let free = state.freeCashLamports();
      let room = state.hello.caps.max_open_positions - state.committedPositionCount();
      for (const [mint, t] of tapes) {
        if (orders.length >= cap || room <= 0) break;
        if (t.decided || pendingBuy.has(mint) || state.positions.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) {
          t.decided = true;
          continue;
        }
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (rqSol < p.minRealSol) continue;
        if (!entrySignal(t)) continue;
        // Size cap: this reply's buys on the mint may spend at most 1% of its real reserve.
        const sizeCap = state.maxBuyLamports(mint);
        const amount = stake < sizeCap ? stake : sizeCap;
        if (amount < 10_000_000n) continue; // round trips must buy at least 0.01 SOL
        if (free < amount + tx) continue;
        t.decided = true;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.slippageBps });
        free -= amount + tx;
        room -= 1;
      }
      return orders;
    },
  };
}
