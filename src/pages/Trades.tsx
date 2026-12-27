import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { roleForStoredTrade } from '../protocol/tradeSync'
import { PriceAmount } from '../components/PriceAmount'
import { isTradeFinished, tradeStatusLabel, waitingOnRole, whoseTurnLabel } from '../lib/tradeGuide'
import { readTradeTimer } from '../lib/timers'
import { readTradeSchedule, scheduleLabel } from '../lib/tradeSchedule'
import { useNow } from '../hooks/useNow'
import { sampleListings } from '../sandbox/samples'
import type { StoredTrade } from '../types'

export function TradesPage() {
  const { trades, startTrade, sandbox, session, markTradesRead, refreshTradeSync, tradeSyncStatus } = useAppState()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const now = useNow()

  useEffect(() => {
    markTradesRead()
  }, [markTradesRead])

  useEffect(() => {
    if (params.get('demo') !== '1' || busy) return
    const listing = sampleListings()[0]
    if (!listing) return
    setBusy(true)
    void startTrade(listing, { demo: true, userRole: 'buyer' })
      .then((stored) => navigate(`/trades/${stored.id}`, { replace: true }))
      .finally(() => setBusy(false))
  }, [params, startTrade, navigate, busy])

  async function startDemo() {
    const listing = sampleListings()[0]
    if (!listing) return
    setBusy(true)
    try {
      const stored = await startTrade(listing, { demo: true, userRole: 'buyer' })
      navigate(`/trades/${stored.id}`)
    } finally {
      setBusy(false)
    }
  }

  const rows = trades.map((item) => {
    const role = roleForStoredTrade(item, session)
    return { item, role, waiting: waitingOnRole(item.trade, role), done: isTradeFinished(item.trade) }
  })
  const mine = rows.filter((row) => !row.done && row.waiting === null)
  const theirs = rows.filter((row) => !row.done && row.waiting !== null)
  const past = rows.filter((row) => row.done)

  function dueLabel(item: StoredTrade): { text: string; tone: string } | null {
    const timer = readTradeTimer(item.trade, now)
    const schedule = readTradeSchedule(item.trade, now)
    if (schedule && !timer?.runningLow) {
      return { text: scheduleLabel(schedule), tone: schedule.status === 'late' ? 'urgent' : schedule.status === 'soon' ? 'warn' : 'ok' }
    }
    return timer ? { text: timer.label, tone: timer.urgency } : null
  }

  return (
    <section className="stack trades-page">
      <div className="title-row">
        <h1>Trades</h1>
        {!sandbox ? (
          <button
            type="button"
            className="quiet-link tap"
            disabled={refreshing}
            onClick={() => {
              setRefreshing(true)
              void refreshTradeSync().finally(() => setRefreshing(false))
            }}
          >
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        ) : null}
      </div>
      {tradeSyncStatus && !sandbox ? <p className="muted">{tradeSyncStatus}</p> : null}

      {mine.length ? (
        <section className="trade-group">
          <h2>Your turn</h2>
          {mine.map(({ item, role }) => {
            const due = dueLabel(item)
            return (
              <Link key={item.id} to={`/trades/${item.id}`} className="turn-card">
                {item.trade.listing.image ? <img src={item.trade.listing.image} alt="" /> : null}
                <div>
                  <h3>{whoseTurnLabel(item.trade, role)}</h3>
                  <p className="muted">
                    {item.trade.listing.title} · <PriceAmount sats={item.trade.listing.priceSats} />
                  </p>
                  {due ? <p className={`due ${due.tone}`}>{due.text}</p> : null}
                </div>
                <span className="primary tap">Open trade</span>
              </Link>
            )
          })}
        </section>
      ) : null}

      {theirs.length ? (
        <section className="trade-group">
          <h2>Waiting on them</h2>
          {theirs.map(({ item, role }) => {
            const due = dueLabel(item)
            return (
              <Link key={item.id} to={`/trades/${item.id}`} className="trade-row">
                {item.trade.listing.image ? <img src={item.trade.listing.image} alt="" /> : null}
                <div className="trade-row-main">
                  <h3>{item.trade.listing.title}</h3>
                  <p className="muted">{whoseTurnLabel(item.trade, role)}</p>
                </div>
                {due ? <span className={`due ${due.tone}`}>{due.text}</span> : null}
              </Link>
            )
          })}
        </section>
      ) : null}

      {mine.length + theirs.length === 0 ? (
        <article className="empty-state">
          <h2>No open trades</h2>
          <p>Try a pretend trade first. You play both sides, and no real sats move.</p>
          <button type="button" className="primary tap" onClick={() => void startDemo()} disabled={busy}>
            {busy ? 'Starting…' : 'Start a practice trade'}
          </button>
          <Link className="ghost tap" to="/listings">
            Browse the market
          </Link>
        </article>
      ) : null}

      {past.length ? (
        <section className="trade-group">
          <h2>Finished</h2>
          {past.map(({ item }) => (
            <Link key={item.id} to={`/trades/${item.id}`} className="trade-row">
              {item.trade.listing.image ? <img src={item.trade.listing.image} alt="" /> : null}
              <div className="trade-row-main">
                <h3>{item.trade.listing.title}</h3>
                <p className="muted">{tradeStatusLabel(item.trade)}</p>
              </div>
              <span className="muted">
                <PriceAmount sats={item.trade.listing.priceSats} />
              </span>
            </Link>
          ))}
        </section>
      ) : null}

      {mine.length + theirs.length > 0 ? (
        <button type="button" className="quiet-link tap" onClick={() => void startDemo()} disabled={busy}>
          {busy ? 'Starting…' : 'Start a practice trade'}
        </button>
      ) : null}
    </section>
  )
}
