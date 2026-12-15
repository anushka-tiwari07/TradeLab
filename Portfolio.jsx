import { useState } from 'react';
import { api, duration, money, money0, pct, plainPct, qty, signedMoney, sortRows, toneOf, useData } from '../lib.js';
import { Async, Empty, SortTh, Stat } from '../ui.jsx';
import { LineChart, ShareBars } from '../charts.jsx';
import { useOrderWindow } from '../App.jsx';

function Holdings({ data }) {
  const openOrder = useOrderWindow();
  const [sort, setSort] = useState({ key: 'currentValuePaise', dir: 'desc' });
  const s = data.summary;
  const rows = sortRows(data.holdings, sort.key, sort.dir);
  return (
    <>
      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-5 px-6 py-5 border-b border-line">
        <Stat label="Total investment" value={money(s.investedPaise)} />
        <Stat label="Current value" value={money(s.holdingsValuePaise)} />
        <Stat label="Unrealised P&L" value={signedMoney(s.unrealizedPaise)} tone={s.unrealizedPaise} />
        <Stat label="Realised P&L" value={signedMoney(s.realizedPaise)} tone={s.realizedPaise} />
        <Stat label="Cash (incl. blocked)" value={money(s.cashPaise + s.blockedPaise)} />
        <Stat label="Account value" value={money(s.totalValuePaise)} sub={<span className={toneOf(s.totalReturnPct)}>{pct(s.totalReturnPct)} since start</span>} />
      </div>
      {rows.length === 0 ? (
        <Empty title="No holdings">Buy a stock from the watchlist or the dashboard to see it here.</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="tbl">
            <thead>
              <tr>
                <SortTh label="Instrument" k="symbol" sort={sort} setSort={setSort} />
                <SortTh label="Qty" k="qty" sort={sort} setSort={setSort} num />
                <SortTh label="Avg. cost" k="avgPricePaise" sort={sort} setSort={setSort} num />
                <SortTh label="LTP" k="ltpPaise" sort={sort} setSort={setSort} num />
                <SortTh label="Invested" k="investedPaise" sort={sort} setSort={setSort} num />
                <SortTh label="Cur. value" k="currentValuePaise" sort={sort} setSort={setSort} num />
                <SortTh label="P&L" k="unrealizedPaise" sort={sort} setSort={setSort} num />
                <SortTh label="Net chg." k="unrealizedPct" sort={sort} setSort={setSort} num />
                <SortTh label="Day chg." k="dayChangePct" sort={sort} setSort={setSort} num />
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((h) => (
                <tr key={h.symbol} className="group">
                  <td>
                    <a className="font-medium hover:text-accent" href={`#/stock/${h.symbol}`}>{h.symbol}</a>
                    {h.reservedQty > 0 && <span className="caption ml-2">{qty(h.reservedQty)} reserved</span>}
                  </td>
                  <td className="num">{qty(h.qty)}</td>
                  <td className="num">{money(h.avgPricePaise)}</td>
                  <td className="num">{money(h.ltpPaise)}</td>
                  <td className="num">{money(h.investedPaise)}</td>
                  <td className="num">{money(h.currentValuePaise)}</td>
                  <td className={`num ${toneOf(h.unrealizedPaise)}`}>{signedMoney(h.unrealizedPaise)}</td>
                  <td className={`num ${toneOf(h.unrealizedPct)}`}>{pct(h.unrealizedPct)}</td>
                  <td className={`num ${toneOf(h.dayChangePct)}`}>{pct(h.dayChangePct)}</td>
                  <td className="text-right">
                    <span className="invisible group-hover:visible inline-flex gap-1">
                      <button className="btn btn-buy btn-sm" onClick={() => openOrder({ symbol: h.symbol, side: 'BUY' })}>Add</button>
                      <button className="btn btn-sell btn-sm" onClick={() => openOrder({ symbol: h.symbol, side: 'SELL', quantity: h.qty - h.reservedQty })}>Exit</button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function ValueHistory() {
  const state = useData(() => api('/portfolio/history'), [], { reloadOnTrade: true });
  return (
    <Async state={state}>
      {(d) =>
        d.points.length < 2 ? (
          <Empty title="Not enough history yet">The account value is recorded after every trade and every 5 minutes while you hold positions.</Empty>
        ) : (
          <LineChart
            labels={d.points.map((p) => new Date(p.at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }))}
            series={[{ name: 'Account value', color: '#2c6aa8', values: d.points.map((p) => p.valuePaise / 100) }]}
            format={(v) => v.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
            height={220}
            fill
          />
        )
      }
    </Async>
  );
}

function Analytics() {
  const state = useData(() => api('/portfolio/analytics'), [], { reloadOnTrade: true });
  return (
    <Async state={state}>
      {(a) => (
        <div className="grid grid-cols-1 xl:grid-cols-[1fr_1fr] gap-0">
          <section className="px-6 py-5 xl:border-r border-line">
            <h2 className="section-title mb-4">Performance</h2>
            {a.totalTrades === 0 ? (
              <Empty title="No trades yet">Statistics are calculated from your executed trades.</Empty>
            ) : (
              <div className="grid grid-cols-2 md:grid-cols-3 gap-x-6 gap-y-5">
                <Stat label="Total trades" value={a.totalTrades} sub={`${a.buyTrades} buys · ${a.closedTrades} sells`} />
                <Stat label="Win rate" value={a.winningTrades + a.losingTrades ? plainPct(a.winRatePct) : '—'} sub={`${a.winningTrades} won · ${a.losingTrades} lost`} />
                <Stat label="Avg. winning trade" value={a.avgWinPaise === null ? '—' : signedMoney(a.avgWinPaise)} tone={a.avgWinPaise} />
                <Stat label="Avg. losing trade" value={a.avgLossPaise === null ? '—' : signedMoney(a.avgLossPaise)} tone={a.avgLossPaise} />
                <Stat label="Best stock" value={a.bestStock ? a.bestStock.symbol : '—'} sub={a.bestStock ? signedMoney(a.bestStock.pnlPaise) : ''} />
                <Stat label="Worst stock" value={a.worstStock ? a.worstStock.symbol : '—'} sub={a.worstStock ? signedMoney(a.worstStock.pnlPaise) : ''} />
                <Stat label="Avg. holding time" value={duration(a.avgHoldingMs)} sub="FIFO-matched, closed trades" />
                <Stat label="Max drawdown" value={a.maxDrawdownPct === null ? '—' : plainPct(a.maxDrawdownPct)} sub="From recorded account values" />
                <Stat label="Trading frequency" value={`${a.tradesPerActiveDay}/day`} sub={`${a.activeDays} active day(s)`} />
              </div>
            )}
          </section>
          <section className="px-6 py-5 border-t xl:border-t-0 border-line">
            <h2 className="section-title mb-4">Allocation</h2>
            <ShareBars items={a.allocation} />
            {a.pnlBySymbol.length > 0 && (
              <>
                <h3 className="caption uppercase tracking-wide mt-6 mb-1">Total P&amp;L by stock (realised + unrealised)</h3>
                <table className="tbl">
                  <tbody>
                    {a.pnlBySymbol.map((r) => (
                      <tr key={r.symbol}>
                        <td>{r.symbol}</td>
                        <td className={`num ${toneOf(r.pnlPaise)}`}>{signedMoney(r.pnlPaise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </section>
        </div>
      )}
    </Async>
  );
}

export default function Portfolio() {
  const state = useData(() => api('/portfolio'), [], { refreshMs: 5000, reloadOnTrade: true });
  return (
    <div>
      <div className="flex items-center justify-between px-6 h-12 border-b border-line">
        <h1 className="section-title">Holdings {state.data && <span className="caption tabular">({state.data.holdings.length})</span>}</h1>
        {state.data && <span className="caption tabular">Account value ₹{money0(state.data.summary.totalValuePaise)}</span>}
      </div>
      <Async state={state}>{(d) => <Holdings data={d} />}</Async>
      <section className="border-t border-line px-6 py-5">
        <h2 className="section-title mb-3">Account value over time</h2>
        <ValueHistory />
      </section>
      <div className="border-t border-line">
        <Analytics />
      </div>
    </div>
  );
}
