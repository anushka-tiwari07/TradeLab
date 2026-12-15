// Cross-cutting concerns: authentication, authorization, CSRF guard, rate limiting, logging, errors.
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import rateLimit from 'express-rate-limit';
import { config } from './config.js';
import { AppError } from './validation.js';

export const AUTH_COOKIE = 'tl_session';

export function issueSession(res, user) {
  const token = jwt.sign({ sub: String(user._id), role: user.role }, config.jwtSecret, { expiresIn: `${config.jwtTtlHours}h` });
  // httpOnly: JavaScript (and therefore XSS) cannot read the token.
  res.cookie(AUTH_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: config.jwtTtlHours * 3_600_000,
  });
}

export function clearSession(res) {
  res.clearCookie(AUTH_COOKIE, { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure });
}

export function requireAuth(req, _res, next) {
  const token = req.cookies?.[AUTH_COOKIE];
  if (!token) return next(new AppError(401, 'UNAUTHENTICATED', 'Please log in'));
  try {
    const payload = jwt.verify(token, config.jwtSecret);
    req.user = { id: payload.sub, role: payload.role };
    next();
  } catch {
    next(new AppError(401, 'UNAUTHENTICATED', 'Session expired. Please log in again'));
  }
}

export const requireRole = (role) => (req, _res, next) =>
  req.user?.role === role ? next() : next(new AppError(403, 'FORBIDDEN', 'You do not have access to this resource'));

// CSRF defence: state-changing requests must be JSON. A cross-site HTML form cannot send
// application/json, and a cross-site fetch with that header triggers a CORS preflight we never approve.
export function requireJson(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (!(req.headers['content-type'] || '').startsWith('application/json')) {
    return next(new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Requests must use Content-Type: application/json'));
  }
  next();
}

const limiter = (windowMs, limit, keyByUser = false) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => config.isTest,
    ...(keyByUser && { keyGenerator: (req) => req.user?.id ?? req.ip }),
    handler: (_req, _res, next) => next(new AppError(429, 'RATE_LIMITED', 'Too many requests. Please slow down.')),
  });

export const apiLimiter = limiter(60_000, 600);
export const authLimiter = limiter(15 * 60_000, 30);
export const aiLimiter = limiter(60_000, 15, true);

export function requestLogger(req, res, next) {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    console.log(`${new Date().toISOString()} ${req.method} ${req.originalUrl} ${res.statusCode} ${ms.toFixed(1)}ms`);
  });
  next();
}

export function notFound(req, _res, next) {
  next(new AppError(404, 'NOT_FOUND', `No route for ${req.method} ${req.path}`));
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, _req, res, _next) {
  let status = 500;
  let body = { code: 'INTERNAL_ERROR', message: 'Something went wrong' };
  if (err instanceof AppError) {
    status = err.status;
    body = { code: err.code, message: err.message, details: err.details };
  } else if (err instanceof mongoose.Error.ValidationError) {
    status = 400;
    body = { code: 'VALIDATION_ERROR', message: Object.values(err.errors).map((e) => e.message).join('; ') };
  } else if (err instanceof mongoose.Error.CastError) {
    status = 400;
    body = { code: 'VALIDATION_ERROR', message: `Invalid value for ${err.path}` };
  } else if (err?.code === 11000) {
    status = 409;
    body = { code: 'DUPLICATE', message: 'This record already exists' };
  } else if (err?.type === 'entity.parse.failed') {
    status = 400;
    body = { code: 'BAD_JSON', message: 'Request body is not valid JSON' };
  }
  if (status >= 500 && !(err instanceof AppError)) console.error(err);
  res.status(status).json({ error: body });
}
