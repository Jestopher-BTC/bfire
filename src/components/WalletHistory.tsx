import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { useActionFeedback } from '../state/ActionFeedback'
import { Disclosure, EmptyNote, SectionHeading } from './Section'
import { PriceAmount } from './PriceAmount'
import { formatSats } from '../lib/format'
import { parseArkadeNetwork, ARKADE_NETWORK } from '../protocol/constants'
import { v03OpenTradesMarked } from '../lib/v03OpenTrades'
import { useV03Trades } from '../lib/v03Trades'
import { getV03TradeSnapshot, subscribeV03TradeSnapshot } from '../lib/v03TradeSnapshot'
import { BrowserStore } from '../state/v03/store'
import type { TradeRecord } from '../state/v03/record'
import {
  escrowFromRecords,
  groupHistoryByDay,
  groupHistoryByTrade,
  historyFromCacheOrLive,
  loadCachedWalletHistory,
  loadHistoryView,
  mergeWalletHistory,
  saveHistoryView,
  type HistoryView,
  type HistoryRow,
  type TradeHistoryCard,
  type WalletHistoryTx,
} from '../lib/walletHistory'
import { loadPendingSwaps } from '../ark/recoveryStore'

function SignedAmount({ sats }: { sats: number }) {
  const sign = sats > 0 ? '+' : sats < 0 ? '−' : ''
  return (
    <span className={sats > 0 ? 'history-in' : sats < 0 ? 'history-out' : 'history-flat'} data-history-amount={sats}>
      {sign}
      <PriceAmount sats={Math.abs(sats)} both />
    </span>
  )
}

function StatusPill({ status }: { status: HistoryRow['status'] }) {
  return <span className={`history-pill history-pill-${status === 'In escrow' ? 'escrow' : status.toLowerCase()}`}>{status}</span>
}

function HistoryDetail({ row, onCopy }: { row: HistoryRow; onCopy: (value: string) => void }) {
  return (
    <div className="stack history-detail">
      {row.split ? (
        <p className="muted">
          {row.split.price > 0 ? <>Price <PriceAmount sats={row.split.price} both /> · </> : null}
          Deposit <PriceAmount sats={row.split.deposit} both />
        </p>
      ) : null}
      {row.feeSats ? <p className="muted">Fee {formatSats(row.feeSats)}</p> : null}
      {row.txid ? (
        <p className="mono break">
          Transaction {row.txid}
          <button type="button" className="ghost tap" onClick={() => onCopy(row.txid!)}>Copy txid</button>
        </p>
      ) : null}
      {row.outpoint ? (
        <p className="mono break">
          Output {row.outpoint}
          <button type="button" className="ghost tap" onClick={() => onCopy(row.outpoint!)}>Copy outpoint</button>
        </p>
      ) : null}
      {row.explorerUrl ? (
        <p>
          <a href={row.explorerUrl} target="_blank" rel="noreferrer">Open in explorer</a>
        </p>
      ) : null}
    </div>
  )
}

function tradeDate(at: number): string {
  if (!at) return ''
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function TradeCard({
  card,
  expanded,
  onToggle,
  onCopy,
}: {
  card: TradeHistoryCard
  expanded: boolean
  onToggle: () => void
  onCopy: (value: string) => void
}) {
  const when = tradeDate(card.at)
  return (
    <article className="history-trade" data-history-trade={card.tradeId} data-history-trade-status={card.status}>
      <div className="history-trade-head">
        <Link className="history-trade-link" to={card.path}>
          <span className="history-trade-title">{card.title}</span>
          <span className="history-meta">
            {card.roleLabel ? <span>{card.roleLabel}</span> : null}
            <span className={`history-pill history-pill-${card.status === 'Open' ? 'escrow' : 'confirmed'}`}>{card.status}</span>
            {when ? <time dateTime={new Date(card.at).toISOString()}>{when}</time> : null}
          </span>
        </Link>
        <span className="history-trade-net">
          <SignedAmount sats={card.netSats} />
          <span className="muted">net</span>
        </span>
        <button
          type="button"
          className="ghost tap history-trade-toggle"
          aria-expanded={expanded}
          aria-label={expanded ? `Hide ${card.title} transactions` : `Show ${card.title} transactions`}
          onClick={onToggle}
        >
          {expanded ? 'Hide' : 'Show'}
        </button>
      </div>
      {expanded ? (
        <div className="history-trade-rows">
          {card.rows.map((row) => (
            <HistoryItem key={row.id} row={row} onCopy={onCopy} />
          ))}
        </div>
      ) : null}
    </article>
  )
}

function HistoryItem({ row, onCopy }: { row: HistoryRow; onCopy: (value: string) => void }) {
  const when = row.at ? new Date(row.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : ''
  const body = (
    <>
      <span className="history-icon" aria-hidden="true">{row.icon}</span>
      <span className="history-main">
        <span className="history-label">{row.label}</span>
        <span className="history-meta">
          <StatusPill status={row.status} />
          {when ? <time dateTime={new Date(row.at).toISOString()}>{when}</time> : null}
        </span>
      </span>
      <SignedAmount sats={row.signedSats} />
    </>
  )
  if (row.tradePath) {
    return (
      <Link className="history-row" to={row.tradePath} data-history-row={row.kind}>
        {body}
      </Link>
    )
  }
  return (
    <details className="history-row" data-history-row={row.kind}>
      <summary>{body}</summary>
      <HistoryDetail row={row} onCopy={onCopy} />
    </details>
  )
}

function mergeRecords(stored: TradeRecord[], live: TradeRecord[]): TradeRecord[] {
  const byId = new Map(stored.map((record) => [record.id, record]))
  for (const record of live) byId.set(record.id, record)
  return [...byId.values()]
}

async function readV03Records(user: string): Promise<TradeRecord[]> {
  const live = getV03TradeSnapshot().map((item) => item.record)
  if (!user) return live
  try {
    // The desk list skips a record it cannot read yet. History still uses the stored copy.
    return mergeRecords(await new BrowserStore(user).trades(), live)
  } catch {
    return live
  }
}

export function WalletHistory() {
  const { sandbox, session, arkWallet, arkStatus, trades, refreshArkWallet } = useAppState()
  const v03On = useV03Trades()
  const { notify } = useActionFeedback()
  const user = session?.pubkey ?? ''
  const tradeLabels = v03On || v03OpenTradesMarked(user)
  const network = parseArkadeNetwork(arkStatus?.network ?? arkWallet?.network ?? ARKADE_NETWORK)
  const [walletTxs, setWalletTxs] = useState<WalletHistoryTx[]>(() => loadCachedWalletHistory(user))
  const [records, setRecords] = useState<TradeRecord[]>(() => getV03TradeSnapshot().map((item) => item.record))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [view, setView] = useState<HistoryView>(() => loadHistoryView())

  async function load(fromRefresh: boolean) {
    if (sandbox) return
    setLoading(true)
    setError('')
    try {
      const nextRecords = await readV03Records(user)
      setRecords(nextRecords)
      let live: WalletHistoryTx[] | null = null
      if (arkWallet?.getTransactionHistory) {
        try {
          live = await arkWallet.getTransactionHistory()
        } catch (cause) {
          live = null
          const cached = loadCachedWalletHistory(user)
          if (!cached.length) setError(cause instanceof Error ? cause.message : 'Could not read wallet history.')
        }
      } else if (!arkWallet) {
        live = null
      }
      setWalletTxs(historyFromCacheOrLive(user, live))
      if (fromRefresh) await refreshArkWallet()
    } catch (cause) {
      setWalletTxs(loadCachedWalletHistory(user))
      setError(cause instanceof Error ? cause.message : 'Could not read wallet history.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load(false)
    return subscribeV03TradeSnapshot(() => {
      void readV03Records(user).then(setRecords)
    })
    // Reload when the wallet instance or user changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sandbox, user, arkWallet])

  const rows = useMemo(
    () => mergeWalletHistory({
      walletTxs,
      records,
      v02Trades: trades ?? [],
      session,
      tradeLabels,
      network,
      swaps: loadPendingSwaps(),
    }),
    [walletTxs, records, trades, session, tradeLabels, network],
  )
  const grouped = useMemo(
    () => groupHistoryByTrade({ rows, records, v02Trades: trades ?? [], session }),
    [rows, records, trades, session],
  )
  const days = useMemo(
    () => groupHistoryByDay(view === 'chrono' ? rows.filter((row) => !row.refresh) : grouped.other.filter((row) => !row.refresh)),
    [grouped, rows, view],
  )
  const escrow = useMemo(
    () => escrowFromRecords({ records, v02Trades: trades ?? [], session }),
    [records, trades, session],
  )
  const available = arkStatus?.balanceSats
  const total = typeof available === 'number' ? available + escrow.sats : undefined

  async function copy(value: string) {
    await navigator.clipboard.writeText(value)
    notify('Copied ✓')
  }

  if (sandbox) return null

  const refreshes = (view === 'chrono' ? rows : grouped.other).filter((row) => row.refresh)
  const visibleDays = days

  function chooseView(next: HistoryView) {
    setView(next)
    saveHistoryView(next)
  }

  return (
    <section className="stack wallet-history" data-wallet-history="true">
      <div className="history-head">
        <SectionHeading>Transaction history</SectionHeading>
        <button type="button" className="ghost tap" onClick={() => void load(true)} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      <div className="history-balances" data-wallet-history-header="true">
        <div>
          <p className="muted">Available</p>
          <strong>{typeof available === 'number' ? <PriceAmount sats={available} both /> : '—'}</strong>
        </div>
        <div>
          <p className="muted">In escrow</p>
          <strong data-wallet-escrow={escrow.sats}><PriceAmount sats={escrow.sats} both /></strong>
        </div>
        <div>
          <p className="muted">Total</p>
          <strong>{typeof total === 'number' ? <PriceAmount sats={total} both /> : '—'}</strong>
        </div>
      </div>
      {error ? <p className="error" role="alert">{error}</p> : null}
      {loading && rows.length === 0 ? <EmptyNote>Loading transaction history…</EmptyNote> : null}
      {!loading && !error && rows.length === 0 ? <EmptyNote>No transactions yet. Funding, trades, and withdrawals will show here.</EmptyNote> : null}
      {rows.length ? (
        <div className="history-view" role="group" aria-label="History layout">
          <button type="button" className={view === 'trade' ? 'on' : ''} aria-pressed={view === 'trade'} onClick={() => chooseView('trade')}>By trade</button>
          <button type="button" className={view === 'chrono' ? 'on' : ''} aria-pressed={view === 'chrono'} onClick={() => chooseView('chrono')}>Chronological</button>
        </div>
      ) : null}
      {view === 'trade' ? grouped.trades.map((card) => {
        const open = expanded[card.tradeId] ?? card.open
        return (
          <TradeCard
            key={card.tradeId}
            card={card}
            expanded={open}
            onToggle={() => setExpanded((current) => ({ ...current, [card.tradeId]: !open }))}
            onCopy={(value) => void copy(value)}
          />
        )
      }) : null}
      {view === 'trade' && (visibleDays.some((day) => day.rows.length) || refreshes.length) ? (
        <div className="history-other" data-history-other="true">
          <SectionHeading as="h3">Other wallet activity</SectionHeading>
          {visibleDays.map((day) => (
            day.rows.length ? (
              <div key={day.day} className="history-day">
                <SectionHeading as="h3">{day.label}</SectionHeading>
                {day.rows.map((row) => (
                  <HistoryItem key={row.id} row={row} onCopy={(value) => void copy(value)} />
                ))}
              </div>
            ) : null
          ))}
          {refreshes.length ? (
            <Disclosure title="Arkade refreshes" count={refreshes.length} startOpen={false}>
              {refreshes.map((row) => (
                <HistoryItem key={row.id} row={{ ...row, signedSats: 0 }} onCopy={(value) => void copy(value)} />
              ))}
            </Disclosure>
          ) : null}
        </div>
      ) : null}
      {view === 'chrono' ? visibleDays.map((day) => (
        day.rows.length ? (
          <div key={day.day} className="history-day" data-history-chrono="true">
            <SectionHeading as="h3">{day.label}</SectionHeading>
            {day.rows.map((row) => (
              <HistoryItem key={row.id} row={row} onCopy={(value) => void copy(value)} />
            ))}
          </div>
        ) : null
      )) : null}
      {view === 'chrono' && refreshes.length ? (
        <Disclosure title="Arkade refreshes" count={refreshes.length} startOpen={false}>
          {refreshes.map((row) => (
            <HistoryItem key={row.id} row={{ ...row, signedSats: 0 }} onCopy={(value) => void copy(value)} />
          ))}
        </Disclosure>
      ) : null}
    </section>
  )
}
