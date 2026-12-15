// Pure-function tests: indicators, backtester, analytics helpers, scenarios, AI failure handling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sma, ema, rsi, bollinger, priorMax } from '../src/market/indicators.js';
import { runBacktest, validateBacktestInput } from '../src/services/backtest.js';
import { holdingDurations, maxDrawdownPct } from '../src/services/portfolio.js';
import { stopLossScenario, riskScenario } from '../src/services/scenarios.js';
import { detectPatterns, tradeReviewFacts } from '../src/services/insights.js';
import { createAIClient } from '../src/services/ai.js';
import { createSimulatedMarket } from '../src/market/simulator.js';
import { riskReward } from '../src/routes/journal.js';

const close = (a, b) => Math.abs(a - b) < 1e-9;

test('SMA and EMA', () => {
  assert.deepEqual(sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
  const e = ema([1, 2, 3, 4, 5], 3);
  assert.deepEqual(e.slice(0, 2), [null, null]);
  assert.ok(close(e[2], 2)); // seeded with SMA
  assert.ok(close(e[3], 3)); // 4*0.5 + 2*0.5
  assert.ok(close(e[4], 4));
});

test('RSI is 100 for a steadily rising series and 0 for a falling one', () => {
  const up = Array.from({ length: 30 }, (_, i) => 100 + i);
  const down = up.slice().reverse();
  assert.equal(rsi(up, 14)[29], 100);
  assert.equal(rsi(down, 14)[29], 0);
  assert.equal(rsi(up, 14)[13], null);
});

test('Bollinger bands are symmetric around the SMA', () => {
  const b = bollinger([1, 2, 3, 4, 5, 6], 3, 2);
  for (let i = 2; i < 6; i++) assert.ok(close(b.upper[i] - b.mid[i], b.mid[i] - b.lower[i]));
});

test('priorMax excludes the current value (no look-ahead in breakouts)', () => {
  assert.deepEqual(priorMax([1, 5, 2, 9], 2), [null, null, 5, 5]);
});

test('indicators at index i do not change when future data changes', () => {
  const base = Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i / 3) * 5);
  const altered = [...base.slice(0, 40), ...base.slice(40).map((x) => x * 3)];
  for (const f of [(v) => sma(v, 10), (v) => ema(v, 10), (v) => rsi(v, 14)]) {
    assert.deepEqual(f(base).slice(0, 40), f(altered).slice(0, 40));
  }
});

const candlesFrom = (closes) => closes.map((c, i) => ({ date: `D${String(i).padStart(3, '0')}`, o: c, h: c, l: c, c, v: 0 }));

test('backtest executes signals at the NEXT open, not the signal bar', () => {
  // Price trends down then up so a fast/slow crossover happens.
  const closes = [...Array.from({ length: 30 }, (_, i) => 100 - i), ...Array.from({ length: 30 }, (_, i) => 71 + i * 2)];
  const candles = candlesFrom(closes).map((c, i) => ({ ...c, o: c.c + 0.5 })); // distinct opens
  const r = runBacktest(candles, { strategy: 'SMA_CROSSOVER', params: { fast: 3, slow: 10 }, startIndex: 10, costPct: 0, capital: 10_000 });
  assert.ok(r.markers.length >= 1);
  const buy = r.markers[0];
  const idx = candles.findIndex((c) => c.date === buy.date);
  assert.equal(buy.price, candles[idx].o, 'fills at the open');
  // The crossover must be visible on the previous bar's close.
  const fast = sma(closes, 3);
  const slow = sma(closes, 10);
  assert.ok(fast[idx - 1] > slow[idx - 1] && fast[idx - 2] <= slow[idx - 2]);
});

test('backtest transaction costs reduce returns', () => {
  const closes = Array.from({ length: 120 }, (_, i) => 100 + 10 * Math.sin(i / 6) + i * 0.1);
  const candles = candlesFrom(closes);
  const args = { strategy: 'SMA_CROSSOVER', params: { fast: 3, slow: 8 }, startIndex: 10, capital: 100_000 };
  const free = runBacktest(candles, { ...args, costPct: 0 });
  const costly = runBacktest(candles, { ...args, costPct: 0.5 });
  assert.ok(free.metrics.trades >= 2);
  assert.ok(costly.metrics.finalValue < free.metrics.finalValue);
  assert.equal(free.equity.length, candles.length - 10);
});

test('backtest input validation', () => {
  assert.throws(() => validateBacktestInput({ strategy: 'MAGIC' }), /strategy/);
  assert.throws(() => validateBacktestInput({ strategy: 'SMA_CROSSOVER', params: { fast: 50, slow: 20 } }), /fast period/);
  assert.equal(validateBacktestInput({ strategy: 'RSI_REVERSION' }).params.period, 14);
});

test('FIFO holding durations and max drawdown', () => {
  const t = (id, side, qty, hour) => ({ _id: id, symbol: 'A', side, qty, executedAt: new Date(hour * 3_600_000) });
  const d = holdingDurations([t(1, 'BUY', 10, 0), t(2, 'BUY', 10, 10), t(3, 'SELL', 15, 20)]);
  // 10 shares held 20h, 5 shares held 10h -> weighted average 250/15 h
  assert.ok(close(d.get('3').holdMs / 3_600_000, 250 / 15));
  assert.equal(maxDrawdownPct([100, 120, 90, 130, 117]), 25);
  assert.equal(maxDrawdownPct([100, 110, 120]), 0);
});

test('journal risk-reward is direction aware', () => {
  assert.equal(riskReward({ entryPaise: 10000, stopLossPaise: 9500, targetPaise: 11000 }), 2);
  assert.equal(riskReward({ entryPaise: 10000, stopLossPaise: 10500, targetPaise: 9000 }), 2); // short idea
  assert.equal(riskReward({ entryPaise: 10000, stopLossPaise: 9500, targetPaise: 9000 }), null); // inconsistent plan
});

test('stop-loss scenario including gap risk', () => {
  const base = { entryPrice: 100, quantity: 100, stopLossPct: 5, priceFallPct: 20, capital: 100_000 };
  const r = stopLossScenario(base);
  assert.equal(r.lossWithoutStop, 2000);
  assert.equal(r.lossWithStop, 500);
  assert.equal(r.plannedRiskPctOfCapital, 0.5);
  assert.equal(stopLossScenario({ ...base, gapDown: true }).lossWithStop, 2000, 'a gap through the stop gives no protection');
  assert.equal(stopLossScenario({ ...base, priceFallPct: 3 }).stopTriggered, false);
});

test('risk scenario: diversification lowers volatility and the vol multiplier scales VaR', () => {
  const market = createSimulatedMarket();
  const one = riskScenario(market, { symbols: ['TCS'], lookbackDays: 180 });
  const five = riskScenario(market, { symbols: ['TCS', 'HDFCBANK', 'ITC', 'SUNPHARMA', 'NTPC'], lookbackDays: 180 });
  assert.equal(one.diversificationBenefitPct, 0);
  assert.ok(five.diversificationBenefitPct > 0);
  const doubled = riskScenario(market, { symbols: ['TCS'], lookbackDays: 180, volMultiplier: 2 });
  assert.ok(close(doubled.oneDayVaR95, one.oneDayVaR95 * 2) || Math.abs(doubled.oneDayVaR95 - one.oneDayVaR95 * 2) < 0.05);
});

test('simulated market is deterministic and consistent across instances', () => {
  const fixed = () => Date.UTC(2026, 5, 1, 6, 0, 0);
  const a = createSimulatedMarket({ now: fixed });
  const b = createSimulatedMarket({ now: fixed });
  assert.deepEqual(a.getQuote('INFY'), b.getQuote('INFY'));
  const hist = a.getDailyHistory('INFY', 30);
  for (const c of hist) assert.ok(c.h >= Math.max(c.o, c.c) && c.l <= Math.min(c.o, c.c), `bad candle ${c.date}`);
  for (const bar of a.getIntraday('INFY', 15)) assert.ok(bar.h >= Math.max(bar.o, bar.c) && bar.l <= Math.min(bar.o, bar.c));
});

test('pattern detector requires enough history and cites evidence', () => {
  const emptyPortfolio = { summary: { totalValuePaise: 100 }, holdings: [] };
  const few = detectPatterns({ trades: [], durations: new Map(), portfolio: emptyPortfolio, journals: [] });
  assert.equal(few.sufficient, false);
  assert.equal(few.patterns.length, 0);

  const trades = Array.from({ length: 6 }, (_, i) => ({
    _id: i, symbol: 'A', side: 'BUY', qty: 1, pricePaise: 100, valuePaise: 50_00,
    context: { changePct: 3, portfolioValuePaise: 100_00 }, executedAt: new Date(2026, 0, 1 + i),
  }));
  const r = detectPatterns({ trades, durations: new Map(), portfolio: emptyPortfolio, journals: [] });
  const ids = r.patterns.map((p) => p.id);
  assert.ok(ids.includes('CHASING'));
  assert.ok(ids.includes('OVERSIZED_POSITIONS'));
  assert.ok(r.patterns.every((p) => p.evidence.length > 0));
});

test('trade review facts are computed, not guessed', () => {
  const buy = { _id: 'b', symbol: 'A', side: 'BUY', qty: 10, pricePaise: 100_00, executedAt: new Date(0), context: { portfolioValuePaise: 10_000_00 } };
  const sell = { _id: 's', symbol: 'A', side: 'SELL', qty: 10, pricePaise: 90_00, costBasisPaise: 1_000_00, realizedPaise: -100_00, executedAt: new Date(7_200_000) };
  const durations = holdingDurations([buy, sell]);
  const { facts, notes } = tradeReviewFacts({ sell, durations, journal: { stopLossPaise: 95_00, targetPaise: 105_00 }, trades: [buy, sell] });
  assert.equal(facts.holdingHours, 2);
  assert.equal(facts.plannedRiskReward, 1);
  assert.equal(facts.realizedRMultiple, -2);
  assert.equal(facts.stopRespected, false);
  assert.equal(facts.positionSizePctOfAccount, 10);
  assert.ok(notes.some((n) => n.includes('below the planned stop-loss')));
});

test('AI client: missing key, timeout, HTTP error and malformed output are handled', async () => {
  await assert.rejects(createAIClient({ apiKey: '' }).complete({ system: '', messages: [] }), (e) => e.code === 'AI_UNAVAILABLE');

  const timeout = createAIClient({ apiKey: 'k', model: 'm', logger: { error() {} }, fetchImpl: async () => { throw new DOMException('t', 'TimeoutError'); } });
  await assert.rejects(timeout.complete({ system: '', messages: [] }), (e) => e.code === 'AI_UNAVAILABLE');

  const http500 = createAIClient({ apiKey: 'k', model: 'm', logger: { error() {} }, fetchImpl: async () => new Response('x', { status: 500 }) });
  await assert.rejects(http500.complete({ system: '', messages: [] }), (e) => e.code === 'AI_ERROR');

  const reply = (text) => async () => new Response(JSON.stringify({ content: [{ type: 'text', text }] }), { status: 200 });
  const garbage = createAIClient({ apiKey: 'k', model: 'm', fetchImpl: reply('not json at all') });
  await assert.rejects(garbage.completeJSON({ system: '', input: {}, keys: ['a'] }), (e) => e.code === 'AI_BAD_OUTPUT');
  const partial = createAIClient({ apiKey: 'k', model: 'm', fetchImpl: reply('{"a": 1}') });
  await assert.rejects(partial.completeJSON({ system: '', input: {}, keys: ['a', 'b'] }), (e) => e.code === 'AI_BAD_OUTPUT');
  const good = createAIClient({ apiKey: 'k', model: 'm', fetchImpl: reply('Here: {"a": 1, "b": [2]}') });
  assert.deepEqual(await good.completeJSON({ system: '', input: {}, keys: ['a', 'b'] }), { a: 1, b: [2] });
});
