import { useState } from 'react';
import { api, plainPct, pct, rupees, signedRupees, toneOf, useData } from '../lib.js';
import { AIText, Field, KV, Stat, Tabs } from '../ui.jsx';

const KINDS = [
  { id: 'shock', label: 'Price shock on my portfolio' },
  { id: 'stop-loss', label: 'Stop-loss effect' },
  { id: 'risk', label: 'Volatility and diversification' },
];

function useScenario(kind) {
  const [s, setS] = useState({ result: null, error: null, busy: false, body: null, ai: null, aiError: null, aiBusy: false });
  const run = async (body) => {
    setS({ result: null, error: null, busy: true, body, ai: null, aiError: null, aiBusy: false });
    try {
      const result = await api(`/lab/scenarios/${kind}`, { method: 'POST', body });
      setS((x) => ({ ...x, result, busy: false }));
    } catch (err) {
      setS((x) => ({ ...x, error: err.message, busy: false }));
    }
  };
  const explain = async () => {
    setS((x) => ({ ...x, aiBusy: true, aiError: null }));
    try {
      const { explanation } = await api(`/ai/explain/scenario/${kind}`, { method: 'POST', body: s.body });
      setS((x) => ({ ...x, ai: explanation, aiBusy: false }));
    } catch (err) {
      setS((x) => ({ ...x, aiError: err.message, aiBusy: false }));
    }
  };
  return { ...s, run, explain };
}

function Explain({ sc }) {
  if (!sc.result) return null;
  return (
    <section className="border-t border-line px-6 py-4">
      <div className="flex items-center justify-between mb-2">
        <h3 className="section-title">AI explanation</h3>
        <button className="btn btn-secondary" disabled={sc.aiBusy} onClick={sc.explain}>{sc.aiBusy ? 'Explaining…' : 'Explain this result'}</button>
      </div>
      {sc.aiError && <p className="text-sm2 text-down">{sc.aiError}</p>}
      {sc.ai ? <AIText text={sc.ai} /> : !sc.aiError && <p className="caption">The calculation above is done by TradeLab; the mentor only explains it.</p>}
    </section>
  );
}

function Shock() {
  const sc = useScenario('shock');
  const portfolio = useData(() => api('/portfolio'), []);
  const [market, setMarket] = useState('-5');
  const [overrides, setOverrides] = useState({});
  const holdings = portfolio.data?.holdings ?? [];

  const submit = (e) => {
    e.preventDefault();
    const o = Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)]));
    sc.run({ marketMovePct: Number(market), overrides: o });
  };

  return (
    <>
      <form onSubmit={submit} className="px-6 py-4 space-y-4 border-b border-line" noValidate>
        <p className="caption">Apply a hypothetical move to the stocks you hold. Cash is unaffected. Leave a stock blank to use the market-wide move.</p>
        <div className="flex flex-wrap items-end gap-4">
          <Field label="Market-wide move %" className="w-44">
            <input className="input tabular" inputMode="decimal" value={market} onChange={(e) => setMarket(e.target.value)} />
          </Field>
          {holdings.map((h) => (
            <Field key={h.symbol} label={`${h.symbol} %`} className="w-32">
              <input className="input tabular" inputMode="decimal" placeholder={market} value={overrides[h.symbol] ?? ''} onChange={(e) => setOverrides({ ...overrides, [h.symbol]: e.target.value })} />
            </Field>
          ))}
          <button className="btn btn-primary" disabled={sc.busy}>{sc.busy ? 'Calculating…' : 'Calculate'}</button>
        </div>
        {portfolio.data && holdings.length === 0 && <p className="text-sm2 text-warn">You have no holdings, so a price shock changes nothing. Buy a stock first, or try the other scenarios.</p>}
      </form>
      {sc.error && <p className="px-6 py-3 text-sm2 text-down">{sc.error}</p>}
      {sc.result && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-5 px-6 py-5 border-b border-line">
            <Stat label="Account value now" value={`₹${rupees(sc.result.totalBefore)}`} />
            <Stat label="After scenario" value={`₹${rupees(sc.result.totalAfter)}`} />
            <Stat label="Change" value={signedRupees(sc.result.change)} tone={sc.result.change} sub={pct(sc.result.changePct)} />
            <Stat label="Cash (unchanged)" value={`₹${rupees(sc.result.cash)}`} />
          </div>
          {sc.result.rows.length > 0 && (
            <table className="tbl">
              <thead><tr><th>Stock</th><th className="num">Qty</th><th className="num">Move</th><th className="num">Value now</th><th className="num">Value after</th><th className="num">Change</th></tr></thead>
              <tbody>
                {sc.result.rows.map((r) => (
                  <tr key={r.symbol}>
                    <td className="font-medium">{r.symbol}</td>
                    <td className="num">{r.qty}</td>
                    <td className={`num ${toneOf(r.movePct)}`}>{pct(r.movePct)}</td>
                    <td className="num">{rupees(r.valueBefore)}</td>
                    <td className="num">{rupees(r.valueAfter)}</td>
                    <td className={`num ${toneOf(r.change)}`}>{signedRupees(r.change)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
      <Explain sc={sc} />
    </>
  );
}

function StopLoss() {
  const sc = useScenario('stop-loss');
  const [f, setF] = useState({ entryPrice: '1000', quantity: '50', stopLossPct: '5', priceFallPct: '15', capital: '1000000', gapDown: false });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const submit = (e) => {
    e.preventDefault();
    sc.run({ ...f, entryPrice: Number(f.entryPrice), quantity: Number(f.quantity), stopLossPct: Number(f.stopLossPct), priceFallPct: Number(f.priceFallPct), capital: Number(f.capital) });
  };
  const r = sc.result;
  return (
    <>
      <form onSubmit={submit} className="px-6 py-4 border-b border-line" noValidate>
        <div className="flex flex-wrap items-end gap-4">
          <Field label="Entry price ₹" className="w-32"><input className="input tabular" value={f.entryPrice} onChange={set('entryPrice')} /></Field>
          <Field label="Quantity" className="w-28"><input className="input tabular" value={f.quantity} onChange={set('quantity')} /></Field>
          <Field label="Stop-loss below entry %" className="w-44"><input className="input tabular" value={f.stopLossPct} onChange={set('stopLossPct')} /></Field>
          <Field label="Price falls by %" className="w-36"><input className="input tabular" value={f.priceFallPct} onChange={set('priceFallPct')} /></Field>
          <Field label="Account size ₹" className="w-36"><input className="input tabular" value={f.capital} onChange={set('capital')} /></Field>
          <label className="flex items-center gap-2 h-8 text-body cursor-pointer">
            <input type="checkbox" checked={f.gapDown} onChange={set('gapDown')} className="accent-[#2c6aa8]" />
            Price gaps below the stop
          </label>
          <button className="btn btn-primary" disabled={sc.busy}>{sc.busy ? 'Calculating…' : 'Calculate'}</button>
        </div>
      </form>
      {sc.error && <p className="px-6 py-3 text-sm2 text-down">{sc.error}</p>}
      {r && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-0">
          <div className="px-6 py-4 md:border-r border-line text-sm2">
            <KV label="Position value">₹{rupees(r.positionValue)}</KV>
            <KV label="Stop-loss price">₹{rupees(r.stopPrice)}</KV>
            <KV label="Price after fall">₹{rupees(r.finalPrice)}</KV>
            <KV label="Stop triggered">{r.stopTriggered ? 'Yes' : 'No'}</KV>
            <KV label="Exit price">₹{rupees(r.exitPrice)}</KV>
          </div>
          <div className="px-6 py-4 text-sm2">
            <KV label="Loss without stop-loss"><span className="text-down">₹{rupees(r.lossWithoutStop)}</span></KV>
            <KV label="Loss with stop-loss"><span className="text-down">₹{rupees(r.lossWithStop)}</span></KV>
            <KV label="Loss avoided">₹{rupees(r.lossSaved)}</KV>
            <KV label="Planned risk (entry to stop)">₹{rupees(r.plannedRisk)} · {plainPct(r.plannedRiskPctOfCapital)} of account</KV>
            <KV label="Actual loss as % of account">{plainPct(r.actualLossPctOfCapital)}</KV>
          </div>
          {r.input.gapDown && r.stopTriggered && (
            <p className="col-span-full px-6 py-3 border-t border-line text-sm2 text-warn">A stop-loss becomes a market order once touched. When the price opens below it, the exit happens at the gapped price, so the stop gives no protection in this case.</p>
          )}
        </div>
      )}
      <Explain sc={sc} />
    </>
  );
}

function Risk() {
  const sc = useScenario('risk');
  const stocks = useData(() => api('/market/stocks').then((r) => r.stocks), []);
  const [picked, setPicked] = useState(['TCS', 'HDFCBANK', 'ITC', 'SUNPHARMA', 'NTPC']);
  const [weights, setWeights] = useState(null);
  const [lookbackDays, setLookback] = useState('180');
  const [volMultiplier, setVol] = useState('1');
  const [value, setValue] = useState('1000000');
  const [note, setNote] = useState(null);

  const toggle = (s) => {
    setWeights(null);
    setPicked((p) => (p.includes(s) ? p.filter((x) => x !== s) : p.length >= 10 ? p : [...p, s]));
  };
  async function useHoldings() {
    const p = await api('/portfolio');
    if (!p.holdings.length) return setNote('You have no holdings yet.');
    setNote(null);
    setPicked(p.holdings.slice(0, 10).map((h) => h.symbol));
    setWeights(p.holdings.slice(0, 10).map((h) => h.currentValuePaise));
    setValue(String(Math.round(p.summary.holdingsValuePaise / 100)));
  }
  const submit = (e) => {
    e.preventDefault();
    sc.run({ symbols: picked, weights: weights ?? undefined, lookbackDays: Number(lookbackDays), volMultiplier: Number(volMultiplier), portfolioValue: Number(value) });
  };
  const r = sc.result;
  return (
    <>
      <form onSubmit={submit} className="px-6 py-4 space-y-4 border-b border-line" noValidate>
        <div>
          <div className="flex items-center justify-between">
            <span className="label">Stocks ({picked.length}/10) {weights ? '· weighted by your holdings' : '· equal weight'}</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={useHoldings}>Use my holdings</button>
          </div>
          <div className="flex flex-wrap gap-1.5 mt-1">
            {(stocks.data ?? []).map((s) => (
              <button type="button" key={s.symbol} onClick={() => toggle(s.symbol)} aria-pressed={picked.includes(s.symbol)} className={`btn btn-sm ${picked.includes(s.symbol) ? 'btn-secondary border-accent text-accent' : 'btn-secondary text-muted'}`}>
                {s.symbol}
              </button>
            ))}
          </div>
          {note && <p className="caption mt-1">{note}</p>}
        </div>
        <div className="flex flex-wrap items-end gap-4">
          <Field label="Lookback" className="w-36">
            <select className="input" value={lookbackDays} onChange={(e) => setLookback(e.target.value)}>
              <option value="90">90 sessions</option><option value="180">180 sessions</option><option value="365">365 sessions</option>
            </select>
          </Field>
          <Field label={`Volatility × ${Number(volMultiplier).toFixed(1)}`} className="w-48" hint="1.0 = historical level">
            <input type="range" min="0.5" max="3" step="0.1" value={volMultiplier} onChange={(e) => setVol(e.target.value)} className="w-full accent-[#2c6aa8]" />
          </Field>
          <Field label="Portfolio value ₹" className="w-40"><input className="input tabular" value={value} onChange={(e) => setValue(e.target.value)} /></Field>
          <button className="btn btn-primary" disabled={!picked.length || sc.busy}>{sc.busy ? 'Calculating…' : 'Calculate'}</button>
        </div>
      </form>
      {sc.error && <p className="px-6 py-3 text-sm2 text-down">{sc.error}</p>}
      {r && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-5 px-6 py-5 border-b border-line">
            <Stat label="Portfolio daily volatility" value={plainPct(r.portfolioDailyVolPct)} sub={`${plainPct(r.portfolioAnnualVolPct)} annualised`} />
            <Stat label="Avg. single-stock volatility" value={plainPct(r.weightedAvgDailyVolPct)} sub="Weighted, daily" />
            <Stat label="Diversification benefit" value={plainPct(r.diversificationBenefitPct)} sub="Volatility reduction" />
            <Stat label="1-day 95% VaR" value={`₹${rupees(r.oneDayVaR95)}`} sub={`Worst past day: ${pct(r.worstHistoricalDayPct)}`} />
          </div>
          <div className="overflow-x-auto">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Stock</th><th className="num">Weight</th><th className="num">Daily vol.</th><th className="num">Annual vol.</th>
                  {r.stocks.map((s) => <th key={s.symbol} className="num">{s.symbol}</th>)}
                </tr>
              </thead>
              <tbody>
                {r.stocks.map((s, i) => (
                  <tr key={s.symbol}>
                    <td className="font-medium">{s.symbol}</td>
                    <td className="num">{plainPct(s.weightPct)}</td>
                    <td className="num">{plainPct(s.dailyVolPct)}</td>
                    <td className="num">{plainPct(s.annualVolPct)}</td>
                    {r.correlation[i].map((c, j) => <td key={j} className="num text-muted">{c.toFixed(2)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="caption px-6 py-3">{r.method} Correlations shown on the right. Based on {r.sessions} simulated sessions; a hypothetical calculation, not a forecast.</p>
        </>
      )}
      <Explain sc={sc} />
    </>
  );
}

export default function Scenarios() {
  const [kind, setKind] = useState('shock');
  return (
    <div>
      <div className="px-6 pt-4">
        <h1 className="section-title">Market scenario simulator</h1>
        <p className="caption mt-0.5">Hypothetical “what if” calculations. They show the arithmetic of risk; they do not forecast prices.</p>
        <Tabs tabs={KINDS} value={kind} onChange={setKind} className="mt-3 border-b-0" />
      </div>
      <div className="border-t border-line">
        {kind === 'shock' && <Shock />}
        {kind === 'stop-loss' && <StopLoss />}
        {kind === 'risk' && <Risk />}
      </div>
    </div>
  );
}
