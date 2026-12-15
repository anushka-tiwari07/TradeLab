import { useState } from 'react';
import { api, compact, money, pct, signedMoney, qty, toneOf, useData } from '../lib.js';
import { Async, ErrorState, KV, Loading, SimulatedNote } from '../ui.jsx';
import { LineChart, PriceChart } from '../charts.jsx';
import { useOrderWindow } from '../App.jsx';

const RANGES = [
  { id: '1D', days: 0 },
  { id: '1M', days: 30 },
  { id: '3M', days: 90 },
  { id: '6M', days: 180 },
  { id: '1Y', days: 365 },
  { id: '2Y', days: 730 },
];
const shortDate = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' });
const hhmm = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
const toRupees = (v) => (v === null || v === undefined ? null : v / 100);

function Toggle({ on, onChange, children }) {
  return (
    <button className={`btn btn-sm ${on ? 'btn-secondary text-accent border-accent' : 'btn-ghost'}`} aria-pressed={on} onClick={() => onChange(!on)}>
      {children}
    </button>
  );
}

function ChartPanel({ symbol }) {
  const [range, setRange] = useState('6M');
  const [type, setType] = useState('candle');
  const [show, setShow] = useState({ sma20: true, sma50: false, volume: true, rsi: false });
  const days = RANGES.find((r) => r.id === range).days;
  const state = useData(
    () => (days ? api(`/market/stocks/${symbol}/history?days=${days}`) : api(`/market/stocks/${symbol}/intraday?interval=5`)),
    [symbol, days],
    { refreshMs: 5000 }
  );
  const intraday = days === 0;
  const raw = state.data?.candles ?? [];
  const candles = raw.map((c) => ({
    label: intraday ? hhmm(c.time) : shortDate(c.date),
    o: c.o / 100, h: c.h / 100, l: c.l / 100, c: c.c / 100, v: c.v,
  }));
  const overlays = intraday
    ? []
    : [
        show.sma20 && { name: 'SMA 20', color: '#c47a12', values: raw.map((c) => toRupees(c.sma20)) },
        show.sma50 && { name: 'SMA 50', color: '#6b4fa3', values: raw.map((c) => toRupees(c.sma50)) },
      ].filter(Boolean);

  return (
    <section className="border-b border-line">
      <div className="flex flex-wrap items-center gap-2 px-6 h-11 border-b border-line">
        <div className="flex" role="group" aria-label="Range">
          {RANGES.map((r) => (
            <button key={r.id} className={`btn btn-sm ${range === r.id ? 'btn-secondary text-accent border-accent' : 'btn-ghost'}`} onClick={() => setRange(r.id)}>
              {r.id}
            </button>
          ))}
        </div>
        <span className="w-px h-5 bg-line mx-1" />
        <Toggle on={type === 'candle'} onChange={() => setType(type === 'candle' ? 'line' : 'candle')}>
          {type === 'candle' ? 'Candles' : 'Line'}
        </Toggle>
        <Toggle on={show.volume} onChange={(v) => setShow({ ...show, volume: v })}>Volume</Toggle>
        {!intraday && (
          <>
            <Toggle on={show.sma20} onChange={(v) => setShow({ ...show, sma20: v })}>SMA 20</Toggle>
            <Toggle on={show.sma50} onChange={(v) => setShow({ ...show, sma50: v })}>SMA 50</Toggle>
            <Toggle on={show.rsi} onChange={(v) => setShow({ ...show, rsi: v })}>RSI 14</Toggle>
          </>
        )}
        <div className="flex-1" />
        <span className="caption">{intraday ? '5-minute bars, today' : 'Daily bars'} · simulated</span>
      </div>
      <div className="px-6 pt-3 pb-2">
        {state.loading && !state.data ? (
          <Loading />
        ) : state.error ? (
          <ErrorState error={state.error} onRetry={state.reload} />
        ) : (
          <>
            <PriceChart candles={candles} type={type} overlays={overlays} showVolume={show.volume} height={380} />
            {show.rsi && !intraday && (
              <div className="mt-2 border-t border-line pt-2">
                <LineChart
                  labels={candles.map((c) => c.label)}
                  series={[{ name: 'RSI 14', color: '#2c6aa8', values: raw.map((c) => c.rsi14) }]}
                  refLines={[{ value: 70, label: '70' }, { value: 30, label: '30' }]}
                  yDomain={[0, 100]}
                  height={130}
                  format={(v) => v.toFixed(0)}
                />
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function Indicators({ symbol, ltp }) {
  const state = useData(() => api(`/market/stocks/${symbol}/history?days=365`), [symbol]);
  return (
    <Async state={state}>
      {(d) => {
        const done = d.candles.filter((c) => !c.partial);
        const last = d.candles[d.candles.length - 1];
        const hi52 = Math.max(...d.candles.map((c) => c.h));
        const lo52 = Math.min(...d.candles.map((c) => c.l));
        const rsi = last.rsi14;
        return (
          <>
            <KV label="52-week high">{money(hi52)}</KV>
            <KV label="52-week low">{money(lo52)}</KV>
            <KV label="SMA 20">
              {money(last.sma20)} <span className="caption">({ltp >= last.sma20 ? 'price above' : 'price below'})</span>
            </KV>
            <KV label="SMA 50">
              {money(last.sma50)} <span className="caption">({ltp >= last.sma50 ? 'price above' : 'price below'})</span>
            </KV>
            <KV label="RSI 14">
              {rsi ?? '—'} <span className="caption">{rsi >= 70 ? '(above 70)' : rsi <= 30 ? '(below 30)' : ''}</span>
            </KV>
            <KV label="Sessions of history">{done.length}</KV>
          </>
        );
      }}
    </Async>
  );
}

export default function Stock({ symbol }) {
  const openOrder = useOrderWindow();
  const state = useData(() => api(`/market/stocks/${encodeURIComponent(symbol)}`), [symbol], { refreshMs: 5000 });
  const portfolio = useData(() => api('/portfolio'), [], { reloadOnTrade: true });

  if (state.loading && !state.data) return <Loading />;
  if (state.error && !state.data) return <ErrorState error={state.error} onRetry={state.reload} />;
  const { instrument, quote: q } = state.data;
  const holding = portfolio.data?.holdings.find((h) => h.symbol === symbol);
  const rangePos = q.highPaise > q.lowPaise ? ((q.ltpPaise - q.lowPaise) / (q.highPaise - q.lowPaise)) * 100 : 50;

  return (
    <div>
      <header className="flex flex-wrap items-end gap-x-6 gap-y-3 px-6 py-4 border-b border-line">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-[18px] font-semibold">{symbol}</h1>
            <span className="caption">NSE · {instrument.sector}</span>
            <SimulatedNote>Simulated price</SimulatedNote>
          </div>
          <div className="caption">{instrument.name}</div>
        </div>
        <div className="tabular">
          <span className={`text-figure ${toneOf(q.changePct)}`}>₹{money(q.ltpPaise)}</span>
          <span className={`ml-2 text-body ${toneOf(q.changePct)}`}>
            {signedMoney(q.changePaise)} ({pct(q.changePct)})
          </span>
        </div>
        <div className="flex-1" />
        <div className="flex gap-2">
          <button className="btn btn-buy w-20" onClick={() => openOrder({ symbol, side: 'BUY' })}>Buy</button>
          <button className="btn btn-sell w-20" onClick={() => openOrder({ symbol, side: 'SELL' })}>Sell</button>
        </div>
      </header>

      <div className="grid grid-cols-1 xl:grid-cols-[1fr_300px]">
        <div className="min-w-0 xl:border-r border-line">
          <ChartPanel symbol={symbol} />
        </div>
        <aside className="px-5 py-4 space-y-6 text-sm2">
          <section>
            <h2 className="caption uppercase tracking-wide mb-1">Today</h2>
            <KV label="Open">{money(q.openPaise)}</KV>
            <KV label="High">{money(q.highPaise)}</KV>
            <KV label="Low">{money(q.lowPaise)}</KV>
            <KV label="Prev. close">{money(q.prevClosePaise)}</KV>
            <KV label="Volume">{compact(q.volume)}</KV>
            <div className="pt-3">
              <div className="flex justify-between caption tabular"><span>{money(q.lowPaise)}</span><span>Day range</span><span>{money(q.highPaise)}</span></div>
              <div className="relative h-1.5 bg-subtle border border-line mt-1">
                <div className="absolute top-[-3px] w-0.5 h-2.5 bg-ink" style={{ left: `${rangePos}%` }} />
              </div>
            </div>
          </section>
          <section>
            <h2 className="caption uppercase tracking-wide mb-1">Technical readings</h2>
            <Indicators symbol={symbol} ltp={q.ltpPaise} />
          </section>
          <section>
            <h2 className="caption uppercase tracking-wide mb-1">Your position</h2>
            {holding ? (
              <>
                <KV label="Quantity">{qty(holding.qty)}{holding.reservedQty ? ` (${qty(holding.reservedQty)} reserved)` : ''}</KV>
                <KV label="Avg. price">{money(holding.avgPricePaise)}</KV>
                <KV label="Invested">{money(holding.investedPaise)}</KV>
                <KV label="Unrealised P&L"><span className={toneOf(holding.unrealizedPaise)}>{signedMoney(holding.unrealizedPaise)} ({pct(holding.unrealizedPct)})</span></KV>
              </>
            ) : (
              <p className="caption py-2">You do not hold {symbol}.</p>
            )}
          </section>
          <section>
            <h2 className="caption uppercase tracking-wide mb-1">About</h2>
            <p className="text-sm2 leading-relaxed">{instrument.about}</p>
            <p className="caption mt-2">Company name and sector are real. Prices, volumes and history on TradeLab are simulated and do not reflect the actual stock.</p>
          </section>
        </aside>
      </div>
    </div>
  );
}
