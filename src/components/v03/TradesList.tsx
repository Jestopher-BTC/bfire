import { Link } from 'react-router-dom'
import { PriceAmount } from '../PriceAmount'
import { listingTitle } from './offerTerms'
import { stateWords, viewerStateOf } from './words'
import { useV03 } from './runtime'
import { BackupPanel } from './BackupPanel'
import { FeeWalletPanel } from './FeeWalletPanel'

export function V03TradesList() {
  const runtime = useV03()
  if (!runtime.desk) return null
  return (
    <section className="trade-group" data-v03-trades="true">
      <h2>v0.3 trades</h2>
      <FeeWalletPanel />
      {runtime.trades.length === 0 ? <p className="muted">No v0.3 trades on this device yet.</p> : null}
      {runtime.trades.map(({ record, trade }) => (
        <Link key={record.id} to={`/v03/${record.id}`} className="panel trade-row">
          <div className="trade-row-main">
            <p className="kicker">{record.role}</p>
            <h3>{listingTitle(record.listing)}</h3>
            <p>{stateWords(record.role, viewerStateOf({ record, trade }))}</p>
            {record.fault ? <p className="error">{record.fault}</p> : null}
          </div>
          <strong><PriceAmount sats={trade.agreement?.price ?? trade.offer.price} /></strong>
        </Link>
      ))}
      <BackupPanel />
    </section>
  )
}
