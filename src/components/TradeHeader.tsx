import type { ReactNode } from 'react'
import { TRADE_STEPS, currentUserStep, isTradeFinished, tradeStatusLabel } from '../lib/tradeGuide'
import { ledgerWhatLine } from '../lib/tradeLedger'
import type { OfferMethod, TradeState } from '../types'
import { PriceAmount } from './PriceAmount'

export function TradeHeader({
  trade,
  previewOfferMethod = null,
  status = null,
}: {
  trade: TradeState
  previewOfferMethod?: OfferMethod | null
  status?: ReactNode
}) {
  const step = currentUserStep(trade)
  const finished = isTradeFinished(trade)
  return (
    <header className="trade-head">
      <div className="trade-head-row">
        <div className="trade-head-item">
          {trade.listing.image ? <img src={trade.listing.image} alt="" /> : null}
          <div>
            <h1>{trade.listing.title}</h1>
            <p className="muted">
              <PriceAmount sats={trade.listing.priceSats} /> · {ledgerWhatLine(trade, previewOfferMethod)}
            </p>
          </div>
        </div>
        {status}
      </div>
      {finished || trade.stage === 'idle' ? null : (
        <div className="trade-progress">
          <ol aria-hidden="true">
            {TRADE_STEPS.map((item) => (
              <li key={item.n} className={item.n <= step ? 'on' : undefined} />
            ))}
          </ol>
          <p className="muted">{tradeStatusLabel(trade)}</p>
        </div>
      )}
    </header>
  )
}
