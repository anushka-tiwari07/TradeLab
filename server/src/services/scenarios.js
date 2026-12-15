// Market Scenario Simulator: deterministic "what if" maths. These are hypothetical calculations,
// never forecasts. The AI layer may explain these numbers but never produces them.
import { AppError, int, num, symbol as symbolField } from '../validation.js';

const round2 = (x) => Math.round(x * 100) / 100;
const SESSIONS_PER_YEAR = 365; // the simulator runs one session per calendar day

// 1) Price shock: apply a market-wide move plus optional per-stock overrides to current holdings.
export function priceShock(portfolio, body = {}) {
  const marketMovePct = num(body.marketMovePct ?? 0, 'marketMovePct', { min: -90, max: 100 });
  const overrides = {};
  for (const [sym, v] of Object.entries(body.overrides ?? {})) overrides[sym.toUpperCase()] = num(v, `overrides.${sym}`, { min: -100, max: 200 });
  const rows = portfolio.holdings.map((h) => {
    const movePct = overrides[h.symbol] ?? marketMovePct;
    const before = h.currentValuePaise / 100;
    const after = before * (1 + movePct / 100);
    return { symbol: h.symbol, qty: h.qty, movePct, valueBefore: round2(before), valueAfter: round2(after), change: round2(after - before) };
  });
  const cash = (portfolio.summary.cashPaise + portfolio.summary.blockedPaise) / 100;
  const before = cash + rows.reduce((s, r) => s + r.valueBefore, 0);
  const after = cash + rows.reduce((s, r) => s + r.valueAfter, 0);
  return {
    kind: 'PRICE_SHOCK',
    input: { marketMovePct, overrides },
    rows,
    cash: round2(cash),
    totalBefore: round2(before),
    totalAfter: round2(after),
    change: round2(after - before),
    changePct: before ? round2(((after - before) / before) * 100) : 0,
  };
}

// 2) Stop-loss: loss on a position after a fall, with and without a stop, including gap risk.
export function stopLossScenario(body = {}) {
  const entryPrice = num(body.entryPrice, 'entryPrice', { min: 0.05, max: 1_000_000 });
  const quantity = int(body.quantity, 'quantity', { min: 1, max: 1_000_000 });
  const stopLossPct = num(body.stopLossPct, 'stopLossPct', { min: 0.1, max: 50 });
  const priceFallPct = num(body.priceFallPct, 'priceFallPct', { min: 0, max: 100 });
  const gapDown = body.gapDown === true;
  const capital = num(body.capital ?? 1_000_000, 'capital', { min: 1, max: 1e10 });

  const stopPrice = entryPrice * (1 - stopLossPct / 100);
  const finalPrice = entryPrice * (1 - priceFallPct / 100);
  const triggered = priceFallPct >= stopLossPct;
  // A stop-loss becomes a market order once touched. If the price gaps below it (e.g. overnight news),
  // the exit happens at the gapped price, not at the stop price.
  const exitPrice = !triggered ? finalPrice : gapDown ? finalPrice : stopPrice;
  const lossWithout = (entryPrice - finalPrice) * quantity;
  const lossWith = (entryPrice - exitPrice) * quantity;
  return {
    kind: 'STOP_LOSS',
    input: { entryPrice, quantity, stopLossPct, priceFallPct, gapDown, capital },
    positionValue: round2(entryPrice * quantity),
    stopPrice: round2(stopPrice),
    finalPrice: round2(finalPrice),
    stopTriggered: triggered,
    exitPrice: round2(exitPrice),
    lossWithoutStop: round2(lossWithout),
    lossWithStop: round2(lossWith),
    lossSaved: round2(lossWithout - lossWith),
    plannedRisk: round2((entryPrice - stopPrice) * quantity),
    plannedRiskPctOfCapital: round2((((entryPrice - stopPrice) * quantity) / capital) * 100),
    actualLossPctOfCapital: round2((lossWith / capital) * 100),
  };
}

// 3) Volatility and diversification: historical covariance of daily log returns.
export function riskScenario(market, body = {}) {
  if (!Array.isArray(body.symbols) || body.symbols.length < 1 || body.symbols.length > 10) {
    throw new AppError(400, 'VALIDATION_ERROR', 'symbols: choose between 1 and 10 stocks');
  }
  const symbols = [...new Set(body.symbols.map((s) => symbolField(s)))];
  for (const s of symbols) if (!market.hasInstrument(s)) throw new AppError(400, 'INVALID_SYMBOL', `${s} is not a tradable symbol`);
  const lookbackDays = int(body.lookbackDays ?? 180, 'lookbackDays', { min: 30, max: 730 });
  const volMultiplier = num(body.volMultiplier ?? 1, 'volMultiplier', { min: 0.5, max: 4 });
  const portfolioValue = num(body.portfolioValue ?? 1_000_000, 'portfolioValue', { min: 1, max: 1e10 });
  let weights = body.weights ? body.weights.map((w, i) => num(w, `weights[${i}]`, { min: 0, max: 100 })) : symbols.map(() => 1);
  if (weights.length !== symbols.length) throw new AppError(400, 'VALIDATION_ERROR', 'weights must match symbols');
  const wSum = weights.reduce((a, b) => a + b, 0);
  if (wSum <= 0) throw new AppError(400, 'VALIDATION_ERROR', 'weights must not all be zero');
  weights = weights.map((w) => w / wSum);

  const returns = symbols.map((s) => {
    const closes = market.getDailyHistory(s, lookbackDays).filter((c) => !c.partial).map((c) => c.c);
    return closes.slice(1).map((c, i) => Math.log(c / closes[i]));
  });
  const n = Math.min(...returns.map((r) => r.length));
  const series = returns.map((r) => r.slice(r.length - n));
  const means = series.map((r) => r.reduce((a, b) => a + b, 0) / n);
  const cov = series.map((a, i) => series.map((b, j) => a.reduce((s, x, k) => s + (x - means[i]) * (b[k] - means[j]), 0) / (n - 1)));
  const sd = cov.map((row, i) => Math.sqrt(row[i]));

  let variance = 0;
  for (let i = 0; i < symbols.length; i++) for (let j = 0; j < symbols.length; j++) variance += weights[i] * weights[j] * cov[i][j];
  const portfolioDaily = Math.sqrt(variance) * volMultiplier;
  const weightedAvgDaily = weights.reduce((s, w, i) => s + w * sd[i], 0) * volMultiplier;
  const portfolioReturns = Array.from({ length: n }, (_, k) => series.reduce((s, r, i) => s + weights[i] * r[k], 0));
  const z95 = 1.645;

  return {
    kind: 'RISK',
    input: { symbols, weights: weights.map((w) => round2(w * 100)), lookbackDays, volMultiplier, portfolioValue },
    sessions: n,
    stocks: symbols.map((s, i) => ({ symbol: s, weightPct: round2(weights[i] * 100), dailyVolPct: round2(sd[i] * volMultiplier * 100), annualVolPct: round2(sd[i] * volMultiplier * Math.sqrt(SESSIONS_PER_YEAR) * 100) })),
    correlation: cov.map((row, i) => row.map((c, j) => round2(c / (sd[i] * sd[j])))),
    portfolioDailyVolPct: round2(portfolioDaily * 100),
    portfolioAnnualVolPct: round2(portfolioDaily * Math.sqrt(SESSIONS_PER_YEAR) * 100),
    weightedAvgDailyVolPct: round2(weightedAvgDaily * 100),
    diversificationBenefitPct: weightedAvgDaily ? round2((1 - portfolioDaily / weightedAvgDaily) * 100) : 0,
    oneDayVaR95: round2(z95 * portfolioDaily * portfolioValue),
    worstHistoricalDayPct: round2((Math.exp(Math.min(...portfolioReturns)) - 1) * 100),
    method: 'Parametric (normal) 1-day 95% VaR from historical covariance of simulated daily log returns.',
  };
}
