import { depositBackCopy, ledgerCostCopy, myBondAmount } from '../lib/tradeLedger'
import type { Role, TradeState } from '../types'
import { DepositLedger } from './DepositLedger'
import { EscrowSeals } from './EscrowSeals'

/** Every amount in this trade, for the person who wants to check it. */
export function TradeLedgerStrip({ trade, role, withdrawSettled }: { trade: TradeState; role: Role; withdrawSettled?: boolean }) {
  const cost = ledgerCostCopy(trade, role)
  return (
    <section className="trade-ledger" data-trade-ledger="true" aria-label="Trade ledger">
      <p>
        <strong>{cost.primary}</strong>
      </p>
      <DepositLedger
        role={role}
        itemSats={trade.listing.priceSats}
        bondSats={myBondAmount(trade, role)}
        locked={role === 'buyer' ? trade.buyerBoarded : trade.sellerBoarded}
        compact
        note={role === 'buyer' ? 'Your bond comes back on mutual sign-off' : 'Your matched bond comes back on mutual sign-off'}
      />
      <p className="muted">{cost.secondary}</p>
      <h3>To get your deposit back</h3>
      <p>{depositBackCopy(trade, role, withdrawSettled === undefined ? undefined : { withdrawSettled })}</p>
      <EscrowSeals kinds={['escrow']} />
    </section>
  )
}
