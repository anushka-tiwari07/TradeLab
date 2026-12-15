// Paper trading engine: the only code allowed to change cash, holdings, orders and trades.
//
// Order lifecycle
//   MARKET: validate -> [txn: create order, debit/credit cash, update holding, insert trade, mark FILLED]
//           A business-rule failure (insufficient funds/holdings) aborts the txn and stores a REJECTED order.
//   LIMIT:  validate -> [txn: block cash (BUY) or reserve shares (SELL), create OPEN order]
//           -> matcher checks open orders every tick
//           -> [txn: claim order OPEN->FILLED, release block, apply fill, insert trade]
//   CANCEL: [txn: claim order OPEN->CANCELLED, release the blocked cash / reserved shares]
//
// Consistency mechanisms
//   - MongoDB multi-document transactions: every state change above is all-or-nothing.
//   - Conditional updates, e.g. {cashPaise: {$gte: cost}}: the balance check and the debit are one
//     atomic operation, so two concurrent orders cannot both spend the same rupee. Concurrent
//     transactions touching the same document hit a WriteConflict, which withTransaction() retries
//     against fresh data.
//   - "Claim" updates ({status: 'OPEN'} -> FILLED/CANCELLED): only one of fill/cancel can win.
//   - Trade.order is a unique index: an order can never produce two trades.
//   - clientOrderId (unique per user): a retried/double-clicked submission returns the first order.
import mongoose from 'mongoose';
import { User, Holding, Order, Trade } from '../models.js';
import { AppError, int, oneOf, pricePaise, str, symbol as symbolField } from '../validation.js';

export const MAX_QTY = 100_000;
export const LIMIT_BAND = 0.2; // limit price must be within ±20% of the last price

// A rejection is an expected business outcome (recorded as a REJECTED order), not a server error.
class OrderRejection extends Error {}

export function createTradingEngine({ market, onTrade = () => {}, logger = console }) {
  async function inTransaction(fn) {
    const session = await mongoose.startSession();
    try {
      let result;
      // withTransaction retries fn on transient errors (e.g. WriteConflict), so fn must be re-runnable.
      await session.withTransaction(async () => {
        result = await fn(session);
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  function validateOrder(body = {}) {
    const symbol = symbolField(body.symbol);
    if (!market.hasInstrument(symbol)) throw new AppError(400, 'INVALID_SYMBOL', `${symbol} is not a tradable symbol`);
    const side = oneOf(body.side, 'side', ['BUY', 'SELL']);
    const type = oneOf(body.type, 'type', ['MARKET', 'LIMIT']);
    const qty = int(body.quantity, 'quantity', { min: 1, max: MAX_QTY });
    const clientOrderId = str(body.clientOrderId, 'clientOrderId', { required: false, max: 64, pattern: /^[A-Za-z0-9_-]+$/ });
    let limitPaise;
    if (type === 'LIMIT') {
      limitPaise = pricePaise(body.limitPrice, 'limitPrice');
      const ltp = market.getQuote(symbol).ltpPaise;
      if (Math.abs(limitPaise - ltp) > ltp * LIMIT_BAND) {
        throw new AppError(400, 'PRICE_OUT_OF_BAND', `limitPrice must be within ${LIMIT_BAND * 100}% of the last traded price`);
      }
    }
    return { symbol, side, type, qty, limitPaise, clientOrderId };
  }

  // Total account value right now; stored on each trade as context for risk analysis.
  async function accountValue(userId, session) {
    const [user, holdings] = await Promise.all([
      User.findById(userId).session(session).lean(),
      Holding.find({ user: userId, qty: { $gt: 0 } }).session(session).lean(),
    ]);
    const stocks = holdings.reduce((sum, h) => sum + h.qty * market.getQuote(h.symbol).ltpPaise, 0);
    return user.cashPaise + user.blockedPaise + stocks;
  }

  // Applies one fill inside an open transaction. Throws OrderRejection when a rule is violated.
  async function applyFill(session, order, price, quote) {
    const userId = order.user;
    const value = price * order.qty;
    const portfolioValuePaise = await accountValue(userId, session);
    let costBasisPaise;
    let realizedPaise;

    if (order.side === 'BUY') {
      if (order.type === 'MARKET') {
        // Balance check and debit in one atomic operation.
        const r = await User.updateOne({ _id: userId, cashPaise: { $gte: value } }, { $inc: { cashPaise: -value } }, { session });
        if (r.matchedCount === 0) throw new OrderRejection('Insufficient funds');
      } else {
        // Funds were blocked at limit price; fill price <= limit, so refund the difference.
        const r = await User.updateOne(
          { _id: userId, blockedPaise: { $gte: order.blockedPaise } },
          { $inc: { blockedPaise: -order.blockedPaise, cashPaise: order.blockedPaise - value } },
          { session }
        );
        if (r.matchedCount === 0) throw new Error(`Invariant: blocked funds missing for order ${order._id}`);
      }
      await Holding.updateOne(
        { user: userId, symbol: order.symbol },
        { $inc: { qty: order.qty, investedPaise: value }, $setOnInsert: { reservedQty: 0, realizedPaise: 0 } },
        { upsert: true, session, setDefaultsOnInsert: false }
      );
    } else {
      const holding = await Holding.findOne({ user: userId, symbol: order.symbol }).session(session);
      // A limit SELL already reserved its own shares, so they count as available to it.
      const ownReserved = order.type === 'LIMIT' ? order.qty : 0;
      const available = holding ? holding.qty - holding.reservedQty + ownReserved : 0;
      if (available < order.qty) {
        if (order.type === 'LIMIT') throw new Error(`Invariant: reserved shares missing for order ${order._id}`);
        throw new OrderRejection('Insufficient holdings');
      }
      // Average-cost method: remove a proportional share of the cost basis.
      costBasisPaise = Math.round((holding.investedPaise * order.qty) / holding.qty);
      realizedPaise = value - costBasisPaise;
      const r = await Holding.updateOne(
        { _id: holding._id, qty: holding.qty, reservedQty: holding.reservedQty },
        { $inc: { qty: -order.qty, reservedQty: -ownReserved, investedPaise: -costBasisPaise, realizedPaise } },
        { session }
      );
      if (r.matchedCount === 0) throw new Error('Holding changed concurrently');
      await User.updateOne({ _id: userId }, { $inc: { cashPaise: value } }, { session });
    }

    const [trade] = await Trade.create(
      [{
        user: userId,
        order: order._id,
        symbol: order.symbol,
        side: order.side,
        qty: order.qty,
        pricePaise: price,
        valuePaise: value,
        costBasisPaise,
        realizedPaise,
        context: { changePct: quote.changePct, portfolioValuePaise },
      }],
      { session }
    );
    const filled = await Order.findOneAndUpdate(
      { _id: order._id },
      { $set: { status: 'FILLED', fillPaise: price, filledAt: trade.executedAt } },
      { session, new: true }
    );
    return { order: filled, trade };
  }

  async function executeMarket(userId, input) {
    const quote = market.getQuote(input.symbol);
    return inTransaction(async (session) => {
      const [order] = await Order.create(
        [{ user: userId, symbol: input.symbol, side: input.side, type: 'MARKET', qty: input.qty, status: 'OPEN', clientOrderId: input.clientOrderId }],
        { session }
      );
      return applyFill(session, order, quote.ltpPaise, quote);
    });
  }

  async function placeLimit(userId, input) {
    const placed = await inTransaction(async (session) => {
      let blockedPaise = 0;
      if (input.side === 'BUY') {
        blockedPaise = input.limitPaise * input.qty;
        const r = await User.updateOne(
          { _id: userId, cashPaise: { $gte: blockedPaise } },
          { $inc: { cashPaise: -blockedPaise, blockedPaise } },
          { session }
        );
        if (r.matchedCount === 0) throw new OrderRejection('Insufficient funds');
      } else {
        const r = await Holding.updateOne(
          { user: userId, symbol: input.symbol, $expr: { $gte: [{ $subtract: ['$qty', '$reservedQty'] }, input.qty] } },
          { $inc: { reservedQty: input.qty } },
          { session }
        );
        if (r.matchedCount === 0) throw new OrderRejection('Insufficient holdings');
      }
      const [order] = await Order.create(
        [{ user: userId, symbol: input.symbol, side: input.side, type: 'LIMIT', qty: input.qty, limitPaise: input.limitPaise, blockedPaise, status: 'OPEN', clientOrderId: input.clientOrderId }],
        { session }
      );
      return { order };
    });
    // A marketable limit order (e.g. BUY limit above the current price) fills immediately.
    return (await fillLimitOrder(placed.order._id)) ?? placed;
  }

  async function findByClientId(userId, clientOrderId) {
    return clientOrderId ? Order.findOne({ user: userId, clientOrderId }) : null;
  }

  async function placeOrder(userId, body) {
    const input = validateOrder(body);
    const existing = await findByClientId(userId, input.clientOrderId);
    if (existing) return { order: existing, duplicate: true };
    let result;
    try {
      result = input.type === 'MARKET' ? await executeMarket(userId, input) : await placeLimit(userId, input);
    } catch (err) {
      if (err instanceof OrderRejection) {
        try {
          const order = await Order.create({
            user: userId, symbol: input.symbol, side: input.side, type: input.type, qty: input.qty,
            limitPaise: input.limitPaise, status: 'REJECTED', rejectReason: err.message, clientOrderId: input.clientOrderId,
          });
          return { order };
        } catch (createErr) {
          if (createErr.code !== 11000) throw createErr;
          return { order: await findByClientId(userId, input.clientOrderId), duplicate: true };
        }
      }
      // Two identical submissions raced: the loser hits the unique clientOrderId index.
      if (err.code === 11000 && input.clientOrderId) {
        return { order: await findByClientId(userId, input.clientOrderId), duplicate: true };
      }
      throw err;
    }
    if (result.trade) notifyTrade(userId);
    return result;
  }

  // Fills one open limit order if its price condition is met. Safe to call concurrently:
  // the OPEN -> FILLED claim succeeds for exactly one caller.
  async function fillLimitOrder(orderId) {
    const snapshot = await Order.findById(orderId).lean();
    if (!snapshot || snapshot.status !== 'OPEN') return null;
    const quote = market.getQuote(snapshot.symbol);
    const reachable = snapshot.side === 'BUY' ? quote.ltpPaise <= snapshot.limitPaise : quote.ltpPaise >= snapshot.limitPaise;
    if (!reachable) return null;
    const result = await inTransaction(async (session) => {
      const order = await Order.findOneAndUpdate(
        { _id: orderId, status: 'OPEN' },
        { $set: { status: 'FILLED' } },
        { session, new: true }
      );
      if (!order) return null; // cancelled or filled by someone else in the meantime
      return applyFill(session, order, quote.ltpPaise, quote);
    });
    if (result) notifyTrade(snapshot.user);
    return result;
  }

  async function cancelOrder(userId, orderId) {
    if (!mongoose.isValidObjectId(orderId)) throw new AppError(404, 'NOT_FOUND', 'Order not found');
    return inTransaction(async (session) => {
      const order = await Order.findOneAndUpdate(
        { _id: orderId, user: userId, status: 'OPEN' },
        { $set: { status: 'CANCELLED', cancelledAt: new Date() } },
        { session, new: true }
      );
      if (!order) {
        const exists = await Order.exists({ _id: orderId, user: userId }).session(session);
        throw exists
          ? new AppError(409, 'NOT_CANCELLABLE', 'Only open orders can be cancelled')
          : new AppError(404, 'NOT_FOUND', 'Order not found');
      }
      if (order.side === 'BUY') {
        const r = await User.updateOne(
          { _id: userId, blockedPaise: { $gte: order.blockedPaise } },
          { $inc: { blockedPaise: -order.blockedPaise, cashPaise: order.blockedPaise } },
          { session }
        );
        if (r.matchedCount === 0) throw new Error(`Invariant: blocked funds missing for order ${order._id}`);
      } else {
        const r = await Holding.updateOne(
          { user: userId, symbol: order.symbol, reservedQty: { $gte: order.qty } },
          { $inc: { reservedQty: -order.qty } },
          { session }
        );
        if (r.matchedCount === 0) throw new Error(`Invariant: reserved shares missing for order ${order._id}`);
      }
      return order;
    });
  }

  // Called on every market tick. One indexed query finds only the orders whose price is now reachable.
  let matching = false;
  async function matchOpenLimitOrders() {
    if (matching) return 0;
    matching = true;
    try {
      const symbols = await Order.distinct('symbol', { status: 'OPEN', type: 'LIMIT' });
      if (symbols.length === 0) return 0;
      const clauses = symbols.flatMap((symbol) => {
        const ltp = market.getQuote(symbol).ltpPaise;
        return [
          { symbol, side: 'BUY', limitPaise: { $gte: ltp } },
          { symbol, side: 'SELL', limitPaise: { $lte: ltp } },
        ];
      });
      const candidates = await Order.find({ status: 'OPEN', type: 'LIMIT', $or: clauses }).sort({ createdAt: 1 }).select('_id').lean();
      let filled = 0;
      for (const { _id } of candidates) {
        try {
          if (await fillLimitOrder(_id)) filled++;
        } catch (err) {
          logger.error(`[matcher] order ${_id}: ${err.message}`);
        }
      }
      return filled;
    } finally {
      matching = false;
    }
  }

  function notifyTrade(userId) {
    Promise.resolve()
      .then(() => onTrade(userId))
      .catch((err) => logger.error(`[onTrade] ${err.message}`));
  }

  return { placeOrder, cancelOrder, fillLimitOrder, matchOpenLimitOrders, validateOrder };
}
