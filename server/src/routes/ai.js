// TradeLab AI. Pattern: compute facts deterministically -> ask the LLM to explain them.
// The LLM never sees raw requests from the client; it sees numbers the server calculated itself.
import { Router } from 'express';
import mongoose from 'mongoose';
import { Conversation, JournalEntry, Trade, User } from '../models.js';
import { AppError, str } from '../validation.js';
import { aiLimiter } from '../middleware.js';
import { prompts } from '../services/ai.js';
import { holdingDurations } from '../services/portfolio.js';
import { detectPatterns, tradeReviewFacts } from '../services/insights.js';
import { backtestFromMarket } from '../services/backtest.js';
import { parseBacktest, runScenario } from './lab.js';

const MAX_HISTORY = 20; // messages of context sent to the model
const AI_ERRORS = new Set(['AI_UNAVAILABLE', 'AI_ERROR', 'AI_BAD_OUTPUT']);

export function aiRoutes({ ai, market, portfolio }) {
  const r = Router();

  r.get('/status', (_req, res) => res.json({ available: ai.available, model: ai.available ? ai.model : null }));

  // ---------- Trade review ----------
  r.post('/trades/:id/review', aiLimiter, async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw new AppError(404, 'NOT_FOUND', 'Trade not found');
    const sell = await Trade.findOne({ _id: req.params.id, user: req.user.id });
    if (!sell) throw new AppError(404, 'NOT_FOUND', 'Trade not found');
    if (sell.side !== 'SELL') throw new AppError(400, 'NOT_CLOSED', 'Reviews are available for closing (SELL) trades');

    const trades = await Trade.find({ user: req.user.id, executedAt: { $lte: sell.executedAt } }).sort({ executedAt: 1, _id: 1 }).lean();
    const durations = holdingDurations(trades);
    // Plan lookup: journal on this sell, else the latest journal for an earlier buy of the same symbol.
    const buyIds = trades.filter((t) => t.side === 'BUY' && t.symbol === sell.symbol).map((t) => t._id);
    const journal =
      (await JournalEntry.findOne({ user: req.user.id, trade: sell._id }).lean()) ??
      (await JournalEntry.findOne({ user: req.user.id, trade: { $in: buyIds } }).sort({ createdAt: -1 }).lean());
    const { facts, notes } = tradeReviewFacts({ sell, durations, journal, trades });

    if (sell.review && !req.body.refresh) return res.json({ facts, notes, review: sell.review, cached: true });
    try {
      const review = await ai.completeJSON({
        system: prompts.tradeReview,
        input: { facts, ruleBasedNotes: notes },
        keys: ['summary', 'wentWell', 'improve', 'positionSizing', 'riskReward', 'concepts', 'lessons'],
        maxTokens: 1500,
      });
      sell.review = { ...review, generatedAt: new Date() };
      await sell.save();
      res.json({ facts, notes, review: sell.review, cached: false });
    } catch (err) {
      if (!AI_ERRORS.has(err.code)) throw err;
      // Degrade gracefully: the deterministic part is still useful.
      res.json({ facts, notes, review: null, aiError: err.message });
    }
  });

  // ---------- Mistake detector ----------
  async function patternsFor(userId) {
    const [trades, journals, p] = await Promise.all([
      Trade.find({ user: userId }).sort({ executedAt: 1, _id: 1 }).lean(),
      JournalEntry.find({ user: userId }).lean(),
      portfolio.getPortfolio(userId),
    ]);
    return detectPatterns({ trades, durations: holdingDurations(trades), portfolio: p, journals });
  }

  r.get('/mistakes', async (req, res) => res.json(await patternsFor(req.user.id)));

  r.post('/mistakes/explain', aiLimiter, async (req, res) => {
    const result = await patternsFor(req.user.id);
    if (!result.patterns.length) throw new AppError(400, 'NOTHING_TO_EXPLAIN', 'No patterns were detected, so there is nothing to explain yet');
    const input = result.patterns.map(({ title, evidence }) => ({ title, evidence }));
    const text = await ai.complete({ system: prompts.mistakes, messages: [{ role: 'user', content: JSON.stringify(input) }], maxTokens: 900 });
    res.json({ explanation: text });
  });

  // ---------- Explainers (server recomputes the numbers; client input is only parameters) ----------
  r.post('/explain/backtest', aiLimiter, async (req, res) => {
    const result = backtestFromMarket(market, parseBacktest(market, req.body));
    const input = {
      strategy: result.strategyLabel,
      parameters: result.input.params,
      symbol: result.input.symbol,
      period: result.period,
      transactionCostPctPerSide: result.input.costPct,
      metrics: result.metrics,
      lastTrades: result.trades.slice(-12),
    };
    const text = await ai.complete({ system: prompts.backtest, messages: [{ role: 'user', content: JSON.stringify(input) }], maxTokens: 1000 });
    res.json({ explanation: text });
  });

  r.post('/explain/scenario/:kind', aiLimiter, async (req, res) => {
    const result = await runScenario({ market, portfolio }, req.user.id, req.params.kind, req.body);
    const text = await ai.complete({ system: prompts.scenario, messages: [{ role: 'user', content: JSON.stringify(result) }], maxTokens: 700 });
    res.json({ explanation: text });
  });

  // ---------- Mentor conversations ----------
  async function ownConversation(req) {
    if (!mongoose.isValidObjectId(req.params.id)) throw new AppError(404, 'NOT_FOUND', 'Conversation not found');
    const c = await Conversation.findOne({ _id: req.params.id, user: req.user.id });
    if (!c) throw new AppError(404, 'NOT_FOUND', 'Conversation not found');
    return c;
  }

  r.get('/conversations', async (req, res) => {
    const list = await Conversation.find({ user: req.user.id }).sort({ updatedAt: -1 }).limit(50).select('title updatedAt').lean();
    res.json({ conversations: list });
  });

  r.post('/conversations', async (req, res) => {
    const title = str(req.body.title, 'title', { max: 100, required: false }) ?? 'New conversation';
    res.status(201).json({ conversation: await Conversation.create({ user: req.user.id, title, messages: [] }) });
  });

  r.get('/conversations/:id', async (req, res) => res.json({ conversation: await ownConversation(req) }));

  r.delete('/conversations/:id', async (req, res) => {
    await (await ownConversation(req)).deleteOne();
    res.json({ ok: true });
  });

  r.post('/conversations/:id/messages', aiLimiter, async (req, res) => {
    const content = str(req.body.content, 'content', { min: 1, max: 4000 });
    const convo = await ownConversation(req);
    const user = await User.findById(req.user.id).lean();
    const history = convo.messages.slice(-MAX_HISTORY).map(({ role, content: c }) => ({ role, content: c }));
    const reply = await ai.complete({
      system: prompts.mentor(user.experienceLevel),
      messages: [...history, { role: 'user', content }],
      maxTokens: 1200,
    });
    // Both messages are stored only after a successful reply, so a failed call leaves no orphan.
    convo.messages.push({ role: 'user', content }, { role: 'assistant', content: reply });
    if (convo.title === 'New conversation') convo.title = content.slice(0, 60);
    await convo.save();
    res.json({ conversation: convo });
  });

  return r;
}
