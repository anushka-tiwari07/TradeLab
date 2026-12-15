// All environment-driven settings live here so the rest of the code never reads process.env directly.
const env = process.env;
const isProd = env.NODE_ENV === 'production';

if (isProd && !env.JWT_SECRET) {
  throw new Error('JWT_SECRET must be set when NODE_ENV=production');
}

export const config = {
  isProd,
  isTest: env.NODE_ENV === 'test',
  port: Number(env.PORT) || 4000,
  // Transactions need a replica set, even a single-node one (see docker-compose.yml).
  mongoUrl: env.MONGO_URL || 'mongodb://127.0.0.1:27017/tradelab?directConnection=true',
  jwtSecret: env.JWT_SECRET || 'dev-only-secret-do-not-use-in-production',
  jwtTtlHours: 12,
  cookieSecure: env.COOKIE_SECURE === 'true',
  adminEmail: (env.ADMIN_EMAIL || '').toLowerCase(),
  // Money is stored as integer paise everywhere: ₹10,00,000 = 100,000,000 paise.
  startingCapitalPaise: 1_000_000 * 100,
  ai: {
    apiKey: env.ANTHROPIC_API_KEY || '',
    model: env.AI_MODEL || 'claude-sonnet-5-5',
    timeoutMs: Number(env.AI_TIMEOUT_MS) || 30_000,
  },
  // In production the Express server also serves the built React app.
  clientDist: env.CLIENT_DIST || '',
};
