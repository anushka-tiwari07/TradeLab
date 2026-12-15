// Historical backtesting engine (long-only, one position at a time).
//
// Bias controls:
//  - Signals are computed from data up to and including day i's CLOSE, and executed at day i+1's OPEN.
//    A strategy therefore never trades on a price it could not have known.
//  - Indicators are computed on the full series but only signals inside the chosen window are traded;
//    data before the window is used purely for indicator warm-up.
//  - Every buy and sell pays `costPct` of traded value (brokerage, STT, exchange charges, slippage).
import { AppError, int, num, oneOf } from '../validation.js';
import { sma, rsi, macd, bollinger, priorMax, priorMin } from '../market/indicators.js';

export const STRATEGIES = {
  SMA_CROSSOVER: {
    label: 'Moving average crossover',
    params: { fast: [20, 2, 100], slow: [50, 5, 250] }, // [default, min, max]
    check: (p) => p.fast < p.slow || 'fast period must be shorter than slow period',
    signals(c, p) {
      const close = c.map((x) => x.c);
      const fast = sma(close, p.fast);
      const slow = sma(close, p.slow);
      const cross = (i, dir) => fast[i - 1] !== null && slow[i - 1] !== null && dir * (fast[i - 1] - slow[i - 1]) <= 0 && dir * (fast[i] - slow[i]) > 0;
      return {
        entry: (i) => cross(i, 1),
        exit: (i) => cross(i, -1),
        overlays: { [`SMA ${p.fast}`]: fast, [`SMA ${p.slow}`]: slow },
      };
    },
  },
  RSI_REVERSION: {
    label: 'RSI mean reversion',
    params: { period: [14, 2, 50], oversold: [30, 5, 50], overbought: [70, 50, 95] },
    check: (p) => p.oversold < p.overbought || 'oversold must be below overbought',
    signals(c, p) {
      const r = rsi(c.map((x) => x.c), p.period);
      return {
        // Enter when RSI climbs back above the oversold line; exit once it reaches overbought.
        entry: (i) => r[i - 1] !== null && r[i - 1] < p.oversold && r[i] >= p.oversold,
        exit: (i) => r[i] !== null && r[i] >= p.overbought,
        panes: { RSI: r },
      };
    },
  },
  MACD: {
    label: 'MACD signal-line crossover',
    params: { fast: [12, 2, 50], slow: [26, 5, 100], signal: [9, 2, 50] },
    check: (p) => p.fast < p.slow || 'fast period must be shorter than slow period',
    signals(c, p) {
      const m = macd(c.map((x) => x.c), p.fast, p.slow, p.signal);
      const ok = (i) => m.line[i - 1] !== null && m.signal[i - 1] !== null;
      return {
        entry: (i) => ok(i) && m.line[i - 1] <= m.signal[i - 1] && m.line[i] > m.signal[i],
        exit: (i) => ok(i) && m.line[i - 1] >= m.signal[i - 1] && m.line[i] < m.signal[i],
        panes: { MACD: m.line, Signal: m.signal },
      };
    },
  },
  BOLLINGER: {
    label: 'Bollinger Band reversion',
    params: { period: [20, 5, 100], stdDevs: [2, 1, 4] },
    signals(c, p) {
      const b = bollinger(c.map((x) => x.c), p.period, p.stdDevs);
      return {
        entry: (i) => b.lower[i] !== null && c[i].c < b.lower[i],
        exit: (i) => b.mid[i] !== null && c[i].c >= b.mid[i],
        overlays: { 'Upper band': b.upper, 'Middle band': b.mid, 'Lower band': b.lower },
      };
    },
  },
  BREAKOUT: {
    label: 'Donchian breakout',
    params: { entryLookback: [20, 5, 100], exitLookback: [10, 3, 100] },
    signals(c, p) {
      const hi = priorMax(c.map((x) => x.h), p.entryLookback);
      const lo = priorMin(c.map((x) => x.l), p.exitLookback);
      return {
        entry: (i) => hi[i] !== null && c[i].c > hi[i],
        exit: (i) => lo[i] !== null && c[i].c < lo[i],
        overlays: { [`${p.entryLookback}-day high`]: hi, [`${p.exitLookback}-day low`]: lo },
      };
    },
  },
};

export function validateBacktestInput(body = {}) {
  const strategy = oneOf(body.strategy, 'strategy', Object.keys(STRATEGIES));
  const def = STRATEGIES[strategy];
  const params = {};
  for (const [key, [dflt, min, max]] of Object.entries(def.params)) {
    params[key] = key === 'stdDevs'
      ? num(body.params?.[key] ?? dflt, `params.${key}`, { min, max })
      : int(body.params?.[key] ?? dflt, `params.${key}`, { min, max });
  }
  const check = def.check?.(params);
  if (typeof check === 'string') throw new AppError(400, 'VALIDATION_ERROR', check);
  return {
    symbol: body.symbol,
    strategy,
    params,
    days: int(body.days ?? 365, 'days', { min: 60, max: 730 }),
    costPct: num(body.costPct ?? 0.1, 'costPct', { min: 0, max: 2 }),
    capital: num(body.capital ?? 100_000, 'capital', { min: 1_000, max: 100_000_000 }),
  };
}

const round2 = (x) => Math.round(x * 100) / 100;

// candles: [{date,o,h,l,c,v}] in rupees, oldest first. startIndex: first index that may trade.
export function runBacktest(candles, { strategy, params, startIndex, costPct = 0.1, capital = 100_000 }) {
  const def = STRATEGIES[strategy];
  const { entry, exit, overlays = {}, panes = {} } = def.signals(candles, params);
  const fee = costPct / 100;
  let cash = capital;
  let shares = 0;
  let open = null;
  const trades = [];
  const markers = [];
  const equity = [];

  for (let i = startIndex; i < candles.length; i++) {
    // 1) Execute yesterday's signal at today's open.
    const pending = i > startIndex ? decide(i - 1) : null;
    if (pending === 'BUY') {
      const price = candles[i].o;
      const qty = Math.floor(cash / (price * (1 + fee)));
      if (qty > 0) {
        const cost = qty * price * (1 + fee);
        cash -= cost;
        shares = qty;
        open = { entryDate: candles[i].date, entryPrice: price, qty, cost };
        markers.push({ date: candles[i].date, side: 'BUY', price });
      }
    } else if (pending === 'SELL') {
      const price = candles[i].o;
      const proceeds = shares * price * (1 - fee);
      cash += proceeds;
      trades.push({
        ...open,
        exitDate: candles[i].date,
        exitPrice: price,
        pnl: round2(proceeds - open.cost),
        returnPct: round2(((proceeds - open.cost) / open.cost) * 100),
        holdingDays: i - candles.findIndex((x) => x.date === open.entryDate),
      });
      markers.push({ date: candles[i].date, side: 'SELL', price });
      shares = 0;
      open = null;
    }
    // 2) Mark to market at today's close.
    equity.push({ date: candles[i].date, value: round2(cash + shares * candles[i].c) });
  }

  function decide(i) {
    if (shares === 0 && entry(i)) return 'BUY';
    if (shares > 0 && exit(i)) return 'SELL';
    return null;
  }

  // Buy-and-hold benchmark on the same stock, same costs.
  const first = candles[startIndex];
  const bhQty = Math.floor(capital / (first.o * (1 + fee)));
  const bhCash = capital - bhQty * first.o * (1 + fee);
  const benchmark = candles.slice(startIndex).map((x) => ({ date: x.date, value: round2(bhCash + bhQty * x.c) }));

  const finalValue = equity[equity.length - 1].value;
  const wins = trades.filter((t) => t.pnl > 0);
  const ser = (s) => s.slice(startIndex).map((v) => (v === null ? null : round2(v)));
  return {
    metrics: {
      trades: trades.length,
      winningTrades: wins.length,
      winRatePct: trades.length ? round2((wins.length / trades.length) * 100) : 0,
      totalReturnPct: round2(((finalValue - capital) / capital) * 100),
      benchmarkReturnPct: round2(((benchmark[benchmark.length - 1].value - capital) / capital) * 100),
      maxDrawdownPct: drawdown(equity.map((e) => e.value)),
      benchmarkMaxDrawdownPct: drawdown(benchmark.map((e) => e.value)),
      avgTradePnl: trades.length ? round2(trades.reduce((s, t) => s + t.pnl, 0) / trades.length) : 0,
      avgHoldingDays: trades.length ? round2(trades.reduce((s, t) => s + t.holdingDays, 0) / trades.length) : 0,
      exposurePct: round2((countInMarket(markers, candles, startIndex) / (candles.length - startIndex)) * 100),
      finalValue,
      openPosition: open ? { ...open, markPrice: candles[candles.length - 1].c } : null,
    },
    trades,
    markers,
    equity,
    benchmark,
    prices: candles.slice(startIndex).map(({ date, o, h, l, c }) => ({ date, o, h, l, c })),
    overlays: Object.fromEntries(Object.entries(overlays).map(([k, s]) => [k, ser(s)])),
    panes: Object.fromEntries(Object.entries(panes).map(([k, s]) => [k, ser(s)])),
  };
}

function drawdown(values) {
  let peak = -Infinity;
  let worst = 0;
  for (const v of values) {
    peak = Math.max(peak, v);
    worst = Math.max(worst, (peak - v) / peak);
  }
  return round2(worst * 100);
}

// Number of sessions in which a position was held.
function countInMarket(markers, candles, startIndex) {
  let days = 0;
  let inPos = false;
  let m = 0;
  for (let i = startIndex; i < candles.length; i++) {
    while (m < markers.length && markers[m].date === candles[i].date) {
      inPos = markers[m].side === 'BUY';
      m++;
    }
    if (inPos) days++;
  }
  return days;
}

// Loads history from the market provider and runs the test. Today's partial candle is excluded.
export function backtestFromMarket(market, input) {
  const warmup = 260;
  const raw = market.getDailyHistory(input.symbol, input.days + warmup).filter((c) => !c.partial);
  const candles = raw.map((c) => ({ date: c.date, o: c.o / 100, h: c.h / 100, l: c.l / 100, c: c.c / 100, v: c.v }));
  const startIndex = Math.max(1, candles.length - input.days);
  return {
    input,
    strategyLabel: STRATEGIES[input.strategy].label,
    period: { from: candles[startIndex].date, to: candles[candles.length - 1].date },
    dataSource: 'SIMULATED',
    ...runBacktest(candles, { ...input, startIndex }),
  };
}
