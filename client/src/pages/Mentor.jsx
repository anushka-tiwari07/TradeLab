import { useEffect, useRef, useState } from 'react';
import { api, dateTime, hashParams, money, qty, signedMoney, signedRupees, toneOf, useData, rupees } from '../lib.js';
import { AIText, Async, Empty, ErrorState, KV, Loading, Tabs, useToast } from '../ui.jsx';
import { useSession } from '../App.jsx';

const STARTERS = [
  'Explain candlestick patterns with an example',
  'What is RSI and how is it calculated?',
  'How do I size a position using a stop-loss?',
  'Quiz me on risk-reward ratios',
  'Moving average crossover vs MACD: what is the difference?',
  'Why does diversification reduce risk?',
];

function AIStatus() {
  const status = useData(() => api('/ai/status'), []);
  if (!status.data || status.data.available) return null;
  return (
    <p className="px-6 py-2 border-b border-line bg-warn-soft text-sm2 text-warn">
      The AI service is not configured on this server, so explanations are unavailable. Every calculation (reviews, pattern detection, backtests, scenarios) still works.
    </p>
  );
}

// ---------------- Mentor chat ----------------
function Chat() {
  const { user } = useSession();
  const toast = useToast();
  const list = useData(() => api('/ai/conversations').then((r) => r.conversations), []);
  const [activeId, setActiveId] = useState(null);
  const [convo, setConvo] = useState(null);
  const [loadingConvo, setLoadingConvo] = useState(false);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(null);
  const [error, setError] = useState(null);
  const endRef = useRef(null);

  useEffect(() => {
    if (!activeId) {
      setConvo(null);
      return;
    }
    setLoadingConvo(true);
    api(`/ai/conversations/${activeId}`)
      .then((r) => setConvo(r.conversation))
      .catch((err) => setError(err.message))
      .finally(() => setLoadingConvo(false));
  }, [activeId]);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [convo, pending]);

  async function send(text) {
    const content = text.trim();
    if (!content || pending) return;
    setError(null);
    setPending(content);
    setDraft('');
    try {
      let id = activeId;
      if (!id) {
        const { conversation } = await api('/ai/conversations', { method: 'POST', body: {} });
        id = conversation._id;
        setActiveId(id);
      }
      const { conversation } = await api(`/ai/conversations/${id}/messages`, { method: 'POST', body: { content } });
      setConvo(conversation);
      list.reload(true);
    } catch (err) {
      setError(err.message);
      setDraft(content); // give the text back so it is not lost
      list.reload(true);
    } finally {
      setPending(null);
    }
  }

  async function remove(id) {
    if (!window.confirm('Delete this conversation?')) return;
    try {
      await api(`/ai/conversations/${id}`, { method: 'DELETE', body: {} });
      if (id === activeId) setActiveId(null);
      list.reload(true);
    } catch (err) {
      toast(err.message, 'down');
    }
  }

  const messages = convo?.messages ?? [];
  return (
    <div className="grid grid-cols-1 md:grid-cols-[240px_1fr] h-[calc(100vh-9.5rem)] min-h-[420px]">
      <aside className="border-b md:border-b-0 md:border-r border-line flex flex-col min-h-0">
        <div className="p-2 border-b border-line">
          <button className="btn btn-secondary w-full" onClick={() => setActiveId(null)}>New conversation</button>
        </div>
        <ul className="flex-1 overflow-y-auto">
          {(list.data ?? []).map((c) => (
            <li key={c._id} className={`group flex items-center border-b border-line ${c._id === activeId ? 'bg-accent-soft' : 'hover:bg-subtle'}`}>
              <button className="flex-1 min-w-0 text-left px-3 py-2 cursor-pointer" onClick={() => setActiveId(c._id)}>
                <div className="text-sm2 truncate">{c.title}</div>
                <div className="caption">{dateTime(c.updatedAt)}</div>
              </button>
              <button className="btn btn-ghost btn-sm invisible group-hover:visible mr-1" onClick={() => remove(c._id)} aria-label="Delete conversation">×</button>
            </li>
          ))}
          {list.data?.length === 0 && <li className="caption p-4">No conversations yet.</li>}
        </ul>
      </aside>
      <section className="flex flex-col min-h-0">
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-5">
          {loadingConvo && <Loading />}
          {!loadingConvo && messages.length === 0 && !pending && (
            <div className="max-w-xl">
              <p className="text-body">Ask about any trading concept. Explanations are pitched at your level: <span className="font-medium">{user.experienceLevel}</span> (change it in Settings).</p>
              <div className="flex flex-wrap gap-2 mt-4">
                {STARTERS.map((s) => (
                  <button key={s} className="btn btn-secondary" onClick={() => send(s)}>{s}</button>
                ))}
              </div>
            </div>
          )}
          {messages.map((m, i) => (
            <div key={i} className={m.role === 'user' ? 'flex justify-end' : ''}>
              {m.role === 'user' ? (
                <div className="max-w-[75%] bg-subtle border border-line rounded-sm px-3 py-2 text-body whitespace-pre-wrap">{m.content}</div>
              ) : (
                <div className="max-w-[85%]">
                  <div className="caption mb-1">Mentor</div>
                  <AIText text={m.content} />
                </div>
              )}
            </div>
          ))}
          {pending && (
            <>
              <div className="flex justify-end"><div className="max-w-[75%] bg-subtle border border-line rounded-sm px-3 py-2 text-body whitespace-pre-wrap">{pending}</div></div>
              <p className="caption">Mentor is writing…</p>
            </>
          )}
          <div ref={endRef} />
        </div>
        {error && <p className="px-6 py-2 text-sm2 text-down border-t border-line" role="alert">{error}</p>}
        <form
          className="flex gap-2 p-3 border-t border-line"
          onSubmit={(e) => {
            e.preventDefault();
            send(draft);
          }}
        >
          <textarea
            className="input flex-1 resize-none"
            rows={2}
            maxLength={4000}
            placeholder="Ask the mentor (Enter to send, Shift+Enter for a new line)"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send(draft);
              }
            }}
          />
          <button className="btn btn-primary self-end" disabled={!draft.trim() || !!pending}>Send</button>
        </form>
      </section>
    </div>
  );
}

// ---------------- Trade review ----------------
const List = ({ items }) => (
  <ul className="list-disc pl-5 space-y-1">
    {items.map((x, i) => <li key={i}>{x}</li>)}
  </ul>
);

function ReviewPanel({ tradeId }) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const load = (refresh = false) => {
    setState((s) => ({ ...s, loading: true, error: null }));
    api(`/ai/trades/${tradeId}/review`, { method: 'POST', body: { refresh } })
      .then((data) => setState({ data, error: null, loading: false }))
      .catch((error) => setState({ data: null, error, loading: false }));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    load(false);
  }, [tradeId]);

  if (state.loading && !state.data) return <Loading label="Reviewing trade" />;
  if (state.error) return <ErrorState error={state.error} onRetry={() => load(false)} />;
  const { facts: f, notes, review, aiError } = state.data;
  const yesNo = (v) => (v === null ? 'Not recorded' : v ? 'Yes' : 'No');
  return (
    <div className="grid grid-cols-1 xl:grid-cols-[320px_1fr]">
      <section className="px-5 py-4 xl:border-r border-line text-sm2">
        <h3 className="caption uppercase tracking-wide mb-1">Calculated facts</h3>
        <KV label="Instrument">{f.symbol} × {qty(f.quantity)}</KV>
        <KV label="Avg. entry / exit">₹{rupees(f.entryPrice)} / ₹{rupees(f.exitPrice)}</KV>
        <KV label="Profit / loss"><span className={toneOf(f.profitLoss)}>{signedRupees(f.profitLoss)} ({f.profitLossPct}%)</span></KV>
        <KV label="Holding time">{f.holdingHours} h</KV>
        <KV label="Position size at entry">{f.positionSizePctOfAccount === null ? '—' : `${f.positionSizePctOfAccount}% of account`}</KV>
        <KV label="Stop-loss / target">{f.stopLoss ? `₹${rupees(f.stopLoss)}` : '—'} / {f.target ? `₹${rupees(f.target)}` : '—'}</KV>
        <KV label="Planned reward:risk">{f.plannedRiskReward === null ? '—' : `${f.plannedRiskReward} : 1`}</KV>
        <KV label="Result in R">{f.realizedRMultiple === null ? '—' : `${f.realizedRMultiple} R`}</KV>
        <KV label="Capital at risk">{f.capitalAtRiskPct === null ? '—' : `${f.capitalAtRiskPct}%`}</KV>
        <KV label="Stop respected">{yesNo(f.stopRespected)}</KV>
        <KV label="Target reached">{yesNo(f.targetReached)}</KV>
        <KV label="Strategy">{f.strategy ?? '—'}</KV>
        {notes.length > 0 && (
          <>
            <h3 className="caption uppercase tracking-wide mt-4 mb-1">Rule-based observations</h3>
            <List items={notes} />
          </>
        )}
      </section>
      <section className="px-6 py-4 space-y-4 text-body">
        <div className="flex items-center justify-between">
          <h3 className="section-title">Mentor review</h3>
          <button className="btn btn-secondary btn-sm" disabled={state.loading} onClick={() => load(true)}>{state.loading ? 'Working…' : 'Regenerate'}</button>
        </div>
        {aiError && <p className="text-sm2 text-down">{aiError} The calculated facts on the left are still accurate.</p>}
        {review && (
          <>
            <div><div className="label">1. Trade summary</div><p>{review.summary}</p></div>
            <div><div className="label">2. What went well</div><List items={review.wentWell} /></div>
            <div><div className="label">3. What could be improved</div><List items={review.improve} /></div>
            <div><div className="label">4. Position sizing</div><p>{review.positionSizing}</p></div>
            <div><div className="label">5. Risk-reward</div><p>{review.riskReward}</p></div>
            <div><div className="label">6. Relevant concepts</div><List items={review.concepts} /></div>
            <div><div className="label">7. Lessons</div><List items={review.lessons} /></div>
            <p className="caption">Generated {dateTime(review.generatedAt)} from the facts shown. Educational feedback on a simulated trade, not financial advice.</p>
          </>
        )}
      </section>
    </div>
  );
}

function TradeReview() {
  const [selected, setSelected] = useState(() => hashParams().get('review'));
  const sells = useData(() => api('/trades?side=SELL&limit=50').then((r) => r.trades), []);
  return (
    <div className="grid grid-cols-1 md:grid-cols-[260px_1fr] min-h-[420px]">
      <aside className="border-b md:border-b-0 md:border-r border-line">
        <div className="px-3 py-2 caption border-b border-line">Closed trades (sells)</div>
        <Async state={sells} empty={(d) => d.length === 0} emptyTitle="No closed trades yet">
          {(d) => (
            <ul>
              {d.map((t) => (
                <li key={t._id}>
                  <button onClick={() => setSelected(t._id)} className={`w-full text-left px-3 py-2 border-b border-line cursor-pointer ${selected === t._id ? 'bg-accent-soft' : 'hover:bg-subtle'}`}>
                    <div className="flex justify-between text-sm2">
                      <span className="font-medium">{t.symbol} × {qty(t.qty)}</span>
                      <span className={`tabular ${toneOf(t.realizedPaise)}`}>{signedMoney(t.realizedPaise)}</span>
                    </div>
                    <div className="caption tabular">₹{money(t.pricePaise)} · {dateTime(t.executedAt)}</div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Async>
      </aside>
      <div className="min-w-0">{selected ? <ReviewPanel key={selected} tradeId={selected} /> : <Empty title="Select a closed trade to review">Link a journal entry (with stop-loss and target) to get a fuller review.</Empty>}</div>
    </div>
  );
}

// ---------------- Pattern detector ----------------
function Patterns() {
  const state = useData(() => api('/ai/mistakes'), []);
  const [ai, setAi] = useState({ text: null, error: null, busy: false });
  async function explain() {
    setAi({ text: null, error: null, busy: true });
    try {
      const { explanation } = await api('/ai/mistakes/explain', { method: 'POST', body: {} });
      setAi({ text: explanation, error: null, busy: false });
    } catch (err) {
      setAi({ text: null, error: err.message, busy: false });
    }
  }
  return (
    <Async state={state}>
      {(d) =>
        !d.sufficient ? (
          <Empty title="Not enough trading history yet">
            Pattern detection starts after {d.minimumTrades} trades (you have {d.tradesAnalyzed}). Patterns are only reported when the data supports them.
          </Empty>
        ) : (
          <div>
            <div className="flex items-center justify-between px-6 h-12 border-b border-line">
              <span className="text-sm2">{d.patterns.length ? `${d.patterns.length} pattern(s) found in ${d.tradesAnalyzed} trades` : `No problem patterns found in ${d.tradesAnalyzed} trades`}</span>
              {d.patterns.length > 0 && <button className="btn btn-secondary" disabled={ai.busy} onClick={explain}>{ai.busy ? 'Explaining…' : 'Explain with AI'}</button>}
            </div>
            {(ai.text || ai.error) && (
              <div className="px-6 py-4 border-b border-line">
                {ai.error ? <p className="text-sm2 text-down">{ai.error}</p> : <AIText text={ai.text} />}
              </div>
            )}
            {d.patterns.map((p) => (
              <section key={p.id} className="px-6 py-5 border-b border-line grid grid-cols-1 lg:grid-cols-2 gap-6 text-body">
                <div>
                  <h3 className="section-title">{p.title}</h3>
                  <div className="label mt-3">Evidence from your trades</div>
                  <List items={p.evidence} />
                </div>
                <div className="space-y-3">
                  <div><div className="label">Why it matters</div><p>{p.explanation} {p.consequences}</p></div>
                  <div><div className="label">What to practise</div><List items={p.recommendations} /></div>
                </div>
              </section>
            ))}
            {d.notEvaluated.length > 0 && (
              <div className="px-6 py-4">
                <div className="label">Checks not run (not enough data)</div>
                <ul className="caption space-y-0.5">{d.notEvaluated.map((n) => <li key={n.id}>{n.title}: {n.reason}</li>)}</ul>
              </div>
            )}
          </div>
        )
      }
    </Async>
  );
}

export default function Mentor() {
  const [tab, setTab] = useState(() => (hashParams().get('review') ? 'review' : 'chat'));
  return (
    <div>
      <div className="px-6 pt-4">
        <h1 className="section-title">TradeLab AI</h1>
        <Tabs
          tabs={[{ id: 'chat', label: 'Mentor' }, { id: 'review', label: 'Trade review' }, { id: 'patterns', label: 'Pattern detector' }]}
          value={tab}
          onChange={setTab}
          className="mt-2 border-b-0"
        />
      </div>
      <div className="border-t border-line">
        <AIStatus />
        {tab === 'chat' && <Chat />}
        {tab === 'review' && <TradeReview />}
        {tab === 'patterns' && <Patterns />}
      </div>
    </div>
  );
}
