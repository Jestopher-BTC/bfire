import { formatSats } from '../lib/format'
import { formatUsdFromSats } from '../lib/btcPrice'
import { depositLedgerAmounts, depositLedgerTotalLabel } from '../lib/depositLedger'
import { useBtcPrice } from '../state/BtcPrice'
import type { Role } from '../types'

const DEFAULT_NOTE = 'Your bond comes back on mutual sign-off'

function LedgerAmount({ sats, usd }: { sats: number; usd: string | null }) {
  return (
    <span className="deposit-ledger-amounts" role="cell">
      {usd ? <span className="deposit-ledger-usd">{usd}</span> : null}
      <span className="deposit-ledger-sats">{formatSats(sats)}</span>
    </span>
  )
}

export function DepositLedger({
  role,
  itemSats,
  bondSats,
  itemLabel = 'Item price',
  bondLabel = 'Refundable bond',
  totalLabel,
  locked = false,
  note = DEFAULT_NOTE,
  compact = false,
  className,
}: {
  role: Role
  itemSats: number
  bondSats: number
  itemLabel?: string
  bondLabel?: string
  totalLabel?: string
  locked?: boolean
  note?: string | null
  compact?: boolean
  className?: string
}) {
  const { usdPerBtc } = useBtcPrice()
  const amounts = depositLedgerAmounts(itemSats, bondSats, role)
  const usdFor = (sats: number) => formatUsdFromSats(sats, usdPerBtc, false)
  const sumLabel = totalLabel ?? depositLedgerTotalLabel(locked)
  const buyer = role === 'buyer'
  const hasUsd = Boolean(usdFor(amounts.totalSats) || usdFor(amounts.bondSats) || (buyer && usdFor(amounts.itemSats)))
  const classes = ['deposit-ledger', compact ? 'compact' : '', hasUsd ? '' : 'sats-only', className]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      className={classes}
      role="table"
      aria-label={
        buyer
          ? `${itemLabel} plus ${bondLabel} equals ${sumLabel}`
          : `${bondLabel} is the ${sumLabel.toLowerCase()}`
      }
      data-deposit-ledger={role}
    >
      {buyer ? (
        <div className="deposit-ledger-row" role="row">
          <span className="deposit-ledger-label" role="rowheader">
            {itemLabel}
          </span>
          <span className="deposit-ledger-op" role="cell" aria-hidden="true" />
          <LedgerAmount sats={amounts.itemSats} usd={usdFor(amounts.itemSats)} />
        </div>
      ) : null}
      <div className="deposit-ledger-row" role="row">
        <span className="deposit-ledger-label" role="rowheader">
          {bondLabel}
        </span>
        <span className="deposit-ledger-op" role="cell">
          {buyer ? '+' : ''}
        </span>
        <LedgerAmount sats={amounts.bondSats} usd={usdFor(amounts.bondSats)} />
      </div>
      <div className="deposit-ledger-rule" role="presentation" />
      <div className="deposit-ledger-row deposit-ledger-total" role="row">
        <span className="deposit-ledger-label" role="rowheader">
          {sumLabel}
        </span>
        <span className="deposit-ledger-op" role="cell" aria-hidden="true" />
        <LedgerAmount sats={amounts.totalSats} usd={usdFor(amounts.totalSats)} />
      </div>
      {note ? <p className="deposit-ledger-note">{note}</p> : null}
    </div>
  )
}
