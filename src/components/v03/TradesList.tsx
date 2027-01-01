import { Link } from 'react-router-dom'
import type { TradeSummary } from '../../state/v03/desk'
import { Amount } from './Amount'
import { NotifySwitch } from '../NotifySwitch'
import { CompletedTrades } from '../CompletedTrades'
import { Disclosure, EmptyNote } from '../Section'
import { BackupPanel } from './BackupPanel'
import { listingImage, listingTitle } from './offerTerms'
import { useV03 } from './runtime'
import { leftWords, viewerCopy, viewerStateOf } from './words'
import {
  V03_COMPLETED_OPEN_KEY,
  isV03TradeCompleted,
  newestFirst,
  v03TradeActivityAt,
} from '../../lib/tradesList'

const DAY = 86_400

/** The time that matters now: the answer to an offer, or the last day of a locked trade. */
function dueOf({ trade }: TradeSummary, now: number): { text: string; tone: string } | null {
  const until = trade.state === 'offered' ? trade.offer.expires : trade.state === 'locked' && trade.agreement ? trade.profile.deadline(trade.agreement) : null
  if (until === null) return null
  return { text: leftWords(until, now).replace(/\.$/, ''), tone: until - now <= DAY ? 'urgent' : until - now <= 2 * DAY ? 'warn' : 'ok' }
}

export function V03TradeRow({ summary, big = false }: { summary: TradeSummary; big?: boolean }) {
  const { record, trade } = summary
  const runtime = useV03()
  const { status } = viewerCopy(record.role, viewerStateOf({ ...summary, restoring: runtime.restoring }))
  const due = dueOf(summary, Math.floor(Date.now() / 1000))
  const image = listingImage(record.listing)
  const price = <Amount sats={trade.agreement?.price ?? trade.offer.price} />
  const side = record.role === 'buyer' ? 'Buying' : 'Selling'
  if (big) {
    return (
      <Link to={`/v03/${record.id}`} className="turn-card" data-v03-trade-row={record.id}>
        {image ? <img src={image} alt="" /> : null}
        <div>
          <h3>{status}</h3>
          <p className="muted">{side}: {listingTitle(record.listing)}, {price}</p>
          {due ? <p className={`due ${due.tone}`}>{due.text}</p> : null}
        </div>
        <span className="primary tap">Open trade</span>
      </Link>
    )
  }
  return (
    <Link to={`/v03/${record.id}`} className="trade-row" data-v03-trade-row={record.id}>
      {image ? <img src={image} alt="" /> : null}
      <div className="trade-row-main">
        <h3>{listingTitle(record.listing)}</h3>
        <p className="muted">{side}. {status}</p>
      </div>
      {due ? <span className={`due ${due.tone}`}>{due.text}</span> : <span className="muted">{price}</span>}
    </Link>
  )
}

function needsAction(summary: TradeSummary, restoring: boolean): boolean {
  return viewerCopy(summary.record.role, viewerStateOf({ ...summary, restoring })).stage.turn === 'you'
}

export function V03TradesList() {
  const runtime = useV03()
  if (!runtime.desk && runtime.trades.length === 0) return null
  const active = newestFirst(runtime.trades.filter((item) => !isV03TradeCompleted(item)), v03TradeActivityAt)
  const completed = newestFirst(runtime.trades.filter((item) => isV03TradeCompleted(item)), v03TradeActivityAt)
  return (
    <div className="stack" data-v03-trades="true">
      {active.length === 0 && completed.length > 0 ? <EmptyNote data-no-active-trades="true">No active trades</EmptyNote> : null}
      {active.length ? (
        <section className="trade-group" data-active-trades="true">
          {active.map((summary) => (
            <V03TradeRow key={summary.record.id} summary={summary} big={needsAction(summary, runtime.restoring)} />
          ))}
        </section>
      ) : null}
      <CompletedTrades count={completed.length} storageKey={V03_COMPLETED_OPEN_KEY}>
        {completed.map((summary) => <V03TradeRow key={summary.record.id} summary={summary} />)}
      </CompletedTrades>
      <Disclosure className="v03-more" title="Copies and restore" startOpen={runtime.restoring}>
        <BackupPanel hideTitle />
      </Disclosure>
      <NotifySwitch />
    </div>
  )
}
