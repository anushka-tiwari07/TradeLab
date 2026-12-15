import { useState } from 'react';
import { api, dateTime, emitTrade, money, navigate, qty, signedMoney, toneOf, useData } from '../lib.js';
import { Async, Pagination, SortTh, Tabs, useToast } from '../ui.jsx';

const TABS = [
  { id: 'OPEN', label: 'Open' },
  { id: 'FILLED', label: 'Executed' },
  { id: 'REJECTED', label: 'Rejected' },
  { id: 'CANCELLED', label: 'Cancelled' },
  { id: 'ALL', label: 'All orders' },
  { id: 'TRADES', label: 'Tradebook' },
];

const statusBadge = { OPEN: 'badge-accent', FILLED: 'badge-up', REJECTED: 'badge-down', CANCELLED: 'badge-neutral' };
const sideClass = (s) => (s === 'BUY' ? 'text-accent' : 'text-down');

function OrderTable({ status }) {
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState({ key: 'createdAt', dir: 'desc' });
  const [symbol, setSymbol] = useState('');
  const [busy, setBusy] = useState(null);
  const params = new URLSearchParams({ page, limit: 25, sort: sort.key, dir: sort.dir, ...(status !== 'ALL' && { status }), ...(symbol && { symbol }) });
  const state = useData(() => api(`/orders?${params}`), [params.toString()], { refreshMs: status === 'OPEN' ? 5000 : undefined, reloadOnTrade: true });

  async function cancel(o) {
    setBusy(o._id);
    try {
      await api(`/orders/${o._id}/cancel`, { method: 'POST', body: {} });
      toast(`Cancelled ${o.side} ${o.qty} ${o.symbol}`);
      emitTrade();
    } catch (err) {
      toast(err.message, 'down');
      state.reload(true);
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <div className="flex items-center gap-3 px-6 h-12 border-b border-line">
        <input className="input w-48" placeholder="Filter by symbol" value={symbol} onChange={(e) => { setSymbol(e.target.value.trim().toUpperCase()); setPage(1); }} aria-label="Filter by symbol" />
        {status === 'OPEN' && <span className="caption">Open limit orders are checked against the simulated price every 5 seconds.</span>}
      </div>
      <Async state={state} empty={(d) => d.orders.length === 0} emptyTitle={status === 'OPEN' ? 'No open orders' : 'No orders found'}>
        {(d) => (
          <>
            <div className="overflow-x-auto">
              <table className="tbl">
                <thead>
                  <tr>
                    <SortTh label="Time" k="createdAt" sort={sort} setSort={setSort} />
                    <th>Type</th>
                    <SortTh label="Instrument" k="symbol" sort={sort} setSort={setSort} />
                    <th>Side</th>
                    <SortTh label="Qty" k="qty" sort={sort} setSort={setSort} num />
                    <th className="num">Limit price</th>
                    <th className="num">Avg. fill</th>
                    <th>Status</th>
                    <th>Details</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {d.orders.map((o) => (
                    <tr key={o._id}>
                      <td className="tabular text-muted">{dateTime(o.createdAt)}</td>
                      <td>{o.type}</td>
                      <td>
                        <a className="font-medium hover:text-accent" href={`#/stock/${o.symbol}`}>{o.symbol}</a>
                      </td>
                      <td className={`font-medium ${sideClass(o.side)}`}>{o.side}</td>
                      <td className="num">{qty(o.qty)}</td>
                      <td className="num">{o.limitPaise ? money(o.limitPaise) : '—'}</td>
                      <td className="num">{o.fillPaise ? money(o.fillPaise) : '—'}</td>
                      <td><span className={`badge ${statusBadge[o.status]}`}>{o.status === 'FILLED' ? 'Executed' : o.status.toLowerCase()}</span></td>
                      <td className="text-muted">{o.rejectReason ?? (o.blockedPaise && o.status === 'OPEN' ? `₹${money(o.blockedPaise)} blocked` : '')}</td>
                      <td className="text-right">
                        {o.status === 'OPEN' && (
                          <button className="btn btn-danger-text btn-sm" disabled={busy === o._id} onClick={() => cancel(o)}>
                            {busy === o._id ? 'Cancelling…' : 'Cancel'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={d.page} limit={d.limit} total={d.total} onPage={setPage} />
          </>
        )}
      </Async>
    </>
  );
}

function Tradebook() {
  const [page, setPage] = useState(1);
  const [side, setSide] = useState('');
  const params = new URLSearchParams({ page, limit: 25, ...(side && { side }) });
  const state = useData(() => api(`/trades?${params}`), [params.toString()], { reloadOnTrade: true });
  return (
    <>
      <div className="flex items-center gap-3 px-6 h-12 border-b border-line">
        <select className="input w-36" value={side} onChange={(e) => { setSide(e.target.value); setPage(1); }} aria-label="Filter by side">
          <option value="">Buys and sells</option>
          <option value="BUY">Buys</option>
          <option value="SELL">Sells</option>
        </select>
        <span className="caption">Every execution creates one immutable trade record.</span>
      </div>
      <Async state={state} empty={(d) => d.trades.length === 0} emptyTitle="No trades yet">
        {(d) => (
          <>
            <div className="overflow-x-auto">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Instrument</th>
                    <th>Side</th>
                    <th className="num">Qty</th>
                    <th className="num">Price</th>
                    <th className="num">Value</th>
                    <th className="num">Realised P&amp;L</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {d.trades.map((t) => (
                    <tr key={t._id}>
                      <td className="tabular text-muted">{dateTime(t.executedAt)}</td>
                      <td><a className="font-medium hover:text-accent" href={`#/stock/${t.symbol}`}>{t.symbol}</a></td>
                      <td className={`font-medium ${sideClass(t.side)}`}>{t.side}</td>
                      <td className="num">{qty(t.qty)}</td>
                      <td className="num">{money(t.pricePaise)}</td>
                      <td className="num">{money(t.valuePaise)}</td>
                      <td className={`num ${toneOf(t.realizedPaise)}`}>{t.side === 'SELL' ? signedMoney(t.realizedPaise) : '—'}</td>
                      <td className="text-right whitespace-nowrap">
                        <button className="btn btn-ghost btn-sm" onClick={() => navigate(`/journal?trade=${t._id}`)}>Journal</button>
                        {t.side === 'SELL' && <button className="btn btn-ghost btn-sm" onClick={() => navigate(`/ai?review=${t._id}`)}>AI review</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={d.page} limit={d.limit} total={d.total} onPage={setPage} />
          </>
        )}
      </Async>
    </>
  );
}

export default function Orders() {
  const [tab, setTab] = useState('OPEN');
  return (
    <div>
      <div className="px-6 pt-3">
        <Tabs tabs={TABS} value={tab} onChange={setTab} className="border-b-0" />
      </div>
      <div className="border-t border-line">{tab === 'TRADES' ? <Tradebook /> : <OrderTable key={tab} status={tab} />}</div>
    </div>
  );
}
