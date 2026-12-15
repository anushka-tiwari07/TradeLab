// Read-side portfolio calculations: valuation, P&L, analytics. Never mutates balances.
import { User, Holding, Trade, Snapshot } from '../models.js';

// ---------- pure helpers (unit-tested) ----------

// FIFO lot matching per symbol. Returns, for every SELL trade id, the quantity-weighted holding time.
// Realized P&L uses the average-cost method (Indian broker convention); FIFO is used only for time held.
export function holdingDurations(trades) {
  const lots = new Map();
  const result = new Map();
  for (const t of trades) {
    const queue = lots.get(t.symbol) ?? [];
    lots.set(t.symbol, queue);
    const at = new Date(t.executedAt).getTime();
    if (t.side === 'BUY') {
      queue.push({ qty: t.qty, at });
      continue;
    }
    let remaining = t.qty;
    let weighted = 0;
    let firstBuyAt = null;
    while (remaining > 0 && queue.length) {
      const lot = queue[0];
      const used = Math.min(lot.qty, remaining);
      firstBuyAt ??= lot.at;
      weighted += used * (at - lot.at);
      lot.qty -= used;
      remaining -= used;
      if (lot.qty === 0) queue.shift();
    }
    const matched = t.qty - remaining;
    result.set(String(t._id), { holdMs: matched ? weighted / matched : 0, firstBuyAt });
  }
  return result;
}

// Largest peak-to-trough fall, as a percentage of the peak.
export function maxDrawdownPct(values) {
  let peak = -Infinity;
  let worst = 0;
  for (const v of values) {
    peak = Math.max(peak, v);
    if (peak > 0) worst = Math.max(worst, (peak - v) / peak);
  }
  return Math.round(worst * 10_000) / 100;
}

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const pct = (num, den) => (den ? Math.round((num / den) * 10_000) / 100 : 0);

// ---------- service ----------

export function createPortfolioService({ market }) {
  async function getPortfolio(userId) {
    const [user, holdings] = await Promise.all([User.findById(userId).lean(), Holding.find({ user: userId }).lean()]);
    const rows = holdings
      .filter((h) => h.qty > 0)
      .map((h) => {
        const q = market.getQuote(h.symbol);
        const currentValuePaise = q.ltpPaise * h.qty;
        return {
          symbol: h.symbol,
          name: q.name,
          sector: q.sector,
          qty: h.qty,
          reservedQty: h.reservedQty,
          avgPricePaise: h.investedPaise / h.qty, // display only; may be fractional
          ltpPaise: q.ltpPaise,
          investedPaise: h.investedPaise,
          currentValuePaise,
          unrealizedPaise: currentValuePaise - h.investedPaise,
          unrealizedPct: pct(currentValuePaise - h.investedPaise, h.investedPaise),
          realizedPaise: h.realizedPaise,
          dayChangePct: q.changePct, // the stock's price change today (not P&L on today's purchases)
        };
      })
      .sort((a, b) => b.currentValuePaise - a.currentValuePaise);

    const sum = (arr, key) => arr.reduce((s, r) => s + r[key], 0);
    const investedPaise = sum(rows, 'investedPaise');
    const holdingsValuePaise = sum(rows, 'currentValuePaise');
    const totalValuePaise = user.cashPaise + user.blockedPaise + holdingsValuePaise;
    const totalReturnPaise = totalValuePaise - user.initialCapitalPaise;
    return {
      summary: {
        cashPaise: user.cashPaise,
        blockedPaise: user.blockedPaise,
        investedPaise,
        holdingsValuePaise,
        totalValuePaise,
        unrealizedPaise: holdingsValuePaise - investedPaise,
        realizedPaise: holdings.reduce((s, h) => s + h.realizedPaise, 0),
        initialCapitalPaise: user.initialCapitalPaise,
        totalReturnPaise,
        totalReturnPct: pct(totalReturnPaise, user.initialCapitalPaise),
      },
      holdings: rows,
      closedPositions: holdings
        .filter((h) => h.qty === 0 && h.realizedPaise !== 0)
        .map((h) => ({ symbol: h.symbol, realizedPaise: h.realizedPaise })),
    };
  }

  async function recordSnapshot(userId) {
    const { summary } = await getPortfolio(userId);
    await Snapshot.create({ user: userId, valuePaise: summary.totalValuePaise });
  }

  // Periodic job: snapshot every user who has an open position (their value is changing).
  async function snapshotActiveUsers() {
    const ids = await Holding.distinct('user', { qty: { $gt: 0 } });
    for (const id of ids) await recordSnapshot(id);
    return ids.length;
  }

  async function getHistory(userId, maxPoints = 300) {
    const snaps = await Snapshot.find({ user: userId }).sort({ at: 1 }).select('at valuePaise -_id').lean();
    if (snaps.length <= maxPoints) return snaps;
    const step = snaps.length / maxPoints;
    const sampled = Array.from({ length: maxPoints }, (_, i) => snaps[Math.floor(i * step)]);
    sampled[sampled.length - 1] = snaps[snaps.length - 1];
    return sampled;
  }

  async function getAnalytics(userId) {
    const [trades, portfolio, snaps] = await Promise.all([
      Trade.find({ user: userId }).sort({ executedAt: 1, _id: 1 }).lean(),
      getPortfolio(userId),
      Snapshot.find({ user: userId }).sort({ at: 1 }).select('valuePaise').lean(),
    ]);
    const sells = trades.filter((t) => t.side === 'SELL');
    const wins = sells.filter((t) => t.realizedPaise > 0);
    const losses = sells.filter((t) => t.realizedPaise < 0);
    const durations = holdingDurations(trades);
    const holdTimes = sells.map((t) => durations.get(String(t._id))?.holdMs ?? 0);

    // Per-symbol total P&L = realized (all time) + unrealized (open position).
    const bySymbol = new Map();
    const holdings = await Holding.find({ user: userId }).lean();
    for (const h of holdings) bySymbol.set(h.symbol, h.realizedPaise);
    for (const r of portfolio.holdings) bySymbol.set(r.symbol, (bySymbol.get(r.symbol) ?? 0) + r.unrealizedPaise);
    const ranked = [...bySymbol.entries()].map(([symbol, pnlPaise]) => ({ symbol, pnlPaise })).sort((a, b) => b.pnlPaise - a.pnlPaise);

    const activeDays = new Set(trades.map((t) => new Date(t.executedAt).toISOString().slice(0, 10))).size;
    const { summary } = portfolio;
    const allocation = [
      ...portfolio.holdings.map((h) => ({ label: h.symbol, valuePaise: h.currentValuePaise })),
      { label: 'Cash', valuePaise: summary.cashPaise + summary.blockedPaise },
    ].map((a) => ({ ...a, pct: pct(a.valuePaise, summary.totalValuePaise) }));

    return {
      totalTrades: trades.length,
      buyTrades: trades.length - sells.length,
      closedTrades: sells.length,
      winningTrades: wins.length,
      losingTrades: losses.length,
      winRatePct: pct(wins.length, wins.length + losses.length),
      avgWinPaise: wins.length ? Math.round(mean(wins.map((t) => t.realizedPaise))) : null,
      avgLossPaise: losses.length ? Math.round(mean(losses.map((t) => t.realizedPaise))) : null,
      bestStock: ranked[0] ?? null,
      worstStock: ranked.length > 1 ? ranked[ranked.length - 1] : null,
      avgHoldingMs: holdTimes.length ? Math.round(mean(holdTimes)) : null,
      maxDrawdownPct: snaps.length > 1 ? maxDrawdownPct(snaps.map((s) => s.valuePaise)) : null,
      activeDays,
      tradesPerActiveDay: activeDays ? Math.round((trades.length / activeDays) * 100) / 100 : 0,
      allocation,
      pnlBySymbol: ranked,
    };
  }

  return { getPortfolio, recordSnapshot, snapshotActiveUsers, getHistory, getAnalytics };
}
