import { useState } from 'react'
import { DepositLedger } from './DepositLedger'
import { EscrowSeals } from './EscrowSeals'
import { PriceAmount } from './PriceAmount'
import { depositBackCopy, ledgerCostCopy, ledgerWhatLine, myBondAmount } from '../lib/tradeLedger'
import { tradeStatusLabel } from '../lib/tradeGuide'
import type { TradeTimer } from '../lib/timers'
import type { Role, TradeState } from '../types'

export function TradeLedgerStrip({
  trade,
  role,
  timer,
  withdrawSettled,
}: {
  trade: TradeState
  role: Role
  timer: TradeTimer | null
  withdrawSettled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const cost = ledgerCostCopy(trade, role)
  return (
    <section className="trade-ledger" data-trade-ledger="true" aria-label="Trade ledger">
      <div className="trade-ledger-what">
        {trade.listing.image ? <img src={trade.listing.image} alt="" /> : null}
        <div>
          <p className="kicker">Trade ledger · What</p>
          <h1>{trade.listing.title}</h1>
          <p className="muted">{ledgerWhatLine(trade)}</p>
          <p className="price"><PriceAmount sats={trade.listing.priceSats} /></p>
        </div>
        <div className="trade-ledger-seals">
          <EscrowSeals kinds={['escrow']} />
          {timer ? (
            <span className={`timer-pill ${timer.urgency}`} role="timer" aria-live="polite">
              {timer.label}
            </span>
          ) : (
            <span className="listing-pill">{tradeStatusLabel(trade)}</span>
          )}
        </div>
      </div>
      <div className="trade-ledger-summary">
        <p className="trade-ledger-net">{cost.primary}</p>
        <button
          type="button"
          className="quiet-link tap"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          Breakdown {open ? '▴' : '▾'}
        </button>
      </div>
      {open ? (
        <div className="trade-ledger-grid" data-trade-breakdown="true">
          <div>
            <p className="kicker">Your cost ({role})</p>
            <DepositLedger
              role={role}
              itemSats={trade.listing.priceSats}
              bondSats={myBondAmount(trade, role)}
              locked={role === 'buyer' ? trade.buyerBoarded : trade.sellerBoarded}
              compact
              note={role === 'buyer' ? 'Your bond comes back on mutual sign-off' : 'Your matched bond comes back on mutual sign-off'}
            />
            <p className="muted">{cost.secondary}</p>
          </div>
          <div>
            <p className="kicker">To get your deposit back</p>
            <p>{depositBackCopy(trade, role, withdrawSettled === undefined ? undefined : { withdrawSettled })}</p>
          </div>
        </div>
      ) : null}
    </section>
  )
}
