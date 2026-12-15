// Deterministic trading insights. Every number and every detected pattern comes from here;
// the LLM only explains these results in words (see ai.js).

const round2 = (x) => Math.round(x * 100) / 100;
const pct = (a, b) => (b ? round2((a / b) * 100) : 0);
const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const hours = (ms) => round2(ms / 3_600_000);

export const MIN_TRADES_FOR_PATTERNS = 5;

// ---------- Trade review facts ----------
export function tradeReviewFacts({ sell, durations, journal, trades }) {
  const entryPaise = sell.costBasisPaise / sell.qty;
  const exitPaise = sell.pricePaise;
  const hold = durations.get(String(sell._id)) ?? { holdMs: 0, firstBuyAt: null };
  const entryTrade = trades.find((t) => t.side === 'BUY' && t.symbol === sell.symbol && new Date(t.executedAt).getTime() === hold.firstBuyAt);
  const accountAtEntry = entryTrade?.context?.portfolioValuePaise ?? null;

  const facts = {
    symbol: sell.symbol,
    quantity: sell.qty,
    entryPrice: round2(entryPaise / 100),
    exitPrice: round2(exitPaise / 100),
    profitLoss: round2(sell.realizedPaise / 100),
    profitLossPct: pct(sell.realizedPaise, sell.costBasisPaise),
    holdingHours: hours(hold.holdMs),
    positionSizePctOfAccount: accountAtEntry ? pct(sell.costBasisPaise, accountAtEntry) : null,
    strategy: journal?.strategy ?? null,
    entryReason: journal?.reason ?? null,
    expectedMove: journal?.expectedMove ?? null,
    stopLoss: journal?.stopLossPaise ? round2(journal.stopLossPaise / 100) : null,
    target: journal?.targetPaise ? round2(journal.targetPaise / 100) : null,
    plannedRiskReward: null,
    realizedRMultiple: null,
    capitalAtRiskPct: null,
    stopRespected: null,
    targetReached: null,
    journalLinked: Boolean(journal),
  };

  const stop = journal?.stopLossPaise;
  const target = journal?.targetPaise;
  if (stop && stop < entryPaise) {
    const riskPerShare = entryPaise - stop;
    facts.realizedRMultiple = round2((exitPaise - entryPaise) / riskPerShare);
    facts.stopRespected = exitPaise >= stop;
    if (accountAtEntry) facts.capitalAtRiskPct = pct(riskPerShare * sell.qty, accountAtEntry);
    if (target && target > entryPaise) facts.plannedRiskReward = round2((target - entryPaise) / riskPerShare);
  }
  if (target) facts.targetReached = exitPaise >= target;

  // Rule-based observations that do not need an LLM.
  const notes = [];
  if (!facts.journalLinked) notes.push('No journal entry was linked to this trade, so the plan (stop-loss, target, reason) cannot be evaluated.');
  if (facts.journalLinked && !stop) notes.push('No stop-loss was recorded. Without one, the maximum planned loss was undefined.');
  if (facts.plannedRiskReward !== null && facts.plannedRiskReward < 1.5) notes.push(`Planned reward-to-risk was ${facts.plannedRiskReward}:1, below the common 1.5:1 to 2:1 guideline.`);
  if (facts.stopRespected === false) notes.push('The exit price was below the planned stop-loss: the loss exceeded the plan.');
  if (facts.capitalAtRiskPct !== null && facts.capitalAtRiskPct > 2) notes.push(`About ${facts.capitalAtRiskPct}% of the account was at risk, above the common 1–2% per-trade guideline.`);
  if (facts.positionSizePctOfAccount !== null && facts.positionSizePctOfAccount > 25) notes.push(`The position was ${facts.positionSizePctOfAccount}% of the account at entry, a concentrated position.`);
  return { facts, notes };
}

// ---------- Behavioural pattern detection ----------
const RULES = {
  CHASING: {
    title: 'Buying after large intraday gains',
    explanation: 'A large share of your buys happened when the stock was already up sharply on the day. Entering after a big move means buying at a price others have already pushed up.',
    consequences: 'Entries far above the day\'s open leave less room before a normal pullback turns the trade into a loss, and stop-losses end up wider.',
    recommendations: ['Before buying, compare the price with the day\'s open and recent range.', 'Decide entry levels in advance and record them in the journal.', 'Consider limit orders at planned levels instead of market orders after a jump.'],
  },
  ASYMMETRIC_EXITS: {
    title: 'Winners closed faster than losers',
    explanation: 'On average you held losing trades much longer than winning ones.',
    consequences: 'If profits are taken quickly while losses are left to grow, a decent win rate can still produce a net loss.',
    recommendations: ['Set a stop-loss and a target before entry and journal them.', 'Review losing trades: was the original reason for entry still valid when you held on?', 'Compare average win size with average loss size each week.'],
  },
  CONCENTRATION: {
    title: 'Concentration in one stock',
    explanation: 'One holding makes up a large share of your total account value.',
    consequences: 'A single company-specific event can move your whole account. Diversification reduces that dependency.',
    recommendations: ['Use the Scenario Simulator to see how a 10% fall in this stock affects your account.', 'Set a maximum position size, for example 10–20% of the account.'],
  },
  OVERSIZED_POSITIONS: {
    title: 'Large position sizes',
    explanation: 'Several buys used a large fraction of the account in a single trade.',
    consequences: 'With large positions, a few losing trades can cause a deep drawdown that takes much larger gains to recover.',
    recommendations: ['Size positions from risk: (account × risk %) ÷ (entry − stop).', 'Keep the risk per trade around 1–2% of the account while learning.'],
  },
  HIGH_FREQUENCY: {
    title: 'Very frequent trading',
    explanation: 'You placed many trades per active day.',
    consequences: 'In real markets every trade pays brokerage, taxes and slippage. Frequent trading needs a clear edge to overcome those costs.',
    recommendations: ['Write a one-line reason in the journal before each trade.', 'Backtest your idea in the Strategy Lab with transaction costs switched on.'],
  },
  NO_STOP_LOSS: {
    title: 'Stop-losses rarely planned',
    explanation: 'Most of your journal entries do not record a stop-loss.',
    consequences: 'Without a predefined exit, the size of a loss is decided under pressure rather than in advance.',
    recommendations: ['Make the stop-loss a required part of your pre-trade plan.', 'Use the stop-loss scenario to see how a stop changes the worst-case loss.'],
  },
};

export function detectPatterns({ trades, durations, portfolio, journals }) {
  const buys = trades.filter((t) => t.side === 'BUY');
  const sells = trades.filter((t) => t.side === 'SELL');
  const result = { tradesAnalyzed: trades.length, minimumTrades: MIN_TRADES_FOR_PATTERNS, sufficient: trades.length >= MIN_TRADES_FOR_PATTERNS, patterns: [], notEvaluated: [] };
  if (!result.sufficient) return result;

  const add = (id, evidence, metrics) => result.patterns.push({ id, ...RULES[id], evidence, metrics });
  const skip = (id, reason) => result.notEvaluated.push({ id, title: RULES[id].title, reason });

  // 1. Chasing intraday gains
  const buysWithCtx = buys.filter((t) => typeof t.context?.changePct === 'number');
  if (buysWithCtx.length >= 5) {
    const chased = buysWithCtx.filter((t) => t.context.changePct >= 2);
    if (chased.length / buysWithCtx.length >= 0.4) {
      add('CHASING', [
        `${chased.length} of ${buysWithCtx.length} buys (${pct(chased.length, buysWithCtx.length)}%) were placed when the stock was already up 2% or more on the day.`,
        ...chased.slice(-3).map((t) => `${t.symbol} bought at ${rupees(t.pricePaise)} when it was up ${t.context.changePct}% on the day.`),
      ], { chasedBuys: chased.length, buys: buysWithCtx.length });
    }
  } else skip('CHASING', 'Needs at least 5 buy trades.');

  // 2. Asymmetric exits
  const wins = sells.filter((t) => t.realizedPaise > 0);
  const losses = sells.filter((t) => t.realizedPaise < 0);
  if (wins.length >= 3 && losses.length >= 3) {
    const avgHold = (arr) => arr.reduce((s, t) => s + (durations.get(String(t._id))?.holdMs ?? 0), 0) / arr.length;
    const winHold = avgHold(wins);
    const lossHold = avgHold(losses);
    if (winHold > 0 && lossHold >= 2 * winHold) {
      const avgWin = wins.reduce((s, t) => s + t.realizedPaise, 0) / wins.length;
      const avgLoss = losses.reduce((s, t) => s + t.realizedPaise, 0) / losses.length;
      add('ASYMMETRIC_EXITS', [
        `Average holding time: ${hours(winHold)} h for ${wins.length} winning trades vs ${hours(lossHold)} h for ${losses.length} losing trades.`,
        `Average win ${rupees(avgWin)} vs average loss ${rupees(Math.abs(avgLoss))}.`,
      ], { winHoldHours: hours(winHold), lossHoldHours: hours(lossHold) });
    }
  } else skip('ASYMMETRIC_EXITS', 'Needs at least 3 winning and 3 losing closed trades.');

  // 3. Concentration (current portfolio)
  const total = portfolio.summary.totalValuePaise;
  const top = portfolio.holdings[0];
  if (top && pct(top.currentValuePaise, total) >= 40) {
    add('CONCENTRATION', [`${top.symbol} is ${pct(top.currentValuePaise, total)}% of your total account value (${rupees(top.currentValuePaise)} of ${rupees(total)}).`], { symbol: top.symbol, sharePct: pct(top.currentValuePaise, total) });
  }

  // 4. Oversized positions
  const sized = buys.filter((t) => t.context?.portfolioValuePaise);
  if (sized.length >= 5) {
    const big = sized.filter((t) => t.valuePaise / t.context.portfolioValuePaise >= 0.25);
    if (big.length >= 3 && big.length / sized.length >= 0.3) {
      add('OVERSIZED_POSITIONS', [
        `${big.length} of ${sized.length} buys used 25% or more of the account.`,
        ...big.slice(-3).map((t) => `${t.symbol}: ${rupees(t.valuePaise)} = ${pct(t.valuePaise, t.context.portfolioValuePaise)}% of the account.`),
      ], { oversized: big.length, buys: sized.length });
    }
  } else skip('OVERSIZED_POSITIONS', 'Needs at least 5 buy trades.');

  // 5. Very frequent trading
  const perDay = new Map();
  for (const t of trades) {
    const d = new Date(t.executedAt).toISOString().slice(0, 10);
    perDay.set(d, (perDay.get(d) ?? 0) + 1);
  }
  const days = perDay.size;
  const avgPerDay = trades.length / days;
  const busiest = Math.max(...perDay.values());
  if ((days >= 3 && avgPerDay >= 10) || busiest >= 25) {
    add('HIGH_FREQUENCY', [`${trades.length} trades over ${days} active day(s): ${round2(avgPerDay)} per day; busiest day had ${busiest}.`], { avgPerDay: round2(avgPerDay), busiest });
  }

  // 6. Stop-loss planning
  if (journals.length >= 5) {
    const missing = journals.filter((j) => !j.stopLossPaise);
    if (missing.length / journals.length >= 0.6) {
      add('NO_STOP_LOSS', [`${missing.length} of ${journals.length} journal entries have no stop-loss recorded.`], { missing: missing.length, journals: journals.length });
    }
  } else skip('NO_STOP_LOSS', 'Needs at least 5 journal entries.');

  return result;
}
