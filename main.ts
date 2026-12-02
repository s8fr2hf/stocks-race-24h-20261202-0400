// Trend rider for the stocks 24h race (bars-replay/v1).
// Long only, $1,000 starting cash, four tokenized stocks (NVDAX, QQQX, SPYX,
// TSLAX). The dev window is a slow grind, not a mean-reverting dip market:
// every dip-buying and 1-minute scalping variant loses to the ~36 bps
// round-trip cost, while buying a genuine 60-bar uptrend and riding it for
// hours captures the drift. So each asset is traded on its own:
//   - enter on a 60-bar return >= +50 bps (TSLAX also on a sharp 5-bar dip
//     <= -25 bps, the one dip the dev window pays back within two hours);
//   - $125 slices, at most two per asset; the second slice only within 12
//     bars and 25 bps of the first entry (averaging down, never chasing);
//   - exit one slice per bar on take profit +200 bps, a 250 bps trailing
//     stop, a 240-bar hold cap, or the 60-bar trend breaking <= -200 bps;
//   - 30-bar cooldown after a position fully closes, no new entries in the
//     last 60 bars, at most one order per asset per bar.
// Deterministic: every decision comes from the bars seen so far plus the
// account. No clock, no network, no randomness.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
type Symbol = (typeof SYMBOLS)[number];

const SLICE = 125_000_000n; // $125 in micro-USDC
const MAX_SLICES = 2;
const MAX_SLIPPAGE_BPS = 150;
const TOTAL_BARS = 1440;
const NO_ENTRY_TAIL = 60; // no new entries in the last 60 bars
const COOLDOWN_BARS = 30; // bars flat after a position fully closes

const TREND_N = 60; // bars for the trend return
const TREND_THR_BPS = 50n; // 60-bar return >= +50 bps to enter
const TSLA_DIP_N = 5; // bars for the TSLAX dip return
const TSLA_DIP_THR_BPS = -25n; // 5-bar return <= -25 bps to enter TSLAX
const TP_BPS = 200n; // take profit +200 bps from the slice's average buy
const TRAIL_BPS = 250n; // trailing stop 250 bps below the slice's peak close
const HOLD_CAP = 240; // bars
const BREAK_BPS = -200n; // 60-bar return <= -200 bps ends the ride
const ADD_WINDOW = 12; // bars after the first entry
const ADD_BAND_BPS = 25n; // second slice within 25 bps of the first entry

interface Slice {
  qty: bigint;
  avgBuy: bigint; // fill price (raw units at the symbol's price scale)
  peak: bigint; // highest close seen since the fill
  entrySeq: number; // seq of the batch whose fills created this slice
}

interface AssetState {
  closes: bigint[];
  slices: Slice[];
  cooldownUntil: number; // seq before which no fresh entry (after a full exit)
}

const assets = new Map<Symbol, AssetState>();
for (const s of SYMBOLS) {
  assets.set(s, { closes: [], slices: [], cooldownUntil: -1 });
}

// Return over the last n bars, in bps, or null when not enough history.
function retBps(st: AssetState, n: number): bigint | null {
  const c = st.closes;
  if (c.length <= n) return null;
  const now = c[c.length - 1];
  const then = c[c.length - 1 - n];
  if (then === 0n) return null;
  return ((now - then) * 10000n) / then;
}

function absBps(a: bigint, b: bigint): bigint {
  const diff = a >= b ? a - b : b - a;
  return b === 0n ? 0n : (diff * 10000n) / b;
}

// Quantity of the symbol worth `value` quote units at `price`.
function qtyForValue(state: BarsState, symbol: Symbol, value: bigint, price: bigint): bigint {
  const sym = state.symbols.get(symbol);
  if (sym === undefined || price === 0n) return 0n;
  const quoteScale = BigInt(state.hello.capital.quote_scale);
  return (value * 10n ** BigInt(sym.qty_scale + sym.price_scale)) / (price * 10n ** quoteScale);
}

function buyOrder(symbol: Symbol): OrderInput {
  return { side: 'buy', symbol, notional_quote_units: SLICE, max_slippage_bps: MAX_SLIPPAGE_BPS };
}

// Sell one slice (the oldest) of the asset, or null when nothing to sell.
function sellOneSlice(state: BarsState, symbol: Symbol, st: AssetState): OrderInput | null {
  const pos = state.positions.get(symbol);
  if (pos === undefined || pos.qty === 0n || st.slices.length === 0) return null;
  const close = state.close(symbol);
  if (close === null) return null;
  // Last slice: empty the position so nothing is left stranded.
  if (st.slices.length <= 1) {
    return { side: 'sell', symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
  }
  let qty = qtyForValue(state, symbol, SLICE, close);
  if (qty <= 0n) return null;
  if (qty > pos.qty) qty = pos.qty;
  return { side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  // Fold in the fills of the orders decided on the previous batch.
  for (const fill of batch.fills) {
    if (fill.status !== 'filled') continue;
    const symbol = fill.symbol as Symbol;
    const st = assets.get(symbol);
    if (st === undefined) continue;
    if (fill.side === 'buy') {
      const price = BigInt(fill.price);
      st.slices.push({ qty: BigInt(fill.qty), avgBuy: price, peak: price, entrySeq: state.seq });
    } else {
      st.slices.shift();
      if (st.slices.length === 0) st.cooldownUntil = state.seq + COOLDOWN_BARS;
    }
  }

  const orders: OrderInput[] = [];
  let spent = 0n; // buys already decided in this reply, against shared cash
  for (const symbol of SYMBOLS) {
    const st = assets.get(symbol)!;
    const close = state.close(symbol);
    if (close === null) continue;
    st.closes.push(close);
    for (const sl of st.slices) if (close > sl.peak) sl.peak = close;

    if (state.warmingUp) continue;
    const lastBar = state.seq >= TOTAL_BARS - 1;

    // --- exits: one slice per bar while any exit condition holds ---------
    if (st.slices.length > 0) {
      const sl = st.slices[0];
      const r60 = retBps(st, TREND_N);
      const heldBars = state.seq - sl.entrySeq;
      const tp = close * 10000n >= sl.avgBuy * (10000n + TP_BPS);
      const trail = close * 10000n <= sl.peak * (10000n - TRAIL_BPS);
      const capped = heldBars >= HOLD_CAP;
      const broke = r60 !== null && r60 <= BREAK_BPS;
      if (tp || trail || capped || broke) {
        const sell = sellOneSlice(state, symbol, st);
        if (sell !== null) orders.push(sell);
        continue;
      }
      // --- adding: second slice only near the first entry ----------------
      if (
        st.slices.length < MAX_SLICES &&
        state.seq - sl.entrySeq <= ADD_WINDOW &&
        absBps(close, sl.avgBuy) <= ADD_BAND_BPS &&
        state.cash - spent >= SLICE &&
        !lastBar &&
        state.seq < TOTAL_BARS - NO_ENTRY_TAIL
      ) {
        orders.push(buyOrder(symbol));
        spent += SLICE;
      }
      continue;
    }

    // --- entries ----------------------------------------------------------
    if (lastBar || state.seq >= TOTAL_BARS - NO_ENTRY_TAIL) continue;
    if (state.seq < st.cooldownUntil) continue;
    if (state.cash - spent < SLICE) continue;
    const r60 = retBps(st, TREND_N);
    const trend = r60 !== null && r60 >= TREND_THR_BPS;
    let dip = false;
    if (symbol === 'TSLAX') {
      const r5 = retBps(st, TSLA_DIP_N);
      dip = r5 !== null && r5 <= TSLA_DIP_THR_BPS;
    }
    if (trend || dip) {
      orders.push(buyOrder(symbol));
      spent += SLICE;
    }
  }
  return orders;
}

await runBars({ onBatch });
