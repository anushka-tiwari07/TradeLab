// Thin HTTP layer over the trading engine and portfolio service. No money maths in here.
import { Router } from 'express';
import mongoose from 'mongoose';
import { Order, Trade } from '../models.js';
import { AppError, oneOf, pagination, symbol as symbolField } from '../validation.js';

export function tradingRoutes({ engine, portfolio }) {
  const r = Router();

  r.post('/orders', async (req, res) => {
    const result = await engine.placeOrder(req.user.id, req.body);
    res.status(result.duplicate ? 200 : 201).json(result);
  });

  r.get('/orders', async (req, res) => {
    const { page, limit, skip } = pagination(req.query);
    const filter = { user: req.user.id };
    if (req.query.status) filter.status = oneOf(req.query.status, 'status', ['OPEN', 'FILLED', 'CANCELLED', 'REJECTED']);
    if (req.query.side) filter.side = oneOf(req.query.side, 'side', ['BUY', 'SELL']);
    if (req.query.symbol) filter.symbol = symbolField(req.query.symbol);
    const sortKey = oneOf(req.query.sort ?? 'createdAt', 'sort', ['createdAt', 'symbol', 'qty', 'status']);
    const dir = req.query.dir === 'asc' ? 1 : -1;
    const [orders, total] = await Promise.all([
      Order.find(filter).sort({ [sortKey]: dir, _id: dir }).skip(skip).limit(limit).lean(),
      Order.countDocuments(filter),
    ]);
    res.json({ orders, page, limit, total });
  });

  r.post('/orders/:id/cancel', async (req, res) => {
    res.json({ order: await engine.cancelOrder(req.user.id, req.params.id) });
  });

  r.get('/trades', async (req, res) => {
    const { page, limit, skip } = pagination(req.query);
    const filter = { user: req.user.id };
    if (req.query.symbol) filter.symbol = symbolField(req.query.symbol);
    if (req.query.side) filter.side = oneOf(req.query.side, 'side', ['BUY', 'SELL']);
    const [trades, total] = await Promise.all([
      Trade.find(filter).sort({ executedAt: -1 }).skip(skip).limit(limit).select('-review').lean(),
      Trade.countDocuments(filter),
    ]);
    res.json({ trades, page, limit, total });
  });

  r.get('/trades/:id', async (req, res) => {
    const trade = mongoose.isValidObjectId(req.params.id) && (await Trade.findOne({ _id: req.params.id, user: req.user.id }).select('-review').lean());
    if (!trade) throw new AppError(404, 'NOT_FOUND', 'Trade not found');
    res.json({ trade });
  });

  r.get('/portfolio', async (req, res) => res.json(await portfolio.getPortfolio(req.user.id)));
  r.get('/portfolio/analytics', async (req, res) => res.json(await portfolio.getAnalytics(req.user.id)));
  r.get('/portfolio/history', async (req, res) => res.json({ points: await portfolio.getHistory(req.user.id) }));

  return r;
}
