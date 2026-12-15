// Mongoose schemas. All money fields are integer paise (₹1 = 100 paise) to avoid floating-point drift.
import mongoose from 'mongoose';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

const integer = (extra = {}) => ({
  type: Number,
  validate: { validator: Number.isSafeInteger, message: '{PATH} must be an integer' },
  ...extra,
});

// ---------- User (also holds the cash ledger: one document = one atomic unit) ----------
const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ['user', 'admin'], default: 'user' },
    experienceLevel: { type: String, enum: ['beginner', 'intermediate', 'advanced'], default: 'beginner' },
    // cashPaise: freely available. blockedPaise: reserved for open limit BUY orders.
    // Non-negativity is enforced by conditional updates in the trading engine ({cashPaise: {$gte: x}}),
    // because schema `min` validators do not run on $inc updates.
    cashPaise: integer({ required: true, min: 0 }),
    blockedPaise: integer({ default: 0, min: 0 }),
    initialCapitalPaise: integer({ required: true, min: 0 }),
  },
  { timestamps: true }
);

// ---------- Holding: one row per (user, symbol). Kept at qty 0 so realized P&L history survives. ----------
const holdingSchema = new Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    symbol: { type: String, required: true },
    qty: integer({ default: 0, min: 0 }),
    reservedQty: integer({ default: 0, min: 0 }), // locked by open limit SELL orders
    investedPaise: integer({ default: 0, min: 0 }), // remaining cost basis (average-cost method)
    realizedPaise: integer({ default: 0 }),
  },
  { timestamps: true }
);
holdingSchema.index({ user: 1, symbol: 1 }, { unique: true });

// ---------- Order ----------
const orderSchema = new Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    symbol: { type: String, required: true },
    side: { type: String, enum: ['BUY', 'SELL'], required: true },
    type: { type: String, enum: ['MARKET', 'LIMIT'], required: true },
    qty: integer({ required: true, min: 1 }),
    limitPaise: integer({ min: 1 }),
    status: { type: String, enum: ['OPEN', 'FILLED', 'CANCELLED', 'REJECTED'], required: true },
    blockedPaise: integer({ default: 0, min: 0 }),
    fillPaise: integer(),
    rejectReason: String,
    clientOrderId: { type: String, maxlength: 64 }, // idempotency key sent by the client
    filledAt: Date,
    cancelledAt: Date,
  },
  { timestamps: true }
);
orderSchema.index({ user: 1, createdAt: -1 });
// Used by the limit-order matcher: "open LIMIT orders for symbol X whose price is now reachable".
orderSchema.index({ status: 1, type: 1, symbol: 1, limitPaise: 1 });
orderSchema.index(
  { user: 1, clientOrderId: 1 },
  { unique: true, partialFilterExpression: { clientOrderId: { $type: 'string' } } }
);

// ---------- Trade: the immutable execution record ----------
const tradeSchema = new Schema({
  user: { type: ObjectId, ref: 'User', required: true },
  // unique: an order can produce at most one trade -> a completed order can never execute twice.
  order: { type: ObjectId, ref: 'Order', required: true, unique: true },
  symbol: { type: String, required: true },
  side: { type: String, enum: ['BUY', 'SELL'], required: true },
  qty: integer({ required: true, min: 1 }),
  pricePaise: integer({ required: true, min: 1 }),
  valuePaise: integer({ required: true, min: 1 }),
  costBasisPaise: integer(), // SELL only
  realizedPaise: integer(), // SELL only
  // Market context captured at execution time, used by the mistake detector.
  context: {
    changePct: Number,
    portfolioValuePaise: integer(),
  },
  review: { type: Schema.Types.Mixed, default: null }, // cached AI trade review
  executedAt: { type: Date, default: Date.now },
});
tradeSchema.index({ user: 1, executedAt: 1 });

// ---------- Portfolio value snapshots (equity curve, drawdown) ----------
const snapshotSchema = new Schema({
  user: { type: ObjectId, ref: 'User', required: true },
  at: { type: Date, default: Date.now },
  valuePaise: integer({ required: true }),
});
snapshotSchema.index({ user: 1, at: 1 });

// ---------- Watchlist ----------
const watchlistSchema = new Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    name: { type: String, required: true, trim: true, maxlength: 40 },
    symbols: {
      type: [String],
      validate: { validator: (a) => a.length <= 50 && new Set(a).size === a.length, message: 'max 50 unique symbols' },
    },
  },
  { timestamps: true }
);
watchlistSchema.index({ user: 1, createdAt: 1 });

// ---------- Trading journal ----------
const journalSchema = new Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    trade: { type: ObjectId, ref: 'Trade' },
    symbol: { type: String, required: true },
    strategy: { type: String, maxlength: 80 },
    reason: { type: String, maxlength: 2000 },
    expectedMove: { type: String, enum: ['UP', 'DOWN', 'SIDEWAYS'] },
    entryPaise: integer({ min: 1 }),
    exitPaise: integer({ min: 1 }),
    stopLossPaise: integer({ min: 1 }),
    targetPaise: integer({ min: 1 }),
    outcome: { type: String, enum: ['OPEN', 'WIN', 'LOSS', 'BREAKEVEN'], default: 'OPEN' },
    observations: { type: String, maxlength: 4000 },
    lessons: { type: String, maxlength: 4000 },
  },
  { timestamps: true }
);
journalSchema.index({ user: 1, createdAt: -1 });
journalSchema.index({ user: 1, trade: 1 }, { unique: true, partialFilterExpression: { trade: { $type: 'objectId' } } });

// ---------- AI mentor conversations ----------
const conversationSchema = new Schema(
  {
    user: { type: ObjectId, ref: 'User', required: true },
    title: { type: String, maxlength: 100, default: 'New conversation' },
    messages: [
      {
        _id: false,
        role: { type: String, enum: ['user', 'assistant'], required: true },
        content: { type: String, required: true, maxlength: 12_000 },
        at: { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true }
);
conversationSchema.index({ user: 1, updatedAt: -1 });

export const User = model('User', userSchema);
export const Holding = model('Holding', holdingSchema);
export const Order = model('Order', orderSchema);
export const Trade = model('Trade', tradeSchema);
export const Snapshot = model('Snapshot', snapshotSchema);
export const Watchlist = model('Watchlist', watchlistSchema);
export const JournalEntry = model('JournalEntry', journalSchema);
export const Conversation = model('Conversation', conversationSchema);

export const allModels = [User, Holding, Order, Trade, Snapshot, Watchlist, JournalEntry, Conversation];
