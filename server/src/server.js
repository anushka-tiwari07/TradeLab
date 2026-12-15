import mongoose from 'mongoose';
import { config } from './config.js';
import { allModels } from './models.js';
import { createApp } from './app.js';
import { createSimulatedMarket, TICK_MS } from './market/simulator.js';

async function main() {
  await mongoose.connect(config.mongoUrl);
  await Promise.all(allModels.map((m) => m.init())); // build indexes before serving traffic
  console.log('MongoDB connected');

  const market = createSimulatedMarket();
  const { app, engine, portfolio } = createApp({ market });

  // Background jobs. Each guards itself against overlapping runs.
  const matcher = setInterval(() => engine.matchOpenLimitOrders().catch((e) => console.error('[matcher]', e)), TICK_MS);
  const snapshots = setInterval(() => portfolio.snapshotActiveUsers().catch((e) => console.error('[snapshots]', e)), 5 * 60_000);

  const server = app.listen(config.port, () => console.log(`TradeLab API listening on :${config.port}`));

  const shutdown = async (signal) => {
    console.log(`${signal} received, shutting down`);
    clearInterval(matcher);
    clearInterval(snapshots);
    server.close(async () => {
      await mongoose.disconnect();
      process.exit(0);
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
