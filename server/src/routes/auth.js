import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { User, Watchlist } from '../models.js';
import { config } from '../config.js';
import { AppError, email as emailField, oneOf, str } from '../validation.js';
import { authLimiter, clearSession, issueSession, requireAuth } from '../middleware.js';

const DEFAULT_WATCHLIST = ['RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'ICICIBANK', 'SBIN', 'ITC', 'BHARTIARTL'];
// Used to keep login timing the same whether or not the email exists.
const DUMMY_HASH = bcrypt.hashSync('timing-equaliser', 12); // same cost as real hashes

export const publicUser = (u) => ({
  id: String(u._id),
  email: u.email,
  name: u.name,
  role: u.role,
  experienceLevel: u.experienceLevel,
  createdAt: u.createdAt,
});

export function authRoutes() {
  const r = Router();

  r.post('/register', authLimiter, async (req, res) => {
    const email = emailField(req.body.email);
    const name = str(req.body.name, 'name', { min: 2, max: 80 });
    const password = str(req.body.password, 'password', { min: 8, max: 128 });
    const experienceLevel = oneOf(req.body.experienceLevel ?? 'beginner', 'experienceLevel', ['beginner', 'intermediate', 'advanced']);
    if (await User.exists({ email })) throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
    const user = await User.create({
      email,
      name,
      experienceLevel,
      passwordHash: await bcrypt.hash(password, 12),
      role: config.adminEmail && email === config.adminEmail ? 'admin' : 'user',
      cashPaise: config.startingCapitalPaise, // set by the server only; never from the request
      initialCapitalPaise: config.startingCapitalPaise,
    });
    await Watchlist.create({ user: user._id, name: 'Watchlist 1', symbols: DEFAULT_WATCHLIST });
    issueSession(res, user);
    res.status(201).json({ user: publicUser(user) });
  });

  r.post('/login', authLimiter, async (req, res) => {
    const email = emailField(req.body.email);
    const password = str(req.body.password, 'password', { max: 128 });
    const user = await User.findOne({ email }).select('+passwordHash');
    const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok) throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    issueSession(res, user);
    res.json({ user: publicUser(user) });
  });

  r.post('/logout', (_req, res) => {
    clearSession(res);
    res.json({ ok: true });
  });

  r.get('/me', requireAuth, async (req, res) => {
    const user = await User.findById(req.user.id).lean();
    if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Account no longer exists');
    res.json({ user: publicUser(user) });
  });

  // Only profile fields are editable. Balances are deliberately not accepted here.
  r.patch('/me', requireAuth, async (req, res) => {
    const update = {};
    if (req.body.name !== undefined) update.name = str(req.body.name, 'name', { min: 2, max: 80 });
    if (req.body.experienceLevel !== undefined) {
      update.experienceLevel = oneOf(req.body.experienceLevel, 'experienceLevel', ['beginner', 'intermediate', 'advanced']);
    }
    const user = await User.findByIdAndUpdate(req.user.id, { $set: update }, { new: true, runValidators: true }).lean();
    res.json({ user: publicUser(user) });
  });

  r.post('/me/password', requireAuth, authLimiter, async (req, res) => {
    const current = str(req.body.currentPassword, 'currentPassword', { max: 128 });
    const next = str(req.body.newPassword, 'newPassword', { min: 8, max: 128 });
    const user = await User.findById(req.user.id).select('+passwordHash');
    if (!(await bcrypt.compare(current, user.passwordHash))) throw new AppError(400, 'INVALID_CREDENTIALS', 'Current password is incorrect');
    user.passwordHash = await bcrypt.hash(next, 12);
    await user.save();
    res.json({ ok: true });
  });

  return r;
}
