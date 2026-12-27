import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { roleForStoredTrade } from '../protocol/tradeSync'
import { PriceAmount } from '../components/PriceAmount'
import { tradeStatusLabel } from '../lib/tradeGuide'
import { readTradeTimer } from '../lib/timers'
import { readTradeSchedule, scheduleLabel } from '../lib/tradeSchedule'
import { useNow } from '../hooks/useNow'
import { sampleListings } from '../sandbox/samples'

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

  const finished = ['closed', 'partial', 'forfeit', 'flake_swept', 'canceled', 'declined', 'withdrawn']
  const active = trades.filter((item) => !finished.includes(item.trade.stage))
  const past = trades.filter((item) => finished.includes(item.trade.stage))

  return (
    <section className="stack">
      <header className="page-head">
        <div>
          <p className="kicker">Trading post · Open trades</p>
          <h1>Your Trades</h1>
          <p>See what to do next on every buy or sale. New here? Run the demo first.</p>
          {tradeSyncStatus && !sandbox ? <p className="muted">{tradeSyncStatus}</p> : null}
        </div>
        {!sandbox ? (
          <div className="hero-actions">
            <button
              type="button"
              className="ghost tap"
              disabled={refreshing}
              onClick={() => {
                setRefreshing(true)
                void refreshTradeSync().finally(() => setRefreshing(false))
              }}
            >
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        ) : null}
      </header>

      <article className="panel demo-card">
        <p className="kicker">Practice</p>
        <h2>Step-by-Step Demo</h2>
        <p>
          Play both buyer and seller in one pretend trade. No real sats needed. After both deposits lock, open Something
          wrong? to propose a split or ask for a full refund.
        </p>
        <button type="button" className="primary tap" onClick={() => void startDemo()} disabled={busy}>
          {busy ? 'Starting demo…' : 'Start the demo'}
        </button>
      </article>

      <section className="stack">
        <h2>Active trades</h2>
        {active.length === 0 ? (
          <p className="muted">No active trades yet. Browse listings or start the demo.</p>
        ) : (
          active.map((item) => {
            const timer = readTradeTimer(item.trade, now)
            const schedule = readTradeSchedule(item.trade, now)
            const role = roleForStoredTrade(item, session)
            return (
              <Link key={item.id} to={`/trades/${item.id}`} className="panel trade-row">
                <div className="trade-row-main">
                  <p className="kicker">{item.demo ? 'Demo' : role === 'buyer' ? 'Buying' : 'Selling'}</p>
                  <h3>{item.trade.listing.title}</h3>
                  <p>{schedule ? schedule.title : tradeStatusLabel(item.trade)}</p>
                  {schedule && !timer?.runningLow ? (
                    <p className="trade-timer-row">
                      <span className={`timer-pill ${schedule.status === 'late' ? 'urgent' : schedule.status === 'soon' ? 'warn' : 'ok'}`}>
                        {scheduleLabel(schedule)}
                      </span>
                    </p>
                  ) : timer ? (
                    <p className="trade-timer-row">
                      <span className={`timer-pill ${timer.urgency}`}>{timer.label}</span>
                      {timer.runningLow ? <span className="running-low">Running low</span> : null}
                    </p>
                  ) : null}
                </div>
                <strong><PriceAmount sats={item.trade.listing.priceSats} compact /></strong>
              </Link>
            )
          })
        )}
      </section>

      <section className="stack">
        <h2>Past trades</h2>
        {past.length === 0 ? (
          <p className="muted">Finished trades will show up here.</p>
        ) : (
          past.map((item) => (
            <Link key={item.id} to={`/trades/${item.id}`} className="panel trade-row">
              <div>
                <p className="kicker">{item.demo ? 'Demo' : 'Trade'}</p>
                <h3>{item.trade.listing.title}</h3>
                <p>{tradeStatusLabel(item.trade)}</p>
              </div>
              <strong><PriceAmount sats={item.trade.listing.priceSats} compact /></strong>
            </Link>
          ))
        )}
      </section>
    </section>
  )
}
