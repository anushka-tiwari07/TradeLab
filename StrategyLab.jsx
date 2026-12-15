import { useEffect, useState } from 'react';
import { api, plainPct, pct, rupees, signedRupees, toneOf, useData } from '../lib.js';
import { AIText, Async, Empty, ErrorState, Field, Loading, Stat } from '../ui.jsx';
import { LineChart, PriceChart, SERIES_COLORS } from '../charts.jsx';

const PERIODS = [[90, '3 months'], [180, '6 months'], [365, '1 year'], [730, '2 years']];
const shortDate = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' });

function Results({ r, request }) {
  const [explain, setExplain] = useState({ text: null, error: null, busy: false });
  useEffect(() => {
    setExplain({ text: null, error: null, busy: false });
  }, [r]);
  const m = r.metrics;
  const labels = r.prices.map((p) => shortDate(p.date));
  const indexOf = new Map(r.prices.map((p, i) => [p.date, i]));
  const overlays = Object.entries(r.overlays).map(([name, values], i) => ({ name, values, color: SERIES_COLORS[(i + 1) % SERIES_COLORS.length] }));
  const panes = Object.entries(r.panes);

  async function runExplain() {
    setExplain({ text: null, error: null, busy: true });
    try {
      const { explanation } = await api('/ai/explain/backtest', { method: 'POST', body: request });
      setExplain({ text: explanation, error: null, busy: false });
    } catch (err) {
      setExplain({ text: null, error: err.message, busy: false });
    }
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 px-6 py-3 border-b border-line bg-warn-soft text-sm2 text-warn">
        Historical simulation of {r.strategyLabel} on {r.input.symbol}, {shortDate(r.period.from)} – {shortDate(r.period.to)}, using simulated price data. Results describe the past of this dataset and are not a prediction.
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-x-6 gap-y-5 px-6 py-5 border-b border-line">
        <Stat label="Strategy return" value={pct(m.totalReturnPct)} tone={m.totalReturnPct} sub={`Final ₹${rupees(m.finalValue)}`} />
        <Stat label="Buy & hold return" value={pct(m.benchmarkReturnPct)} tone={m.benchmarkReturnPct} sub="Same stock, same costs" />
        <Stat label="Max drawdown" value={plainPct(m.maxDrawdownPct)} sub={`Buy & hold: ${plainPct(m.benchmarkMaxDrawdownPct)}`} />
        <Stat label="Closed trades" value={m.trades} sub={m.trades ? `${plainPct(m.winRatePct)} winners` : 'No completed trades'} />
        <Stat label="Avg. P&L per trade" value={m.trades ? signedRupees(m.avgTradePnl) : '—'} tone={m.avgTradePnl} />
        <Stat label="Avg. holding" value={m.trades ? `${m.avgHoldingDays} sessions` : '—'} />
        <Stat label="Time in market" value={plainPct(m.exposurePct)} />
        <Stat label="Open position at end" value={m.openPosition ? `${m.openPosition.qty} sh` : 'None'} sub={m.openPosition ? `Entered ${shortDate(m.openPosition.entryDate)}` : ''} />
      </div>

      <section className="px-6 py-4 border-b border-line">
        <div className="flex items-center justify-between mb-2">
          <h3 className="section-title">Price and signals</h3>
          <span className="caption">Triangles mark executions at the next session’s open: blue = buy, red = sell</span>
        </div>
        <PriceChart
          candles={r.prices.map((p) => ({ label: shortDate(p.date), o: p.o, h: p.h, l: p.l, c: p.c, v: 0 }))}
          type={r.prices.length > 200 ? 'line' : 'candle'}
          overlays={overlays}
          markers={r.markers.map((mk) => ({ index: indexOf.get(mk.date), side: mk.side }))}
          showVolume={false}
          height={340}
        />
        {panes.length > 0 && (
          <div className="border-t border-line mt-2 pt-2">
            <LineChart
              labels={labels}
              series={panes.map(([name, values], i) => ({ name, values, color: SERIES_COLORS[i] }))}
              refLines={r.input.strategy === 'RSI_REVERSION' ? [{ value: r.input.params.overbought, label: 'Overbought' }, { value: r.input.params.oversold, label: 'Oversold' }] : r.input.strategy === 'MACD' ? [{ value: 0, label: '0' }] : []}
              yDomain={r.input.strategy === 'RSI_REVERSION' ? [0, 100] : undefined}
              height={130}
              format={(v) => v.toFixed(r.input.strategy === 'MACD' ? 2 : 0)}
            />
          </div>
        )}
      </section>

      <section className="px-6 py-4 border-b border-line">
        <h3 className="section-title mb-2">Equity curve vs buy &amp; hold</h3>
        <LineChart
          labels={r.equity.map((e) => shortDate(e.date))}
          series={[
            { name: 'Strategy', color: '#2c6aa8', values: r.equity.map((e) => e.value) },
            { name: 'Buy & hold', color: '#8a8f98', values: r.benchmark.map((e) => e.value) },
          ]}
          format={(v) => v.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
          height={220}
        />
      </section>

      <section className="px-6 py-4 border-b border-line">
        <div className="flex items-center justify-between mb-3">
          <h3 className="section-title">AI explanation</h3>
          <button className="btn btn-secondary" disabled={explain.busy} onClick={runExplain}>
            {explain.busy ? 'Explaining…' : explain.text ? 'Explain again' : 'Explain this backtest'}
          </button>
        </div>
        {explain.error && <p className="text-sm2 text-down">{explain.error}</p>}
        {explain.text ? <AIText text={explain.text} /> : !explain.error && <p className="caption">The mentor explains how the strategy works, why these signals occurred, and its weaknesses. Numbers come from the backtest above.</p>}
      </section>

      <section>
        <h3 className="section-title px-6 py-3">Trades</h3>
        {r.trades.length === 0 ? (
          <Empty title="No completed trades in this period" />
        ) : (
          <div className="overflow-x-auto">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Entry</th>
                  <th className="num">Entry price</th>
                  <th>Exit</th>
                  <th className="num">Exit price</th>
                  <th className="num">Shares</th>
                  <th className="num">Sessions</th>
                  <th className="num">P&amp;L (after costs)</th>
                  <th className="num">Return</th>
                </tr>
              </thead>
              <tbody>
                {r.trades.map((t, i) => (
                  <tr key={i}>
                    <td className="tabular">{shortDate(t.entryDate)}</td>
                    <td className="num">{rupees(t.entryPrice)}</td>
                    <td className="tabular">{shortDate(t.exitDate)}</td>
                    <td className="num">{rupees(t.exitPrice)}</td>
                    <td className="num">{t.qty}</td>
                    <td className="num">{t.holdingDays}</td>
                    <td className={`num ${toneOf(t.pnl)}`}>{signedRupees(t.pnl)}</td>
                    <td className={`num ${toneOf(t.returnPct)}`}>{pct(t.returnPct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export default function StrategyLab() {
  const meta = useData(() => Promise.all([api('/lab/strategies'), api('/market/stocks')]).then(([s, m]) => ({ strategies: s.strategies, stocks: m.stocks })), []);
  const [form, setForm] = useState({ symbol: 'RELIANCE', strategy: 'SMA_CROSSOVER', days: 365, costPct: '0.1', capital: '100000', params: {} });
  const [run, setRun] = useState({ result: null, error: null, busy: false, request: null });

  const strategy = meta.data?.strategies.find((s) => s.id === form.strategy);
  const paramValue = (p) => form.params[p.key] ?? String(p.default);

  async function submit(e) {
    e.preventDefault();
    const request = {
      symbol: form.symbol,
      strategy: form.strategy,
      days: Number(form.days),
      costPct: Number(form.costPct),
      capital: Number(form.capital),
      params: Object.fromEntries(strategy.params.map((p) => [p.key, Number(paramValue(p))])),
    };
    setRun((r) => ({ ...r, busy: true, error: null }));
    try {
      const result = await api('/lab/backtest', { method: 'POST', body: request });
      setRun({ result, error: null, busy: false, request });
    } catch (err) {
      setRun((r) => ({ ...r, error: err, busy: false }));
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[280px_1fr] min-h-full">
      <aside className="border-b lg:border-b-0 lg:border-r border-line">
        <div className="panel-head border-t-0"><h1 className="section-title">Strategy Lab</h1></div>
        <Async state={meta}>
          {(d) => (
            <form onSubmit={submit} className="p-4 space-y-4" noValidate>
              <Field label="Stock">
                <select className="input" value={form.symbol} onChange={(e) => setForm({ ...form, symbol: e.target.value })}>
                  {d.stocks.map((s) => <option key={s.symbol} value={s.symbol}>{s.symbol} · {s.name}</option>)}
                </select>
              </Field>
              <Field label="Strategy">
                <select className="input" value={form.strategy} onChange={(e) => setForm({ ...form, strategy: e.target.value, params: {} })}>
                  {d.strategies.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </select>
              </Field>
              <div className="grid grid-cols-2 gap-3">
                {strategy?.params.map((p) => (
                  <Field key={p.key} label={p.key.replace(/([A-Z])/g, ' $1')} hint={`${p.min}–${p.max}`}>
                    <input className="input tabular" inputMode="decimal" value={paramValue(p)} onChange={(e) => setForm({ ...form, params: { ...form.params, [p.key]: e.target.value } })} />
                  </Field>
                ))}
              </div>
              <Field label="Historical period">
                <select className="input" value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })}>
                  {PERIODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Cost per side %" hint="Brokerage, taxes, slippage">
                  <input className="input tabular" inputMode="decimal" value={form.costPct} onChange={(e) => setForm({ ...form, costPct: e.target.value })} />
                </Field>
                <Field label="Capital ₹">
                  <input className="input tabular" inputMode="numeric" value={form.capital} onChange={(e) => setForm({ ...form, capital: e.target.value })} />
                </Field>
              </div>
              <button className="btn btn-primary w-full" disabled={run.busy}>{run.busy ? 'Running…' : 'Run backtest'}</button>
              <p className="caption leading-relaxed">
                Signals use only data available at each day’s close and execute at the next day’s open. Long-only, one position at a time, fully invested.
              </p>
            </form>
          )}
        </Async>
      </aside>
      <main className="min-w-0">
        {run.error && <ErrorState error={run.error} />}
        {run.busy && !run.result && <Loading label="Running backtest" />}
        {run.result ? <Results r={run.result} request={run.request} /> : !run.busy && !run.error && <Empty title="Choose a stock and strategy, then run a backtest" />}
      </main>
    </div>
  );
}
