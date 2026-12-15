// Simulated market data provider.
//
// Why simulated: free real-time NSE/BSE feeds are not licensed for redistribution, so TradeLab uses a
// deterministic simulation and labels every price "SIMULATED". Company names are real; prices are not.
//
// Design guarantees (these are what make paper trading fair and testable):
//  1. Deterministic: every price is derived from a seeded PRNG, so the same symbol at the same simulated
//     timestamp has the same price for every user, and after a server restart.
//  2. Consistent clock: one "session" per calendar day (IST), one price tick every TICK_MS.
//  3. No leakage: today's future ticks exist in memory but are never returned before their time.
//
// Price model:
//  - Daily candles: geometric random walk with a slowly varying drift (so trends and ranges both occur),
//    generated sequentially from a fixed epoch so history never changes.
//  - Each daily return mixes a shared "market" shock with a stock-specific shock, so stocks move together
//    the way real stocks do (correlation ≈ beta², about 0.3 between two stocks; indices track the market).
//  - Intraday ticks: a Brownian bridge that starts at the day's open and ends exactly at the day's close.
//
// The trading engine only depends on the small interface returned at the bottom
// (hasInstrument / getQuote / getDailyHistory ...), so this file can be replaced by a real data
// provider without touching order execution.
import { AppError } from '../validation.js';

export const TICK_MS = 5_000;
const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 330 * 60_000;
export const TICKS_PER_DAY = DAY_MS / TICK_MS;
const EPOCH_DAY = Math.floor(Date.UTC(2024, 0, 1) / DAY_MS);
const SESSIONS_PER_YEAR = 365;

// base = starting price (₹) on the epoch date, vol = annualised volatility, avgVolume = shares/day.
const INSTRUMENTS = [
  ['RELIANCE', 'Reliance Industries', 'Energy', 'Conglomerate spanning refining, petrochemicals, retail and telecom.', 1300, 0.22, 9_000_000],
  ['TCS', 'Tata Consultancy Services', 'IT', 'IT services and consulting.', 3700, 0.2, 2_500_000],
  ['HDFCBANK', 'HDFC Bank', 'Financials', 'Private-sector bank.', 1650, 0.2, 12_000_000],
  ['ICICIBANK', 'ICICI Bank', 'Financials', 'Private-sector bank.', 1000, 0.22, 14_000_000],
  ['INFY', 'Infosys', 'IT', 'IT services and consulting.', 1550, 0.24, 7_000_000],
  ['HINDUNILVR', 'Hindustan Unilever', 'FMCG', 'Consumer goods: home and personal care, foods.', 2550, 0.18, 1_500_000],
  ['ITC', 'ITC', 'FMCG', 'Cigarettes, FMCG, hotels, paperboards and agri-business.', 450, 0.2, 13_000_000],
  ['SBIN', 'State Bank of India', 'Financials', 'Public-sector bank.', 640, 0.26, 15_000_000],
  ['BHARTIARTL', 'Bharti Airtel', 'Telecom', 'Telecommunications services.', 1050, 0.22, 6_000_000],
  ['KOTAKBANK', 'Kotak Mahindra Bank', 'Financials', 'Private-sector bank.', 1900, 0.22, 4_000_000],
  ['LT', 'Larsen & Toubro', 'Industrials', 'Engineering, construction and manufacturing.', 3500, 0.24, 2_000_000],
  ['AXISBANK', 'Axis Bank', 'Financials', 'Private-sector bank.', 1100, 0.25, 8_000_000],
  ['ASIANPAINT', 'Asian Paints', 'Materials', 'Decorative and industrial paints.', 3350, 0.22, 1_200_000],
  ['MARUTI', 'Maruti Suzuki India', 'Auto', 'Passenger vehicle manufacturer.', 10300, 0.24, 500_000],
  ['SUNPHARMA', 'Sun Pharmaceutical Industries', 'Healthcare', 'Generic and specialty pharmaceuticals.', 1260, 0.22, 3_000_000],
  ['TITAN', 'Titan Company', 'Consumer', 'Jewellery, watches and eyewear.', 3650, 0.26, 1_200_000],
  ['BAJFINANCE', 'Bajaj Finance', 'Financials', 'Non-banking financial company: consumer and SME lending.', 7300, 0.3, 1_500_000],
  ['WIPRO', 'Wipro', 'IT', 'IT services and consulting.', 470, 0.26, 9_000_000],
  ['ULTRACEMCO', 'UltraTech Cement', 'Materials', 'Cement manufacturer.', 10400, 0.24, 300_000],
  ['NESTLEIND', 'Nestle India', 'FMCG', 'Packaged foods and beverages.', 2500, 0.18, 1_000_000],
  ['TATASTEEL', 'Tata Steel', 'Materials', 'Integrated steel producer.', 140, 0.32, 40_000_000],
  ['POWERGRID', 'Power Grid Corporation', 'Utilities', 'Electricity transmission.', 240, 0.24, 15_000_000],
  ['NTPC', 'NTPC', 'Utilities', 'Power generation.', 310, 0.26, 18_000_000],
  ['HCLTECH', 'HCL Technologies', 'IT', 'IT services and products.', 1450, 0.24, 4_000_000],
  ['ADANIPORTS', 'Adani Ports and SEZ', 'Industrials', 'Port operations and logistics.', 1030, 0.34, 4_000_000],
].map(([symbol, name, sector, about, base, vol, avgVolume]) => ({
  symbol, name, sector, about, base, vol, avgVolume, isIndex: false, marketBeta: 0.55,
}));

const INDICES = [
  { symbol: 'NIFTY 50', name: 'NIFTY 50 (simulated)', sector: 'Index', base: 21700, vol: 0.13, avgVolume: 0, isIndex: true, marketBeta: 0.97 },
  { symbol: 'SENSEX', name: 'SENSEX (simulated)', sector: 'Index', base: 72000, vol: 0.13, avgVolume: 0, isIndex: true, marketBeta: 0.96 },
];

// ---------- deterministic randomness ----------
function hashStr(s) {
  let h = 0x811c9dc5; // FNV-1a
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
function mulberry32(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gaussian(rand) {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

// Shared market shock for a session: same value for every instrument on the same day.
const marketShock = (day) => gaussian(mulberry32(hashStr(`market:${day}`)));

const dayOf = (ms) => Math.floor((ms + IST_OFFSET_MS) / DAY_MS);
const dateOf = (day) => new Date(day * DAY_MS).toISOString().slice(0, 10);
const dayStartMs = (day) => day * DAY_MS - IST_OFFSET_MS;
const toTickPaise = (rupees) => Math.max(5, Math.round(rupees * 20) * 5); // round to ₹0.05

function createSeries(inst) {
  return {
    inst,
    rand: mulberry32(hashStr(`${inst.symbol}:daily`)),
    drift: 0,
    lastClose: inst.base,
    candles: [], // candles[i] is the session EPOCH_DAY + i
    paths: new Map(), // day -> intraday path (only today and yesterday are kept)
  };
}

function appendDailyCandle(series) {
  const { inst, rand } = series;
  const dailyVol = inst.vol / Math.sqrt(SESSIONS_PER_YEAR);
  // Slowly varying drift creates trending and ranging periods; a weak pull towards the base price
  // keeps multi-year simulations from drifting to absurd levels.
  series.drift = 0.97 * series.drift + 0.06 * dailyVol * gaussian(rand) - 0.002 * Math.log(series.lastClose / inst.base);
  const day = EPOCH_DAY + series.candles.length;
  const beta = inst.marketBeta;
  const shock = beta * marketShock(day) + Math.sqrt(1 - beta * beta) * gaussian(rand);
  const open = series.lastClose * Math.exp(0.15 * dailyVol * gaussian(rand));
  const close = open * Math.exp(series.drift + dailyVol * shock);
  const o = toTickPaise(open);
  const c = toTickPaise(close);
  const h = Math.max(o, c, toTickPaise(Math.max(open, close) * Math.exp(Math.abs(gaussian(rand)) * dailyVol * 0.45)));
  const l = Math.min(o, c, toTickPaise(Math.min(open, close) * Math.exp(-Math.abs(gaussian(rand)) * dailyVol * 0.45)));
  const activity = 1 + (Math.abs(Math.log(close / open)) / dailyVol) * 0.3;
  const v = Math.round(inst.avgVolume * (0.6 + 0.8 * rand()) * activity);
  series.candles.push({ day, date: dateOf(day), o, h, l, c, v });
  series.lastClose = c / 100;
}

// Brownian bridge from open to close, rounded to ticks, with running high/low for O(1) quotes.
function buildIntradayPath(series, candle) {
  const { inst } = series;
  const n = TICKS_PER_DAY;
  const rand = mulberry32(hashStr(`${inst.symbol}:${candle.day}:intraday`));
  const sigma = inst.vol / Math.sqrt(SESSIONS_PER_YEAR) / Math.sqrt(n);
  const walk = new Float64Array(n);
  let b = 0;
  for (let k = 0; k < n; k++) {
    b += sigma * gaussian(rand);
    walk[k] = b;
  }
  const open = candle.o / 100;
  const logReturn = Math.log(candle.c / candle.o);
  const end = walk[n - 1];
  const price = new Int32Array(n);
  const high = new Int32Array(n);
  const low = new Int32Array(n);
  for (let k = 0; k < n; k++) {
    const frac = (k + 1) / n;
    const p = k === n - 1 ? candle.c : toTickPaise(open * Math.exp(logReturn * frac + walk[k] - frac * end));
    price[k] = p;
    high[k] = Math.max(k ? high[k - 1] : candle.o, p);
    low[k] = Math.min(k ? low[k - 1] : candle.o, p);
  }
  return { price, high, low };
}

export function createSimulatedMarket({ now = () => Date.now() } = {}) {
  const series = new Map([...INSTRUMENTS, ...INDICES].map((inst) => [inst.symbol, createSeries(inst)]));
  let currentDay = null;

  // Extends history and rebuilds intraday paths when the simulated session rolls over.
  function sync() {
    const today = dayOf(now());
    if (today === currentDay) return today;
    for (const s of series.values()) {
      while (s.candles.length <= today - EPOCH_DAY) appendDailyCandle(s);
      for (const day of [today - 1, today]) {
        if (!s.paths.has(day)) {
          const candle = s.candles[day - EPOCH_DAY];
          const path = buildIntradayPath(s, candle);
          s.paths.set(day, path);
          // Make the daily candle's high/low match the ticks users actually saw.
          candle.h = path.high[TICKS_PER_DAY - 1];
          candle.l = path.low[TICKS_PER_DAY - 1];
        }
      }
      for (const day of s.paths.keys()) if (day < today - 1) s.paths.delete(day);
    }
    currentDay = today;
    return today;
  }

  function getSeries(symbol) {
    const s = series.get(symbol);
    if (!s) throw new AppError(404, 'UNKNOWN_SYMBOL', `Unknown symbol ${symbol}`);
    return s;
  }

  function currentTick(today) {
    const k = Math.floor((now() - dayStartMs(today)) / TICK_MS);
    return Math.min(TICKS_PER_DAY - 1, Math.max(0, k));
  }

  function getQuote(symbol) {
    const today = sync();
    const s = getSeries(symbol);
    const k = currentTick(today);
    const path = s.paths.get(today);
    const candle = s.candles[today - EPOCH_DAY];
    const prevClose = s.candles[today - EPOCH_DAY - 1].c;
    const ltp = path.price[k];
    return {
      symbol,
      name: s.inst.name,
      sector: s.inst.sector,
      isIndex: s.inst.isIndex,
      ltpPaise: ltp,
      openPaise: candle.o,
      highPaise: path.high[k],
      lowPaise: path.low[k],
      prevClosePaise: prevClose,
      changePaise: ltp - prevClose,
      changePct: Math.round(((ltp - prevClose) / prevClose) * 10_000) / 100,
      volume: Math.round((candle.v * (k + 1)) / TICKS_PER_DAY),
      asOf: new Date(dayStartMs(today) + k * TICK_MS).toISOString(),
      source: 'SIMULATED',
    };
  }

  // Completed daily candles for the last `days` sessions, plus today's partial candle (flagged).
  function getDailyHistory(symbol, days = 365) {
    const today = sync();
    const s = getSeries(symbol);
    const end = today - EPOCH_DAY; // index of today
    const start = Math.max(0, end - days);
    const out = s.candles.slice(start, end).map(({ date, o, h, l, c, v }) => ({ date, o, h, l, c, v }));
    const q = getQuote(symbol);
    out.push({ date: dateOf(today), o: q.openPaise, h: q.highPaise, l: q.lowPaise, c: q.ltpPaise, v: q.volume, partial: true });
    return out;
  }

  // Today's intraday bars up to the current tick.
  function getIntraday(symbol, intervalMin = 5) {
    const today = sync();
    const s = getSeries(symbol);
    const path = s.paths.get(today);
    const candle = s.candles[today - EPOCH_DAY];
    const k = currentTick(today);
    const perBar = (intervalMin * 60_000) / TICK_MS;
    const bars = [];
    for (let start = 0; start <= k; start += perBar) {
      const end = Math.min(k, start + perBar - 1);
      const o = start === 0 ? candle.o : path.price[start - 1];
      let h = o;
      let l = o;
      for (let i = start; i <= end; i++) {
        if (path.price[i] > h) h = path.price[i];
        if (path.price[i] < l) l = path.price[i];
      }
      bars.push({
        time: new Date(dayStartMs(today) + start * TICK_MS).toISOString(),
        o,
        h,
        l,
        c: path.price[end],
        v: Math.round((candle.v * (end - start + 1)) / TICKS_PER_DAY),
      });
    }
    return bars;
  }

  const describe = (inst) => ({ symbol: inst.symbol, name: inst.name, sector: inst.sector, about: inst.about });

  return {
    listInstruments: () => INSTRUMENTS.map(describe),
    getInstrument: (symbol) => describe(getSeries(symbol).inst),
    hasInstrument: (symbol) => INSTRUMENTS.some((i) => i.symbol === symbol),
    getQuote,
    getQuotes: (symbols = INSTRUMENTS.map((i) => i.symbol)) => symbols.map(getQuote),
    getIndices: () => INDICES.map((i) => getQuote(i.symbol)),
    getDailyHistory,
    getIntraday,
    getStatus: () => {
      const today = sync();
      return {
        source: 'SIMULATED',
        session: 'OPEN',
        sessionDate: dateOf(today),
        tickSeconds: TICK_MS / 1000,
        asOf: new Date(dayStartMs(today) + currentTick(today) * TICK_MS).toISOString(),
        note: 'Prices are simulated for education. They are not live or delayed exchange prices.',
      };
    },
  };
}
