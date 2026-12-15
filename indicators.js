// Technical indicators. Every function takes an array of numbers and returns an array of the same
// length, with null where there is not yet enough data. Value at index i only uses data up to i,
// which is what keeps the backtester free of look-ahead bias.

export function sma(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

// EMA seeded with the SMA of the first `period` values. Works on arrays that start with nulls.
export function ema(values, period) {
  const out = new Array(values.length).fill(null);
  const k = 2 / (period + 1);
  const first = values.findIndex((v) => v !== null && v !== undefined);
  if (first < 0) return out;
  let prev = null;
  let seedSum = 0;
  for (let i = first; i < values.length; i++) {
    const n = i - first + 1;
    if (n < period) {
      seedSum += values[i];
    } else if (n === period) {
      seedSum += values[i];
      prev = seedSum / period;
      out[i] = prev;
    } else {
      prev = values[i] * k + prev * (1 - k);
      out[i] = prev;
    }
  }
  return out;
}

// Wilder's RSI.
export function rsi(values, period = 14) {
  const out = new Array(values.length).fill(null);
  if (values.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = values[i] - values[i - 1];
    if (d > 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  const toRsi = () => (loss === 0 ? 100 : 100 - 100 / (1 + gain / loss));
  out[period] = toRsi();
  for (let i = period + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = toRsi();
  }
  return out;
}

export function macd(values, fast = 12, slow = 26, signalPeriod = 9) {
  const f = ema(values, fast);
  const s = ema(values, slow);
  const line = values.map((_, i) => (f[i] === null || s[i] === null ? null : f[i] - s[i]));
  const signal = ema(line, signalPeriod);
  const histogram = line.map((v, i) => (v === null || signal[i] === null ? null : v - signal[i]));
  return { line, signal, histogram };
}

export function bollinger(values, period = 20, stdDevs = 2) {
  const mid = sma(values, period);
  const upper = new Array(values.length).fill(null);
  const lower = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i++) {
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) sq += (values[j] - mid[i]) ** 2;
    const sd = Math.sqrt(sq / period);
    upper[i] = mid[i] + stdDevs * sd;
    lower[i] = mid[i] - stdDevs * sd;
  }
  return { mid, upper, lower };
}

// Highest/lowest of the previous `period` values, EXCLUDING the current one (used for breakouts).
export function priorMax(values, period) {
  return values.map((_, i) => (i < period ? null : Math.max(...values.slice(i - period, i))));
}
export function priorMin(values, period) {
  return values.map((_, i) => (i < period ? null : Math.min(...values.slice(i - period, i))));
}
