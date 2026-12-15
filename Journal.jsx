import { useEffect, useState } from 'react';
import { api, dateTime, hashParams, money, navigate, qty, signedMoney, toneOf, useData } from '../lib.js';
import { Async, Field, Modal, Pagination, useToast } from '../ui.jsx';

const STRATEGIES = ['Breakout', 'Moving average crossover', 'RSI reversal', 'MACD crossover', 'Bollinger Band reversion', 'Support bounce', 'Trend following', 'News / event'];
const OUTCOMES = ['OPEN', 'WIN', 'LOSS', 'BREAKEVEN'];
const outcomeBadge = { OPEN: 'badge-accent', WIN: 'badge-up', LOSS: 'badge-down', BREAKEVEN: 'badge-neutral' };
const toInput = (paise) => (paise ? (paise / 100).toFixed(2) : '');

const blank = { symbol: '', strategy: '', reason: '', expectedMove: '', entryPrice: '', exitPrice: '', stopLoss: '', target: '', outcome: 'OPEN', observations: '', lessons: '' };

function fromEntry(e) {
  return {
    symbol: e.symbol, strategy: e.strategy ?? '', reason: e.reason ?? '', expectedMove: e.expectedMove ?? '',
    entryPrice: toInput(e.entryPaise), exitPrice: toInput(e.exitPaise), stopLoss: toInput(e.stopLossPaise), target: toInput(e.targetPaise),
    outcome: e.outcome, observations: e.observations ?? '', lessons: e.lessons ?? '',
  };
}

function Editor({ entry, trade, onClose, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState(entry ? fromEntry(entry) : { ...blank, symbol: trade?.symbol ?? '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function save(e) {
    e.preventDefault();
    setError(null);
    if (!entry && !trade && !form.symbol.trim()) return setError('Symbol is required');
    setBusy(true);
    const body = { ...form, expectedMove: form.expectedMove || undefined };
    try {
      if (entry) await api(`/journal/${entry._id}`, { method: 'PATCH', body });
      else await api('/journal', { method: 'POST', body: { ...body, tradeId: trade?._id } });
      toast('Journal entry saved');
      onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm('Delete this journal entry?')) return;
    try {
      await api(`/journal/${entry._id}`, { method: 'DELETE', body: {} });
      toast('Journal entry deleted');
      onSaved();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <Modal open onClose={onClose} title={entry ? `Journal: ${entry.symbol}` : 'New journal entry'} width="max-w-2xl">
      <form onSubmit={save} noValidate>
        <div className="p-5 grid grid-cols-2 md:grid-cols-4 gap-4 max-h-[65vh] overflow-y-auto">
          {trade && (
            <p className="col-span-full text-sm2 bg-subtle border border-line rounded-sm px-3 py-2 tabular">
              Linked to {trade.side} {qty(trade.qty)} {trade.symbol} at ₹{money(trade.pricePaise)} on {dateTime(trade.executedAt)}. Entry/exit prices are filled from the actual execution if left blank.
            </p>
          )}
          <Field label="Symbol" className="col-span-1">
            <input className="input uppercase" value={form.symbol} disabled={!!entry || !!trade} onChange={set('symbol')} />
          </Field>
          <Field label="Strategy" className="col-span-2">
            <input className="input" list="strategies" value={form.strategy} onChange={set('strategy')} maxLength={80} />
            <datalist id="strategies">{STRATEGIES.map((s) => <option key={s} value={s} />)}</datalist>
          </Field>
          <Field label="Expected move">
            <select className="input" value={form.expectedMove} onChange={set('expectedMove')}>
              <option value="">—</option>
              <option value="UP">Up</option>
              <option value="DOWN">Down</option>
              <option value="SIDEWAYS">Sideways</option>
            </select>
          </Field>
          <Field label="Reason for entering" className="col-span-full">
            <textarea className="input" rows={2} value={form.reason} onChange={set('reason')} maxLength={2000} />
          </Field>
          <Field label="Entry price (₹)"><input className="input tabular" inputMode="decimal" value={form.entryPrice} onChange={set('entryPrice')} /></Field>
          <Field label="Stop-loss (₹)"><input className="input tabular" inputMode="decimal" value={form.stopLoss} onChange={set('stopLoss')} /></Field>
          <Field label="Target (₹)"><input className="input tabular" inputMode="decimal" value={form.target} onChange={set('target')} /></Field>
          <Field label="Exit price (₹)"><input className="input tabular" inputMode="decimal" value={form.exitPrice} onChange={set('exitPrice')} /></Field>
          <Field label="Outcome">
            <select className="input" value={form.outcome} onChange={set('outcome')}>
              {OUTCOMES.map((o) => <option key={o} value={o}>{o[0] + o.slice(1).toLowerCase()}</option>)}
            </select>
          </Field>
          <div className="col-span-3 self-end caption pb-2">
            {entry?.riskReward ? `Planned reward-to-risk: ${entry.riskReward} : 1` : 'Reward-to-risk is calculated from entry, stop-loss and target when you save.'}
          </div>
          <Field label="Observations" className="col-span-full">
            <textarea className="input" rows={3} value={form.observations} onChange={set('observations')} maxLength={4000} />
          </Field>
          <Field label="Lessons learned" className="col-span-full">
            <textarea className="input" rows={2} value={form.lessons} onChange={set('lessons')} maxLength={4000} />
          </Field>
        </div>
        <div className="flex items-center gap-2 px-5 py-3 border-t border-line">
          {entry && <button type="button" className="btn btn-danger-text" onClick={remove}>Delete</button>}
          <p className="flex-1 text-sm2 text-down" role="alert">{error}</p>
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save entry'}</button>
        </div>
      </form>
    </Modal>
  );
}

export default function Journal() {
  const [page, setPage] = useState(1);
  const [symbol, setSymbol] = useState('');
  const [outcome, setOutcome] = useState('');
  const [editing, setEditing] = useState(null); // { entry } | { trade } | {}
  const params = new URLSearchParams({ page, limit: 20, ...(symbol && { symbol }), ...(outcome && { outcome }) });
  const state = useData(() => api(`/journal?${params}`), [params.toString()]);

  // Deep link from the tradebook: #/journal?trade=<id>
  useEffect(() => {
    const id = hashParams().get('trade');
    if (!id) return;
    api(`/trades/${id}`)
      .then(({ trade }) => setEditing({ trade }))
      .catch(() => {});
  }, []);

  const close = () => {
    setEditing(null);
    if (hashParams().get('trade')) navigate('/journal');
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 px-6 h-14 border-b border-line">
        <h1 className="section-title mr-2">Trading journal</h1>
        <input className="input w-40" placeholder="Symbol" value={symbol} onChange={(e) => { setSymbol(e.target.value.trim().toUpperCase()); setPage(1); }} aria-label="Filter by symbol" />
        <select className="input w-36" value={outcome} onChange={(e) => { setOutcome(e.target.value); setPage(1); }} aria-label="Filter by outcome">
          <option value="">All outcomes</option>
          {OUTCOMES.map((o) => <option key={o} value={o}>{o[0] + o.slice(1).toLowerCase()}</option>)}
        </select>
        <div className="flex-1" />
        <button className="btn btn-primary" onClick={() => setEditing({})}>New entry</button>
      </div>
      <p className="caption px-6 py-2 border-b border-line">Tip: open the Tradebook (Orders → Tradebook) and choose “Journal” on a trade to link the entry to its execution. Linked plans are used by the AI trade review.</p>
      <Async state={state} empty={(d) => d.entries.length === 0} emptyTitle="No journal entries yet">
        {(d) => (
          <>
            <div className="overflow-x-auto">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Instrument</th>
                    <th>Strategy</th>
                    <th className="num">Entry</th>
                    <th className="num">Stop-loss</th>
                    <th className="num">Target</th>
                    <th className="num">R:R</th>
                    <th className="num">Exit</th>
                    <th className="num">Trade P&amp;L</th>
                    <th>Outcome</th>
                  </tr>
                </thead>
                <tbody>
                  {d.entries.map((e) => (
                    <tr key={e._id} className="cursor-pointer" onClick={() => setEditing({ entry: e })}>
                      <td className="tabular text-muted">{dateTime(e.createdAt)}</td>
                      <td className="font-medium">{e.symbol}{e.trade && <span className="caption ml-1.5">{e.trade.side}</span>}</td>
                      <td className="max-w-56 truncate">{e.strategy || '—'}</td>
                      <td className="num">{e.entryPaise ? money(e.entryPaise) : '—'}</td>
                      <td className="num">{e.stopLossPaise ? money(e.stopLossPaise) : '—'}</td>
                      <td className="num">{e.targetPaise ? money(e.targetPaise) : '—'}</td>
                      <td className="num">{e.riskReward ? `${e.riskReward}:1` : '—'}</td>
                      <td className="num">{e.exitPaise ? money(e.exitPaise) : '—'}</td>
                      <td className={`num ${toneOf(e.trade?.realizedPaise)}`}>{e.trade?.side === 'SELL' ? signedMoney(e.trade.realizedPaise) : '—'}</td>
                      <td><span className={`badge ${outcomeBadge[e.outcome]}`}>{e.outcome.toLowerCase()}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={d.page} limit={d.limit} total={d.total} onPage={setPage} />
          </>
        )}
      </Async>
      {editing && (
        <Editor
          entry={editing.entry}
          trade={editing.trade}
          onClose={close}
          onSaved={() => {
            close();
            state.reload(true);
          }}
        />
      )}
    </div>
  );
}
