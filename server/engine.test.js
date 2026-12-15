// Trading engine tests against a real MongoDB replica set (transactions need one).
// The market is a fake whose prices the test controls, so limit-order behaviour is deterministic.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { allModels, User, Holding, Order, Trade } from '../src/models.js';
import { createTradingEngine } from '../src/services/tradingEngine.js';
import { createPortfolioService } from '../src/services/portfolio.js';

const MONGO = process.env.MONGO_TEST_URL || 'mongodb://127.0.0.1:27017/tradelab_test?directConnection=true';
const CAPITAL = 1_000_000 * 100;

export function fakeMarket(initial) {
  const prices = { ...initial };
  const quote = (symbol) => ({
    symbol, name: symbol, sector: 'Test', isIndex: false, ltpPaise: prices[symbol], prevClosePaise: prices[symbol],
    openPaise: prices[symbol], highPaise: prices[symbol], lowPaise: prices[symbol], changePaise: 0, changePct: 0, volume: 0,
  });
  return {
    hasInstrument: (s) => s in prices,
    getQuote: quote,
    getQuotes: (syms = Object.keys(prices)) => syms.map(quote),
    setPrice: (s, p) => { prices[s] = p; },
  };
}

let market;
let engine;
let portfolio;
const quietLogger = { error: () => {} };

before(async () => {
  await mongoose.connect(MONGO);
  await mongoose.connection.dropDatabase();
  await Promise.all(allModels.map((m) => m.init()));
});
after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});
beforeEach(async () => {
  await Promise.all([User, Holding, Order, Trade].map((m) => m.deleteMany({})));
  market = fakeMarket({ ABC: 100_00, XYZ: 2_500_00 }); // ₹100 and ₹2,500
  portfolio = createPortfolioService({ market });
  engine = createTradingEngine({ market, logger: quietLogger });
});

const newUser = (cash = CAPITAL) =>
  User.create({ email: `u${Math.random()}@t.io`, name: 'Test', passwordHash: 'x', cashPaise: cash, initialCapitalPaise: cash });
const reload = (u) => User.findById(u._id).lean();
const holdingOf = (u, symbol) => Holding.findOne({ user: u._id, symbol }).lean();
const buy = (u, qty, extra = {}) => engine.placeOrder(u._id, { symbol: 'ABC', side: 'BUY', type: 'MARKET', quantity: qty, ...extra });
const sell = (u, qty, extra = {}) => engine.placeOrder(u._id, { symbol: 'ABC', side: 'SELL', type: 'MARKET', quantity: qty, ...extra });

// Accounting identity: cash + blocked + remaining cost basis = initial capital + realized P&L.
async function assertLedgerBalanced(u) {
  const user = await reload(u);
  const holdings = await Holding.find({ user: u._id }).lean();
  const invested = holdings.reduce((s, h) => s + h.investedPaise, 0);
  const realized = holdings.reduce((s, h) => s + h.realizedPaise, 0);
  assert.equal(user.cashPaise + user.blockedPaise + invested, user.initialCapitalPaise + realized, 'ledger out of balance');
  assert.ok(user.cashPaise >= 0 && user.blockedPaise >= 0, 'negative balance');
  for (const h of holdings) assert.ok(h.qty >= 0 && h.reservedQty >= 0 && h.reservedQty <= h.qty, 'invalid holding');
}

test('market buy debits cash, creates holding, trade and filled order', async () => {
  const u = await newUser();
  const { order, trade } = await buy(u, 10);
  assert.equal(order.status, 'FILLED');
  assert.equal(order.fillPaise, 100_00);
  assert.equal(trade.valuePaise, 1_000_00);
  assert.equal((await reload(u)).cashPaise, CAPITAL - 1_000_00);
  const h = await holdingOf(u, 'ABC');
  assert.equal(h.qty, 10);
  assert.equal(h.investedPaise, 1_000_00);
  assert.equal(await Trade.countDocuments({ user: u._id }), 1);
  await assertLedgerBalanced(u);
});

test('buying beyond available cash is rejected and changes nothing', async () => {
  const u = await newUser(500_00); // ₹500
  const { order, trade } = await buy(u, 6); // ₹600
  assert.equal(order.status, 'REJECTED');
  assert.equal(order.rejectReason, 'Insufficient funds');
  assert.equal(trade, undefined);
  assert.equal((await reload(u)).cashPaise, 500_00);
  assert.equal(await holdingOf(u, 'ABC'), null);
  assert.equal(await Trade.countDocuments(), 0);
});

test('selling more shares than owned is rejected', async () => {
  const u = await newUser();
  await buy(u, 5);
  const { order } = await sell(u, 6);
  assert.equal(order.status, 'REJECTED');
  assert.equal(order.rejectReason, 'Insufficient holdings');
  assert.equal((await holdingOf(u, 'ABC')).qty, 5);
  const none = await engine.placeOrder(u._id, { symbol: 'XYZ', side: 'SELL', type: 'MARKET', quantity: 1 });
  assert.equal(none.order.status, 'REJECTED');
  await assertLedgerBalanced(u);
});

test('invalid quantities and inputs are rejected before any state change', async () => {
  const u = await newUser();
  for (const quantity of [0, -1, 1.5, 'abc', '', null, 100_001]) {
    await assert.rejects(buy(u, quantity), (e) => e.status === 400, `quantity ${quantity}`);
  }
  await assert.rejects(engine.placeOrder(u._id, { symbol: 'NOPE', side: 'BUY', type: 'MARKET', quantity: 1 }), (e) => e.code === 'INVALID_SYMBOL');
  await assert.rejects(engine.placeOrder(u._id, { symbol: 'ABC', side: 'HOLD', type: 'MARKET', quantity: 1 }), (e) => e.status === 400);
  await assert.rejects(engine.placeOrder(u._id, { symbol: 'ABC', side: 'BUY', type: 'LIMIT', quantity: 1, limitPrice: 99.03 }), /tick size/);
  await assert.rejects(engine.placeOrder(u._id, { symbol: 'ABC', side: 'BUY', type: 'LIMIT', quantity: 1, limitPrice: 50 }), (e) => e.code === 'PRICE_OUT_OF_BAND');
  assert.equal(await Order.countDocuments(), 0);
  assert.equal((await reload(u)).cashPaise, CAPITAL);
});

test('sell realizes P&L using average cost and keeps the ledger balanced', async () => {
  const u = await newUser();
  await buy(u, 10); // 10 @ 100
  market.setPrice('ABC', 130_00);
  await buy(u, 5); // 5 @ 130 -> avg = 1650/15 = 110
  market.setPrice('ABC', 120_00);
  const { trade } = await sell(u, 6);
  assert.equal(trade.costBasisPaise, 660_00); // 6 * 110
  assert.equal(trade.realizedPaise, 60_00); // 720 - 660
  const h = await holdingOf(u, 'ABC');
  assert.equal(h.qty, 9);
  assert.equal(h.investedPaise, 990_00);
  assert.equal(h.realizedPaise, 60_00);
  await sell(u, 9);
  const closed = await holdingOf(u, 'ABC');
  assert.equal(closed.qty, 0);
  assert.equal(closed.investedPaise, 0);
  await assertLedgerBalanced(u);

  const p = await portfolio.getPortfolio(u._id);
  assert.equal(p.summary.totalValuePaise, CAPITAL + p.summary.realizedPaise);
});

test('limit buy blocks funds, waits, then fills at a price no worse than the limit', async () => {
  const u = await newUser();
  const { order } = await engine.placeOrder(u._id, { symbol: 'ABC', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 95 });
  assert.equal(order.status, 'OPEN');
  let user = await reload(u);
  assert.equal(user.blockedPaise, 950_00);
  assert.equal(user.cashPaise, CAPITAL - 950_00);

  assert.equal(await engine.matchOpenLimitOrders(), 0, 'price not reached: must not fill');
  market.setPrice('ABC', 94_00); // price drops below the limit
  assert.equal(await engine.matchOpenLimitOrders(), 1);

  const filled = await Order.findById(order._id).lean();
  assert.equal(filled.status, 'FILLED');
  assert.equal(filled.fillPaise, 94_00);
  user = await reload(u);
  assert.equal(user.blockedPaise, 0);
  assert.equal(user.cashPaise, CAPITAL - 940_00); // ₹10 price improvement refunded
  assert.equal(await engine.matchOpenLimitOrders(), 0, 'a filled order never fills again');
  assert.equal(await Trade.countDocuments({ order: order._id }), 1);
  await assertLedgerBalanced(u);
});

test('marketable limit order fills immediately', async () => {
  const u = await newUser();
  const { order } = await engine.placeOrder(u._id, { symbol: 'ABC', side: 'BUY', type: 'LIMIT', quantity: 2, limitPrice: 105 });
  assert.equal(order.status, 'FILLED');
  assert.equal(order.fillPaise, 100_00);
  await assertLedgerBalanced(u);
});

test('limit sell reserves shares; cancel releases them', async () => {
  const u = await newUser();
  await buy(u, 10);
  const { order } = await engine.placeOrder(u._id, { symbol: 'ABC', side: 'SELL', type: 'LIMIT', quantity: 8, limitPrice: 110 });
  assert.equal(order.status, 'OPEN');
  assert.equal((await holdingOf(u, 'ABC')).reservedQty, 8);
  // Only 2 shares are free, so a market sell of 3 must fail.
  assert.equal((await sell(u, 3)).order.status, 'REJECTED');
  await engine.cancelOrder(u._id, order._id);
  const h = await holdingOf(u, 'ABC');
  assert.equal(h.reservedQty, 0);
  assert.equal(h.qty, 10);
  assert.equal((await sell(u, 3)).order.status, 'FILLED');
  await assertLedgerBalanced(u);
});

test('limit sell fills when price rises to the limit', async () => {
  const u = await newUser();
  await buy(u, 10);
  await engine.placeOrder(u._id, { symbol: 'ABC', side: 'SELL', type: 'LIMIT', quantity: 10, limitPrice: 110 });
  market.setPrice('ABC', 111_00);
  assert.equal(await engine.matchOpenLimitOrders(), 1);
  const h = await holdingOf(u, 'ABC');
  assert.equal(h.qty, 0);
  assert.equal(h.reservedQty, 0);
  assert.equal(h.realizedPaise, 110_00);
  await assertLedgerBalanced(u);
});

test('cancelled orders do not affect balances; only open orders are cancellable', async () => {
  const u = await newUser();
  const other = await newUser();
  const { order } = await engine.placeOrder(u._id, { symbol: 'ABC', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 90 });
  await assert.rejects(engine.cancelOrder(other._id, order._id), (e) => e.status === 404, 'other users cannot cancel');
  const cancelled = await engine.cancelOrder(u._id, order._id);
  assert.equal(cancelled.status, 'CANCELLED');
  const user = await reload(u);
  assert.equal(user.cashPaise, CAPITAL);
  assert.equal(user.blockedPaise, 0);
  await assert.rejects(engine.cancelOrder(u._id, order._id), (e) => e.status === 409);
  market.setPrice('ABC', 80_00);
  assert.equal(await engine.matchOpenLimitOrders(), 0, 'cancelled order must not fill');
  const { order: mkt } = await buy(u, 1);
  await assert.rejects(engine.cancelOrder(u._id, mkt._id), (e) => e.status === 409);
  await assert.rejects(engine.cancelOrder(u._id, 'not-an-id'), (e) => e.status === 404);
});

test('duplicate clientOrderId returns the original order instead of trading twice', async () => {
  const u = await newUser();
  const first = await buy(u, 3, { clientOrderId: 'abc-123' });
  const second = await buy(u, 3, { clientOrderId: 'abc-123' });
  assert.equal(String(first.order._id), String(second.order._id));
  assert.equal(second.duplicate, true);
  assert.equal(await Trade.countDocuments({ user: u._id }), 1);
});

test('concurrent duplicate submissions (double click) produce one order', async () => {
  const u = await newUser();
  const results = await Promise.all(Array.from({ length: 8 }, () => buy(u, 1, { clientOrderId: 'dbl-click' })));
  assert.equal(new Set(results.map((r) => String(r.order._id))).size, 1);
  assert.equal(await Order.countDocuments({ user: u._id }), 1);
  assert.equal((await holdingOf(u, 'ABC')).qty, 1);
});

test('concurrent buys cannot overspend the balance', async () => {
  const u = await newUser(1_000_00); // ₹1,000
  // 10 simultaneous orders of ₹300 each: exactly 3 can succeed.
  const results = await Promise.all(Array.from({ length: 10 }, () => buy(u, 3)));
  const filled = results.filter((r) => r.order.status === 'FILLED').length;
  assert.equal(filled, 3);
  assert.equal(results.filter((r) => r.order.status === 'REJECTED').length, 7);
  assert.equal((await reload(u)).cashPaise, 100_00);
  assert.equal((await holdingOf(u, 'ABC')).qty, 9);
  await assertLedgerBalanced(u);
});

test('concurrent sells cannot sell more than owned', async () => {
  const u = await newUser();
  await buy(u, 10);
  const results = await Promise.all(Array.from({ length: 6 }, () => sell(u, 3)));
  assert.equal(results.filter((r) => r.order.status === 'FILLED').length, 3);
  assert.equal((await holdingOf(u, 'ABC')).qty, 1);
  await assertLedgerBalanced(u);
});

test('fill and cancel racing on the same limit order: exactly one wins', async () => {
  for (let i = 0; i < 10; i++) {
    const u = await newUser();
    const { order } = await engine.placeOrder(u._id, { symbol: 'ABC', side: 'BUY', type: 'LIMIT', quantity: 5, limitPrice: 98 });
    market.setPrice('ABC', 97_00);
    const [fill, cancel] = await Promise.allSettled([engine.fillLimitOrder(order._id), engine.cancelOrder(u._id, order._id)]);
    const final = await Order.findById(order._id).lean();
    const filled = fill.status === 'fulfilled' && fill.value !== null;
    const cancelled = cancel.status === 'fulfilled';
    assert.notEqual(filled, cancelled, 'exactly one of fill/cancel must succeed');
    assert.equal(final.status, filled ? 'FILLED' : 'CANCELLED');
    assert.equal(await Trade.countDocuments({ order: order._id }), filled ? 1 : 0);
    assert.equal((await reload(u)).blockedPaise, 0);
    await assertLedgerBalanced(u);
    market.setPrice('ABC', 100_00);
  }
});

test('parallel matcher runs never double-execute', async () => {
  const u = await newUser();
  for (let i = 0; i < 5; i++) await engine.placeOrder(u._id, { symbol: 'ABC', side: 'BUY', type: 'LIMIT', quantity: 1, limitPrice: 95 });
  market.setPrice('ABC', 90_00);
  // Two independent engine instances simulate two server processes running the matcher.
  const engine2 = createTradingEngine({ market, logger: quietLogger });
  await Promise.all([engine.matchOpenLimitOrders(), engine2.matchOpenLimitOrders(), engine.fillLimitOrder((await Order.findOne())._id)]);
  assert.equal(await Trade.countDocuments({ user: u._id }), 5);
  assert.equal((await holdingOf(u, 'ABC')).qty, 5);
  assert.equal((await reload(u)).blockedPaise, 0);
  await assertLedgerBalanced(u);
});

test('portfolio analytics are computed from actual trades', async () => {
  const u = await newUser();
  await buy(u, 10); // @100
  market.setPrice('ABC', 110_00);
  await sell(u, 5); // win +50
  market.setPrice('ABC', 90_00);
  await sell(u, 5); // loss -50
  await engine.placeOrder(u._id, { symbol: 'XYZ', side: 'BUY', type: 'MARKET', quantity: 2 });
  const a = await portfolio.getAnalytics(u._id);
  assert.equal(a.totalTrades, 4);
  assert.equal(a.winningTrades, 1);
  assert.equal(a.losingTrades, 1);
  assert.equal(a.winRatePct, 50);
  assert.equal(a.avgWinPaise, 50_00);
  assert.equal(a.avgLossPaise, -50_00);
  const allocationTotal = a.allocation.reduce((s, x) => s + x.valuePaise, 0);
  assert.equal(allocationTotal, (await portfolio.getPortfolio(u._id)).summary.totalValuePaise);
});
