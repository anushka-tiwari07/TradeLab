import { Router } from 'express';
import { AppError, int, oneOf, symbol as symbolField } from '../validation.js';
import { sma, rsi } from '../market/indicators.js';

export function marketRoutes({ market }) {
  const r = Router();

  r.get('/status', (_req, res) => res.json(market.getStatus()));

  r.get('/indices', (_req, res) => res.json({ indices: market.getIndices() }));

  // Stock directory with search, sector filter and sorting.
  r.get('/stocks', (req, res) => {
    const q = String(req.query.q ?? '').trim().toUpperCase();
    const sector = req.query.sector ? String(req.query.sector) : null;
    const sort = oneOf(req.query.sort ?? 'symbol', 'sort', ['symbol', 'ltp', 'changePct', 'volume']);
    const dir = req.query.dir === 'desc' ? -1 : 1;
    const key = { symbol: 'symbol', ltp: 'ltpPaise', changePct: 'changePct', volume: 'volume' }[sort];
    const info = new Map(market.listInstruments().map((i) => [i.symbol, i]));
    let rows = market.getQuotes();
    if (q) rows = rows.filter((s) => s.symbol.includes(q) || s.name.toUpperCase().includes(q));
    if (sector) rows = rows.filter((s) => s.sector === sector);
    rows.sort((a, b) => (a[key] > b[key] ? dir : a[key] < b[key] ? -dir : 0));
    res.json({
      stocks: rows.map((s) => ({ ...s, about: info.get(s.symbol)?.about })),
      sectors: [...new Set([...info.values()].map((i) => i.sector))].sort(),
    });
  });

  // Batch quotes for watchlists, e.g. /quotes?symbols=TCS,INFY
  r.get('/quotes', (req, res) => {
    const symbols = String(req.query.symbols ?? '').split(',').filter(Boolean).slice(0, 60).map((s) => symbolField(s));
    res.json({ quotes: symbols.filter(market.hasInstrument).map(market.getQuote) });
  });

  r.get('/stocks/:symbol', (req, res) => {
    const symbol = symbolField(req.params.symbol);
    if (!market.hasInstrument(symbol)) throw new AppError(404, 'NOT_FOUND', `Unknown symbol ${symbol}`);
    res.json({ instrument: market.getInstrument(symbol), quote: market.getQuote(symbol) });
  });

  // Daily OHLCV with indicators computed server-side (one implementation shared with the backtester).
  r.get('/stocks/:symbol/history', (req, res) => {
    const symbol = symbolField(req.params.symbol);
    if (!market.hasInstrument(symbol)) throw new AppError(404, 'NOT_FOUND', `Unknown symbol ${symbol}`);
    const days = int(req.query.days ?? 180, 'days', { min: 5, max: 730 });
    const warmup = 60;
    const all = market.getDailyHistory(symbol, days + warmup);
    const closes = all.map((c) => c.c);
    const sma20 = sma(closes, 20);
    const sma50 = sma(closes, 50);
    const rsi14 = rsi(closes, 14);
    const from = Math.max(0, all.length - days - 1);
    const round = (v) => (v === null ? null : Math.round(v));
    res.json({
      symbol,
      source: 'SIMULATED',
      candles: all.slice(from).map((c, i) => ({
        ...c,
        sma20: round(sma20[from + i]),
        sma50: round(sma50[from + i]),
        rsi14: rsi14[from + i] === null ? null : Math.round(rsi14[from + i] * 10) / 10,
      })),
    });
  });

  r.get('/stocks/:symbol/intraday', (req, res) => {
    const symbol = symbolField(req.params.symbol);
    if (!market.hasInstrument(symbol)) throw new AppError(404, 'NOT_FOUND', `Unknown symbol ${symbol}`);
    const interval = int(req.query.interval ?? 5, 'interval', { min: 1, max: 60 });
    res.json({ symbol, source: 'SIMULATED', interval, candles: market.getIntraday(symbol, interval) });
  });

  return r;
}
