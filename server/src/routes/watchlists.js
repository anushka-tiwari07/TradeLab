import { Router } from 'express';
import mongoose from 'mongoose';
import { Watchlist } from '../models.js';
import { AppError, str, symbol as symbolField } from '../validation.js';

const MAX_LISTS = 10;
const MAX_SYMBOLS = 50;

export function watchlistRoutes({ market }) {
  const r = Router();

  async function own(req) {
    if (!mongoose.isValidObjectId(req.params.id)) throw new AppError(404, 'NOT_FOUND', 'Watchlist not found');
    const list = await Watchlist.findOne({ _id: req.params.id, user: req.user.id });
    if (!list) throw new AppError(404, 'NOT_FOUND', 'Watchlist not found');
    return list;
  }

  function tradable(sym) {
    const s = symbolField(sym);
    if (!market.hasInstrument(s)) throw new AppError(400, 'INVALID_SYMBOL', `${s} is not a tradable symbol`);
    return s;
  }

  r.get('/', async (req, res) => {
    res.json({ watchlists: await Watchlist.find({ user: req.user.id }).sort({ createdAt: 1 }).lean() });
  });

  r.post('/', async (req, res) => {
    const name = str(req.body.name, 'name', { min: 1, max: 40 });
    if ((await Watchlist.countDocuments({ user: req.user.id })) >= MAX_LISTS) {
      throw new AppError(400, 'LIMIT_REACHED', `You can have at most ${MAX_LISTS} watchlists`);
    }
    res.status(201).json({ watchlist: await Watchlist.create({ user: req.user.id, name, symbols: [] }) });
  });

  // Rename and/or reorder. A reorder must contain exactly the same symbols.
  r.patch('/:id', async (req, res) => {
    const list = await own(req);
    if (req.body.name !== undefined) list.name = str(req.body.name, 'name', { min: 1, max: 40 });
    if (req.body.symbols !== undefined) {
      if (!Array.isArray(req.body.symbols)) throw new AppError(400, 'VALIDATION_ERROR', 'symbols must be an array');
      const next = req.body.symbols.map(symbolField);
      const same = next.length === list.symbols.length && new Set(next).size === next.length && next.every((s) => list.symbols.includes(s));
      if (!same) throw new AppError(400, 'VALIDATION_ERROR', 'Reorder must contain exactly the existing symbols');
      list.symbols = next;
    }
    await list.save();
    res.json({ watchlist: list });
  });

  r.delete('/:id', async (req, res) => {
    const list = await own(req);
    await list.deleteOne();
    res.json({ ok: true });
  });

  r.post('/:id/symbols', async (req, res) => {
    const symbol = tradable(req.body.symbol);
    // Atomic add: only if absent and under the size cap.
    const updated = await Watchlist.findOneAndUpdate(
      { _id: (await own(req))._id, symbols: { $ne: symbol }, [`symbols.${MAX_SYMBOLS - 1}`]: { $exists: false } },
      { $push: { symbols: symbol } },
      { new: true }
    );
    if (!updated) throw new AppError(409, 'CANNOT_ADD', `${symbol} is already in this watchlist or the list is full`);
    res.json({ watchlist: updated });
  });

  r.delete('/:id/symbols/:symbol', async (req, res) => {
    const list = await own(req);
    const updated = await Watchlist.findByIdAndUpdate(list._id, { $pull: { symbols: symbolField(req.params.symbol) } }, { new: true });
    res.json({ watchlist: updated });
  });

  return r;
}
