// Builds the Express app from its dependencies. server.js wires real dependencies;
// tests wire fakes (e.g. a controllable market, a fake AI client).
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { config } from './config.js';
import { Order, Trade, User } from './models.js';
import { apiLimiter, errorHandler, notFound, requestLogger, requireAuth, requireJson, requireRole } from './middleware.js';
import { createTradingEngine } from './services/tradingEngine.js';
import { createPortfolioService } from './services/portfolio.js';
import { createAIClient } from './services/ai.js';
import { authRoutes } from './routes/auth.js';
import { marketRoutes } from './routes/market.js';
import { tradingRoutes } from './routes/trading.js';
import { watchlistRoutes } from './routes/watchlists.js';
import { journalRoutes } from './routes/journal.js';
import { labRoutes } from './routes/lab.js';
import { aiRoutes } from './routes/ai.js';

export function createApp({ market, ai = createAIClient(config.ai) }) {
  const portfolio = createPortfolioService({ market });
  const engine = createTradingEngine({ market, onTrade: (userId) => portfolio.recordSnapshot(userId) });
  const deps = { market, engine, portfolio, ai };

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  // upgrade-insecure-requests is disabled so the app also works over plain HTTP on a LAN IP in Docker.
  app.use(helmet({ contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } } }));
  if (!config.isTest) app.use(requestLogger);
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  const api = express.Router();
  api.use(apiLimiter, requireJson);
  api.get('/health', (_req, res) => res.json({ ok: true }));
  api.use('/auth', authRoutes());
  api.use(requireAuth); // everything below requires a session
  api.use('/market', marketRoutes(deps));
  api.use('/', tradingRoutes(deps));
  api.use('/watchlists', watchlistRoutes(deps));
  api.use('/journal', journalRoutes(deps));
  api.use('/lab', labRoutes(deps));
  api.use('/ai', aiRoutes(deps));
  api.get('/admin/stats', requireRole('admin'), async (_req, res) => {
    const [users, orders, trades, openOrders] = await Promise.all([
      User.estimatedDocumentCount(),
      Order.estimatedDocumentCount(),
      Trade.estimatedDocumentCount(),
      Order.countDocuments({ status: 'OPEN' }),
    ]);
    res.json({ users, orders, trades, openOrders });
  });
  app.use('/api', api);
  app.use('/api', notFound);

  // Production: serve the built React app and fall back to index.html for client-side routes.
  if (config.clientDist && fs.existsSync(config.clientDist)) {
    app.use(express.static(config.clientDist, { maxAge: '1h', index: false }));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(config.clientDist, 'index.html')));
  }

  app.use(notFound);
  app.use(errorHandler);
  return { app, ...deps };
}
