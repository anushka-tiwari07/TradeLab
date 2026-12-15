import { Router } from 'express';
import mongoose from 'mongoose';
import { JournalEntry, Trade } from '../models.js';
import { AppError, oneOf, pagination, pricePaise, str, symbol as symbolField } from '../validation.js';

const round2 = (x) => Math.round(x * 100) / 100;

// Risk-reward from the recorded plan; direction-aware (works for long and short ideas).
export function riskReward(e) {
  if (!e.entryPaise || !e.stopLossPaise || !e.targetPaise) return null;
  const risk = Math.abs(e.entryPaise - e.stopLossPaise);
  const reward = Math.abs(e.targetPaise - e.entryPaise);
  const consistent = (e.targetPaise - e.entryPaise) * (e.entryPaise - e.stopLossPaise) > 0;
  return risk && consistent ? round2(reward / risk) : null;
}

const view = (e) => ({ ...e, riskReward: riskReward(e) });

export function journalRoutes() {
  const r = Router();

  async function readBody(req, partial) {
    const b = req.body;
    const out = {};
    const has = (k) => !partial || b[k] !== undefined;
    if (has('symbol')) out.symbol = symbolField(b.symbol);
    if (has('strategy')) out.strategy = str(b.strategy, 'strategy', { max: 80, required: false });
    if (has('reason')) out.reason = str(b.reason, 'reason', { max: 2000, required: false });
    if (has('expectedMove')) out.expectedMove = oneOf(b.expectedMove, 'expectedMove', ['UP', 'DOWN', 'SIDEWAYS'], { required: false });
    if (has('outcome')) out.outcome = oneOf(b.outcome ?? 'OPEN', 'outcome', ['OPEN', 'WIN', 'LOSS', 'BREAKEVEN']);
    if (has('observations')) out.observations = str(b.observations, 'observations', { max: 4000, required: false });
    if (has('lessons')) out.lessons = str(b.lessons, 'lessons', { max: 4000, required: false });
    for (const [k, field] of [['entryPrice', 'entryPaise'], ['exitPrice', 'exitPaise'], ['stopLoss', 'stopLossPaise'], ['target', 'targetPaise']]) {
      if (has(k)) out[field] = pricePaise(b[k], k, { required: false });
    }
    if (!partial && b.tradeId) {
      if (!mongoose.isValidObjectId(b.tradeId)) throw new AppError(400, 'VALIDATION_ERROR', 'tradeId is invalid');
      const trade = await Trade.findOne({ _id: b.tradeId, user: req.user.id }).lean();
      if (!trade) throw new AppError(404, 'NOT_FOUND', 'Trade not found');
      out.trade = trade._id;
      out.symbol = trade.symbol;
      // Pre-fill from the actual execution so the journal cannot misstate the trade.
      if (trade.side === 'BUY') out.entryPaise ??= trade.pricePaise;
      else {
        out.exitPaise ??= trade.pricePaise;
        out.entryPaise ??= Math.round(trade.costBasisPaise / trade.qty / 5) * 5;
      }
    }
    return out;
  }

  async function own(req) {
    if (!mongoose.isValidObjectId(req.params.id)) throw new AppError(404, 'NOT_FOUND', 'Journal entry not found');
    const e = await JournalEntry.findOne({ _id: req.params.id, user: req.user.id });
    if (!e) throw new AppError(404, 'NOT_FOUND', 'Journal entry not found');
    return e;
  }

  r.get('/', async (req, res) => {
    const { page, limit, skip } = pagination(req.query);
    const filter = { user: req.user.id };
    if (req.query.symbol) filter.symbol = symbolField(req.query.symbol);
    if (req.query.outcome) filter.outcome = oneOf(req.query.outcome, 'outcome', ['OPEN', 'WIN', 'LOSS', 'BREAKEVEN']);
    const [entries, total] = await Promise.all([
      JournalEntry.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('trade', 'side qty pricePaise realizedPaise executedAt').lean(),
      JournalEntry.countDocuments(filter),
    ]);
    res.json({ entries: entries.map(view), page, limit, total });
  });

  r.post('/', async (req, res) => {
    const data = await readBody(req, false);
    if (!data.symbol) throw new AppError(400, 'VALIDATION_ERROR', 'symbol is required');
    if (data.trade && (await JournalEntry.exists({ user: req.user.id, trade: data.trade }))) {
      throw new AppError(409, 'JOURNAL_EXISTS', 'This trade already has a journal entry. Open it from the journal list to edit it.');
    }
    const entry = await JournalEntry.create({ ...data, user: req.user.id });
    res.status(201).json({ entry: view(entry.toObject()) });
  });

  r.patch('/:id', async (req, res) => {
    const entry = await own(req);
    const data = await readBody(req, true);
    delete data.symbol; // the instrument of an entry does not change
    entry.set(data);
    await entry.save();
    res.json({ entry: view(entry.toObject()) });
  });

  r.delete('/:id', async (req, res) => {
    await (await own(req)).deleteOne();
    res.json({ ok: true });
  });

  return r;
}
