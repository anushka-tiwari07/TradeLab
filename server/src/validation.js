// Small, explicit input validators. Each one either returns a clean value or throws a 400 AppError.
// Kept hand-written (instead of a schema library) so every rule is visible and easy to explain.

export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const bad = (field, message) => new AppError(400, 'VALIDATION_ERROR', `${field}: ${message}`, { field });

export function str(value, field, { min = 0, max = 200, required = true, pattern } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw bad(field, 'is required');
    return undefined;
  }
  if (typeof value !== 'string') throw bad(field, 'must be text');
  const v = value.trim();
  if (v.length < min) throw bad(field, `must be at least ${min} characters`);
  if (v.length > max) throw bad(field, `must be at most ${max} characters`);
  if (pattern && !pattern.test(v)) throw bad(field, 'has an invalid format');
  return v;
}

export function email(value) {
  return str(value, 'email', { max: 254, pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ }).toLowerCase();
}

export function int(value, field, { min = -Infinity, max = Infinity, required = true } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw bad(field, 'is required');
    return undefined;
  }
  const n = Number(value);
  if (!Number.isInteger(n)) throw bad(field, 'must be a whole number');
  if (n < min || n > max) throw bad(field, `must be between ${min} and ${max}`);
  return n;
}

export function num(value, field, { min = -Infinity, max = Infinity, required = true } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw bad(field, 'is required');
    return undefined;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) throw bad(field, 'must be a number');
  if (n < min || n > max) throw bad(field, `must be between ${min} and ${max}`);
  return n;
}

export function oneOf(value, field, allowed, { required = true } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw bad(field, `must be one of ${allowed.join(', ')}`);
    return undefined;
  }
  if (!allowed.includes(value)) throw bad(field, `must be one of ${allowed.join(', ')}`);
  return value;
}

// Converts a rupee amount ("2450.35" or 2450.35) to integer paise.
// NSE equities trade in ticks of ₹0.05, so the paise value must be a multiple of 5.
export function pricePaise(value, field, { required = true } = {}) {
  const rupees = num(value, field, { min: 0.05, max: 10_000_000, required });
  if (rupees === undefined) return undefined;
  const paise = Math.round(rupees * 100);
  if (Math.abs(rupees * 100 - paise) > 1e-6) throw bad(field, 'cannot have more than 2 decimal places');
  if (paise % 5 !== 0) throw bad(field, 'must be a multiple of the ₹0.05 tick size');
  return paise;
}

export function symbol(value, field = 'symbol') {
  return str(value, field, { max: 20, pattern: /^[A-Za-z0-9&-]+$/ }).toUpperCase();
}

export function pagination(query, { defaultLimit = 25, maxLimit = 100 } = {}) {
  const page = int(query.page ?? 1, 'page', { min: 1, max: 10_000 });
  const limit = int(query.limit ?? defaultLimit, 'limit', { min: 1, max: maxLimit });
  return { page, limit, skip: (page - 1) * limit };
}
