import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { roleForStoredTrade } from '../protocol/tradeSync'
import { PriceAmount } from '../components/PriceAmount'
import { SaveAccountCard } from '../components/SaveAccountCard'
import { isTradeFailed, isTradeFinished, tradeStatusLabel, waitingOnRole, whoseTurnLabel } from '../lib/tradeGuide'
import { readHiddenTradeIds, saveHiddenTradeIds } from '../lib/storage'
import { readTradeTimer } from '../lib/timers'
import { readTradeSchedule, scheduleLabel } from '../lib/tradeSchedule'
import { useNow } from '../hooks/useNow'
import { sampleListings } from '../sandbox/samples'
import { shouldPersistLiveTrade } from '../lib/tradeVisibility'
import type { StoredTrade } from '../types'
import { LazyV03TradesList } from '../components/v03/LazyBits'
import { TradeSkeletons } from '../components/ListingSkeletons'
import { CompletedTrades } from '../components/CompletedTrades'
import { EmptyNote } from '../components/Section'
import { checkedAgoLabel } from '../lib/listingFeed'
import { V02_COMPLETED_OPEN_KEY, newestFirst, v02TradeActivityAt } from '../lib/tradesList'

export function TradesPage() {
  const { trades, startTrade, sandbox, session, markTradesRead, refreshTradeSync, tradeSyncStatus, tradeSyncing, lastTradeSyncAt } = useAppState()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set(readHiddenTradeIds()))
  const now = useNow()

  function updateHidden(next: Set<string>) {
    setHiddenIds(new Set(saveHiddenTradeIds(next)))
  }

  function hideTrades(ids: string[]) {
    if (!ids.length) return
    const next = new Set(hiddenIds)
    for (const id of ids) next.add(id)
    updateHidden(next)
  }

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

  const rows = trades.filter((item) => shouldPersistLiveTrade(item)).map((item) => {
    const role = roleForStoredTrade(item, session)
    return { item, role, waiting: waitingOnRole(item.trade, role), done: isTradeFinished(item.trade) }
  })
  const active = newestFirst(rows.filter((row) => !row.done), (row) => v02TradeActivityAt(row.item))
  // Hiding only ever applies to finished trades, so an open trade always stays visible.
  const finishedRows = rows.filter((row) => row.done)
  const past = newestFirst(finishedRows.filter((row) => !hiddenIds.has(row.item.id)), (row) => v02TradeActivityAt(row.item))
  const hiddenCount = finishedRows.length - past.length
  const failedVisible = past.filter((row) => isTradeFailed(row.item.trade))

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
            className={refreshing || tradeSyncing ? 'quiet-link tap refresh-spinning' : 'quiet-link tap'}
            disabled={refreshing || tradeSyncing}
            onClick={() => {
              setRefreshing(true)
              void refreshTradeSync().finally(() => setRefreshing(false))
            }}
          >
            {refreshing || tradeSyncing ? (
              <>
                <span className="lightning-spinner lightning-spinner-inline" aria-hidden="true" />
                Refreshing…
              </>
            ) : (
              'Refresh'
            )}
          </button>
        ) : null}
      </div>
      <SaveAccountCard />
      {tradeSyncStatus && !sandbox ? <p className="muted">{tradeSyncStatus}</p> : null}
      {!sandbox && lastTradeSyncAt ? (
        <p className="muted trades-checked" data-trades-checked="true">
          {checkedAgoLabel(lastTradeSyncAt, now * 1000)}
        </p>
      ) : null}
      <LazyV03TradesList />

      {active.length ? (
        <section className="trade-group" data-active-trades="true">
          {active.map(({ item, role, waiting }) => {
            const due = dueLabel(item)
            if (waiting === null) {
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
            }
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

      {active.length === 0 && Boolean(tradeSyncing) ? (
        <TradeSkeletons />
      ) : active.length === 0 && past.length + hiddenCount > 0 ? (
        <EmptyNote data-no-active-trades="true">No active trades</EmptyNote>
      ) : active.length === 0 ? (
        <article className="empty-state">
          <h2>No trades yet</h2>
          <p>When someone makes an offer on your item, it shows up here.</p>
          <Link className="primary tap" to="/sell">
            Sell something
          </Link>
          <Link className="quiet-link tap" to="/tutorial">
            Practice with Gavin
          </Link>
        </article>
      ) : null}

      <CompletedTrades count={past.length} storageKey={V02_COMPLETED_OPEN_KEY}>
        {failedVisible.length ? (
          <div className="title-row trade-group-header">
            <button
              type="button"
              className="quiet-link tap"
              onClick={() => hideTrades(failedVisible.map((row) => row.item.id))}
            >
              Clear failed
            </button>
          </div>
        ) : null}
        {past.map(({ item }) => (
          <div key={item.id} className="trade-row finished-trade-row">
            <Link to={`/trades/${item.id}`} className="finished-trade-link">
              {item.trade.listing.image ? <img src={item.trade.listing.image} alt="" /> : null}
              <div className="trade-row-main">
                <h3>{item.trade.listing.title}</h3>
                <p className="muted">{tradeStatusLabel(item.trade)}</p>
              </div>
              <span className="muted">
                <PriceAmount sats={item.trade.listing.priceSats} />
              </span>
            </Link>
            <button
              type="button"
              className="quiet-link tap hide-trade"
              aria-label={`Hide ${item.trade.listing.title}`}
              onClick={() => hideTrades([item.id])}
            >
              Hide
            </button>
          </div>
        ))}
      </CompletedTrades>

      {hiddenCount > 0 ? (
        <button
          type="button"
          className="quiet-link tap show-hidden-trades"
          onClick={() => {
            const next = new Set(hiddenIds)
            for (const row of finishedRows) next.delete(row.item.id)
            updateHidden(next)
          }}
        >
          Show hidden ({hiddenCount})
        </button>
      ) : null}

      {active.length > 0 ? (
        <Link className="quiet-link tap" to="/tutorial">
            Practice with Gavin
          </Link>
      ) : null}
    </section>
  )
}
