// HTTP-level tests: authentication, authorization, input handling and balance tampering.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { allModels, User } from '../src/models.js';
import { createApp } from '../src/app.js';
import { createSimulatedMarket } from '../src/market/simulator.js';
import { createAIClient } from '../src/services/ai.js';

const MONGO = process.env.MONGO_TEST_URL || 'mongodb://127.0.0.1:27017/tradelab_api_test?directConnection=true';
let server;
let base;

before(async () => {
  await mongoose.connect(MONGO);
  await mongoose.connection.dropDatabase();
  await Promise.all(allModels.map((m) => m.init()));
  // AI client whose provider is down: endpoints must degrade, not crash.
  const ai = createAIClient({ apiKey: 'test', model: 'm', logger: { error() {} }, fetchImpl: async () => new Response('down', { status: 503 }) });
  const { app } = createApp({ market: createSimulatedMarket(), ai });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(async () => {
  server.close();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

// Minimal cookie-aware client.
function client() {
  let cookie = '';
  return async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(cookie && { cookie }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
}

const register = (api, email, extra = {}) => api('POST', '/auth/register', { email, name: 'Asha', password: 'correct-horse-1', ...extra });

test('registration grants ₹10,00,000 and ignores client-supplied balances or roles', async () => {
  const api = client();
  const r = await register(api, 'asha@example.com', { cashPaise: 999_999_999_999, role: 'admin' });
  assert.equal(r.status, 201);
  assert.equal(r.body.user.role, 'user');
  const p = await api('GET', '/portfolio');
  assert.equal(p.body.summary.cashPaise, 100_000_000);
  const dup = await register(client(), 'ASHA@example.com');
  assert.equal(dup.status, 409);
});

test('registration validates input', async () => {
  const api = client();
  assert.equal((await register(api, 'not-an-email')).status, 400);
  assert.equal((await api('POST', '/auth/register', { email: 'x@y.io', name: 'X Y', password: 'short' })).status, 400);
});

test('login, logout and protected routes', async () => {
  const api = client();
  assert.equal((await api('GET', '/portfolio')).status, 401);
  assert.equal((await api('POST', '/auth/login', { email: 'asha@example.com', password: 'wrong-password' })).status, 401);
  assert.equal((await api('POST', '/auth/login', { email: 'nobody@example.com', password: 'whatever-123' })).status, 401);
  const ok = await api('POST', '/auth/login', { email: 'asha@example.com', password: 'correct-horse-1' });
  assert.equal(ok.status, 200);
  assert.equal((await api('GET', '/auth/me')).body.user.email, 'asha@example.com');
  await api('POST', '/auth/logout', {});
  assert.equal((await api('GET', '/auth/me')).status, 401);
});

test('forged or tampered tokens are rejected', async () => {
  const forged = await fetch(`${base}/portfolio`, { headers: { cookie: 'tl_session=eyJhbGciOiJub25lIn0.eyJzdWIiOiIxIn0.' } });
  assert.equal(forged.status, 401);
});

test('profile update cannot change balances', async () => {
  const api = client();
  await register(api, 'bal@example.com');
  const r = await api('PATCH', '/auth/me', { name: 'Ravi', cashPaise: 1, initialCapitalPaise: 5, role: 'admin' });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.name, 'Ravi');
  assert.equal(r.body.user.role, 'user');
  const p = await api('GET', '/portfolio');
  assert.equal(p.body.summary.cashPaise, 100_000_000);
});

test('role-based access control on admin routes', async () => {
  const api = client();
  await register(api, 'plain@example.com');
  assert.equal((await api('GET', '/admin/stats')).status, 403);
  await User.updateOne({ email: 'plain@example.com' }, { role: 'admin' });
  await api('POST', '/auth/login', { email: 'plain@example.com', password: 'correct-horse-1' });
  assert.equal((await api('GET', '/admin/stats')).status, 200);
});

test('non-JSON state-changing requests are refused (CSRF guard)', async () => {
  const res = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'email=a' });
  assert.equal(res.status, 415);
});

test('orders over HTTP and isolation between users', async () => {
  const a = client();
  const b = client();
  await register(a, 'a@example.com');
  await register(b, 'b@example.com');
  const placed = await a('POST', '/orders', { symbol: 'TCS', side: 'BUY', type: 'MARKET', quantity: 2 });
  assert.equal(placed.status, 201);
  assert.equal(placed.body.order.status, 'FILLED');
  assert.equal((await a('POST', '/orders', { symbol: 'TCS', side: 'BUY', type: 'MARKET', quantity: 0 })).status, 400);
  const bOrders = await b('GET', '/orders');
  assert.equal(bOrders.body.total, 0, 'user B cannot see user A orders');
  const cancel = await b('POST', `/orders/${placed.body.order._id}/cancel`, {});
  assert.equal(cancel.status, 404);
  const trades = await a('GET', '/trades');
  assert.equal(trades.body.total, 1);
});

test('AI provider outage degrades gracefully', async () => {
  const api = client();
  await register(api, 'ai@example.com');
  await api('POST', '/orders', { symbol: 'INFY', side: 'BUY', type: 'MARKET', quantity: 1 });
  const sell = await api('POST', '/orders', { symbol: 'INFY', side: 'SELL', type: 'MARKET', quantity: 1 });
  const review = await api('POST', `/ai/trades/${sell.body.trade._id}/review`, {});
  assert.equal(review.status, 200);
  assert.equal(review.body.review, null);
  assert.ok(review.body.aiError);
  assert.equal(review.body.facts.quantity, 1);
  const convo = await api('POST', '/ai/conversations', {});
  const msg = await api('POST', `/ai/conversations/${convo.body.conversation._id}/messages`, { content: 'What is RSI?' });
  assert.equal(msg.status, 502);
  const after = await api('GET', `/ai/conversations/${convo.body.conversation._id}`);
  assert.equal(after.body.conversation.messages.length, 0, 'failed call leaves no orphan message');
});

test('watchlists: create, add, reorder, remove', async () => {
  const api = client();
  await register(api, 'w@example.com');
  const lists = await api('GET', '/watchlists');
  assert.equal(lists.body.watchlists.length, 1);
  const created = await api('POST', '/watchlists', { name: 'Banks' });
  const id = created.body.watchlist._id;
  await api('POST', `/watchlists/${id}/symbols`, { symbol: 'sbin' });
  await api('POST', `/watchlists/${id}/symbols`, { symbol: 'AXISBANK' });
  assert.equal((await api('POST', `/watchlists/${id}/symbols`, { symbol: 'SBIN' })).status, 409);
  assert.equal((await api('POST', `/watchlists/${id}/symbols`, { symbol: 'FAKE' })).status, 400);
  const re = await api('PATCH', `/watchlists/${id}`, { symbols: ['AXISBANK', 'SBIN'] });
  assert.deepEqual(re.body.watchlist.symbols, ['AXISBANK', 'SBIN']);
  assert.equal((await api('PATCH', `/watchlists/${id}`, { symbols: ['AXISBANK', 'TCS'] })).status, 400);
  const removed = await api('DELETE', `/watchlists/${id}/symbols/SBIN`);
  assert.deepEqual(removed.body.watchlist.symbols, ['AXISBANK']);
});

test('backtest and scenarios over HTTP', async () => {
  const api = client();
  await register(api, 'lab@example.com');
  const bt = await api('POST', '/lab/backtest', { symbol: 'RELIANCE', strategy: 'BREAKOUT', days: 365 });
  assert.equal(bt.status, 200);
  assert.equal(bt.body.dataSource, 'SIMULATED');
  assert.equal(bt.body.equity.length, 365);
  const sl = await api('POST', '/lab/scenarios/stop-loss', { entryPrice: 100, quantity: 10, stopLossPct: 5, priceFallPct: 10 });
  assert.equal(sl.body.lossWithStop, 50);
});
