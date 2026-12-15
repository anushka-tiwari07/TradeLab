import { useState } from 'react';
import { api, compact, money, navigate, pct, signedMoney, timeOnly, toneOf, useData } from '../lib.js';
import { Async, SortTh, Stat } from '../ui.jsx';
import { useOrderWindow, useSession } from '../App.jsx';

function AccountStrip() {
  const state = useData(() => api('/portfolio'), [], { refreshMs: 10000, reloadOnTrade: true });
  const s = state.data?.summary;
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 border-b border-line">
      <section className="px-6 py-5 md:border-r border-line">
        <h2 className="caption uppercase tracking-wide mb-3">Funds</h2>
        <div className="grid grid-cols-3 gap-4">
          <Stat label="Available cash" value={s ? `${money(s.cashPaise)}` : '—'} />
          <Stat label="Blocked for open orders" value={s ? `${money(s.blockedPaise)}` : '—'} />
          <Stat label="Starting capital" value={s ? `${money(s.initialCapitalPaise)}` : '—'} />
        </div>
      </section>
      <section className="px-6 py-5">
        <h2 className="caption uppercase tracking-wide mb-3">Holdings</h2>
        <div className="grid grid-cols-3 gap-4">
          <Stat label="Current value" value={s ? `${money(s.holdingsValuePaise)}` : '—'} />
          <Stat label="Invested" value={s ? `${money(s.investedPaise)}` : '—'} />
          <Stat label="Total returns" value={s ? signedMoney(s.totalReturnPaise) : '—'} tone={s?.totalReturnPaise} sub={s ? pct(s.totalReturnPct) : ''} />
        </div>
      </section>
    </div>
  );
}

function StockDirectory() {
  const openOrder = useOrderWindow();
  const [q, setQ] = useState('');
  const [sector, setSector] = useState('');
  const [sort, setSort] = useState({ key: 'symbol', dir: 'asc' });
  const params = new URLSearchParams({ q, sort: sort.key, dir: sort.dir, ...(sector && { sector }) });
  const state = useData(() => api(`/market/stocks?${params}`), [params.toString()], { refreshMs: 5000 });
  const status = useData(() => api('/market/status'), [], { refreshMs: 5000 });

  return (
    <section>
      <div className="flex flex-wrap items-center gap-3 px-6 h-14 border-b border-line">
        <h2 className="section-title mr-2">Market overview</h2>
        <span className="badge badge-warn">Simulated session · {status.data ? `as of ${timeOnly(status.data.asOf)}` : '…'}</span>
        <div className="flex-1" />
        <input className="input w-56" placeholder="Search symbol or company" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search stocks" />
        <select className="input w-40" value={sector} onChange={(e) => setSector(e.target.value)} aria-label="Filter by sector">
          <option value="">All sectors</option>
          {(state.data?.sectors ?? []).map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </div>
      <Async state={state} empty={(d) => d.stocks.length === 0} emptyTitle="No stocks match your search">
        {(d) => (
          <div className="overflow-x-auto">
            <table className="tbl">
              <thead>
                <tr>
                  <SortTh label="Instrument" k="symbol" sort={sort} setSort={setSort} />
                  <th>Sector</th>
                  <SortTh label="LTP" k="ltp" sort={sort} setSort={setSort} num />
                  <th className="num">Chg</th>
                  <SortTh label="Chg %" k="changePct" sort={sort} setSort={setSort} num />
                  <th className="num">Open</th>
                  <th className="num">High</th>
                  <th className="num">Low</th>
                  <th className="num">Prev close</th>
                  <SortTh label="Volume" k="volume" sort={sort} setSort={setSort} num />
                  <th className="w-24" />
                </tr>
              </thead>
              <tbody>
                {d.stocks.map((s) => (
                  <tr key={s.symbol} className="group cursor-pointer" onClick={() => navigate(`/stock/${s.symbol}`)}>
                    <td>
                      <div className="font-medium">{s.symbol}</div>
                      <div className="caption">{s.name}</div>
                    </td>
                    <td className="text-muted">{s.sector}</td>
                    <td className={`num ${toneOf(s.changePct)}`}>{money(s.ltpPaise)}</td>
                    <td className={`num ${toneOf(s.changePaise)}`}>{signedMoney(s.changePaise)}</td>
                    <td className={`num ${toneOf(s.changePct)}`}>{pct(s.changePct)}</td>
                    <td className="num">{money(s.openPaise)}</td>
                    <td className="num">{money(s.highPaise)}</td>
                    <td className="num">{money(s.lowPaise)}</td>
                    <td className="num">{money(s.prevClosePaise)}</td>
                    <td className="num text-muted">{compact(s.volume)}</td>
                    <td className="text-right" onClick={(e) => e.stopPropagation()}>
                      <span className="invisible group-hover:visible inline-flex gap-1">
                        <button className="btn btn-buy btn-sm w-7 px-0" onClick={() => openOrder({ symbol: s.symbol, side: 'BUY' })}>B</button>
                        <button className="btn btn-sell btn-sm w-7 px-0" onClick={() => openOrder({ symbol: s.symbol, side: 'SELL' })}>S</button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Async>
      <p className="caption px-6 py-3">{status.data?.note}</p>
    </section>
  );
}

export default function Dashboard() {
  const { user } = useSession();
  return (
    <div>
      <div className="px-6 pt-5 pb-1">
        <h1 className="text-[18px] font-normal">Hi, {user.name.split(' ')[0]}</h1>
      </div>
      <AccountStrip />
      <StockDirectory />
    </div>
  );
}
