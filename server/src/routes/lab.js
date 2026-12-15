// Strategy Lab and Scenario Simulator: pure calculations, no AI involved.
import { Router } from 'express';
import { AppError, symbol as symbolField } from '../validation.js';
import { STRATEGIES, backtestFromMarket, validateBacktestInput } from '../services/backtest.js';
import { priceShock, riskScenario, stopLossScenario } from '../services/scenarios.js';

export function parseBacktest(market, body) {
  const input = validateBacktestInput(body);
  input.symbol = symbolField(body.symbol);
  if (!market.hasInstrument(input.symbol)) throw new AppError(400, 'INVALID_SYMBOL', `${input.symbol} is not a tradable symbol`);
  return input;
}

export function runScenario({ market, portfolio }, userId, kind, body) {
  if (kind === 'shock') return portfolio.getPortfolio(userId).then((p) => priceShock(p, body));
  if (kind === 'stop-loss') return stopLossScenario(body);
  if (kind === 'risk') return riskScenario(market, body);
  throw new AppError(404, 'NOT_FOUND', 'Unknown scenario');
}

export function labRoutes({ market, portfolio }) {
  const r = Router();

  r.get('/strategies', (_req, res) => {
    res.json({
      strategies: Object.entries(STRATEGIES).map(([id, s]) => ({
        id,
        label: s.label,
        params: Object.entries(s.params).map(([key, [dflt, min, max]]) => ({ key, default: dflt, min, max })),
      })),
    });
  });

  r.post('/backtest', (req, res) => {
    res.json(backtestFromMarket(market, parseBacktest(market, req.body)));
  });

  r.post('/scenarios/:kind', async (req, res) => {
    res.json(await runScenario({ market, portfolio }, req.user.id, req.params.kind, req.body));
  });

  return r;
}
