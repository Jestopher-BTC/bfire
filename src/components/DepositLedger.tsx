import { formatSats } from '../lib/format'
import { formatSatsWithUsd, formatUsdFromSats } from '../lib/btcPrice'
import {
  depositLedgerAmounts,
  depositLedgerTotalLabel,
  partialRefundLedgerAmounts,
  partialRefundLineLabels,
  partialRefundTotalLabel,
} from '../lib/depositLedger'
import { useBtcPrice } from '../state/BtcPrice'
import type { Role } from '../types'

const DEFAULT_NOTE = 'Your bond comes back on mutual sign-off'

function LedgerAmount({
  sats,
  usd,
  operator = '',
  reserveOperator = false,
}: {
  sats: number
  usd: string | null
  operator?: string
  reserveOperator?: boolean
}) {
  const plus = reserveOperator ? (
    <span className={operator ? 'deposit-ledger-plus' : 'deposit-ledger-plus is-empty'} aria-hidden={operator ? undefined : true}>
      {operator || '\u00a0'}
    </span>
  ) : null

  return (
    <span className="deposit-ledger-amounts" role="cell">
      {usd ? (
        <span className="deposit-ledger-usd">
          {plus}
          {usd}
        </span>
      ) : null}
      <span className="deposit-ledger-sats">
        {usd ? null : plus}
        {formatSats(sats)}
      </span>
    </span>
  )
}

function AdditionLedger({
  firstLabel,
  firstSats,
  secondLabel,
  secondSats,
  totalLabel,
  totalSats,
  note,
  compact,
  className,
  ariaLabel,
  dataRole,
  dataKind,
}: {
  firstLabel: string
  firstSats: number
  secondLabel: string
  secondSats: number
  totalLabel: string
  totalSats: number
  note?: string | null
  compact: boolean
  className?: string
  ariaLabel: string
  dataRole: string
  dataKind?: string
}) {
  const { usdPerBtc } = useBtcPrice()
  const usdFor = (sats: number) => formatUsdFromSats(sats, usdPerBtc, false)
  const hasUsd = Boolean(usdFor(totalSats) || usdFor(firstSats) || usdFor(secondSats))
  const classes = ['deposit-ledger', compact ? 'compact' : '', hasUsd ? '' : 'sats-only', className]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      className={classes}
      role="table"
      aria-label={ariaLabel}
      data-deposit-ledger={dataRole}
      data-ledger-kind={dataKind}
    >
      <div className="deposit-ledger-row" role="row">
        <span className="deposit-ledger-label" role="rowheader">
          {firstLabel}
        </span>
        <LedgerAmount sats={firstSats} usd={usdFor(firstSats)} reserveOperator />
      </div>
      <div className="deposit-ledger-row" role="row">
        <span className="deposit-ledger-label" role="rowheader">
          {secondLabel}
        </span>
        <LedgerAmount sats={secondSats} usd={usdFor(secondSats)} operator="+" reserveOperator />
      </div>
      <div className="deposit-ledger-rule" role="presentation" />
      <div className="deposit-ledger-row deposit-ledger-total" role="row">
        <span className="deposit-ledger-label" role="rowheader">
          {totalLabel}
        </span>
        <LedgerAmount sats={totalSats} usd={usdFor(totalSats)} reserveOperator />
      </div>
      {note ? <p className="deposit-ledger-note">{note}</p> : null}
    </div>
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
  note,
  compact = false,
  className,
  discountSats,
  buyerBondSats,
  sellerBondSats,
  viewerRole,
  tutorial = false,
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
  discountSats?: number
  buyerBondSats?: number
  sellerBondSats?: number
  viewerRole?: Role
  tutorial?: boolean
}) {
  const { usdPerBtc } = useBtcPrice()
  const usdFor = (sats: number) => formatUsdFromSats(sats, usdPerBtc, false)

  if (discountSats !== undefined) {
    const buyerBond = buyerBondSats ?? (role === 'buyer' ? bondSats : sellerBondSats ?? bondSats)
    const sellerBond = sellerBondSats ?? (role === 'seller' ? bondSats : buyerBondSats ?? bondSats)
    const amounts = partialRefundLedgerAmounts(itemSats, buyerBond, sellerBond, discountSats)
    const labels = partialRefundLineLabels(amounts.itemSats, amounts.discountSats)
    const addSats = role === 'buyer' ? amounts.discountSats : amounts.remainingItemSats
    const addLabel = role === 'buyer' ? labels.buyerAddLabel : labels.sellerAddLabel
    const partyBond = role === 'buyer' ? amounts.buyerBondSats : amounts.sellerBondSats
    const payout = role === 'buyer' ? amounts.buyerPayoutSats : amounts.sellerPayoutSats
    const sumLabel = totalLabel ?? partialRefundTotalLabel(role, viewerRole, tutorial)
    const net = formatSatsWithUsd(amounts.remainingItemSats, usdPerBtc)
    const payoutNote =
      note === undefined
        ? role === 'buyer'
          ? `Net item cost: ${net}`
          : `Net sale: ${net}. Both bonds return in full. Buyer payout + seller payout equals the total locked pot.`
        : note

    return (
      <AdditionLedger
        firstLabel={bondLabel}
        firstSats={partyBond}
        secondLabel={addLabel}
        secondSats={addSats}
        totalLabel={sumLabel}
        totalSats={payout}
        note={payoutNote}
        compact={compact}
        className={className}
        ariaLabel={`${bondLabel} plus ${addLabel} equals ${sumLabel}`}
        dataRole={`${role}-payout`}
        dataKind="partial-refund"
      />
    )
  }

  const amounts = depositLedgerAmounts(itemSats, bondSats, role)
  const sumLabel = totalLabel ?? depositLedgerTotalLabel(locked)
  const buyer = role === 'buyer'
  const hasUsd = Boolean(usdFor(amounts.totalSats) || usdFor(amounts.bondSats) || (buyer && usdFor(amounts.itemSats)))
  const classes = ['deposit-ledger', compact ? 'compact' : '', hasUsd ? '' : 'sats-only', className]
    .filter(Boolean)
    .join(' ')
  const lockNote = note === undefined ? DEFAULT_NOTE : note

  if (buyer) {
    return (
      <AdditionLedger
        firstLabel={itemLabel}
        firstSats={amounts.itemSats}
        secondLabel={bondLabel}
        secondSats={amounts.bondSats}
        totalLabel={sumLabel}
        totalSats={amounts.totalSats}
        note={lockNote}
        compact={compact}
        className={className}
        ariaLabel={`${itemLabel} plus ${bondLabel} equals ${sumLabel}`}
        dataRole="buyer"
      />
    )
  }

  return (
    <div
      className={classes}
      role="table"
      aria-label={`${bondLabel} is the ${sumLabel.toLowerCase()}`}
      data-deposit-ledger={role}
    >
      <div className="deposit-ledger-row" role="row">
        <span className="deposit-ledger-label" role="rowheader">
          {bondLabel}
        </span>
        <LedgerAmount sats={amounts.bondSats} usd={usdFor(amounts.bondSats)} />
      </div>
      <div className="deposit-ledger-rule" role="presentation" />
      <div className="deposit-ledger-row deposit-ledger-total" role="row">
        <span className="deposit-ledger-label" role="rowheader">
          {sumLabel}
        </span>
        <LedgerAmount sats={amounts.totalSats} usd={usdFor(amounts.totalSats)} />
      </div>
      {lockNote ? <p className="deposit-ledger-note">{lockNote}</p> : null}
    </div>
  )
}

export function PartialRefundLedgers({
  itemSats,
  buyerBondSats,
  sellerBondSats,
  discountSats,
  viewerRole,
  tutorial = false,
  compact = false,
  buyerHeading,
  sellerHeading,
  buyerTotalLabel,
  sellerTotalLabel,
  className,
}: {
  itemSats: number
  buyerBondSats: number
  sellerBondSats: number
  discountSats: number
  viewerRole?: Role
  tutorial?: boolean
  compact?: boolean
  buyerHeading?: string
  sellerHeading?: string
  buyerTotalLabel?: string
  sellerTotalLabel?: string
  className?: string
}) {
  const buyerTitle = buyerHeading ?? (tutorial ? 'You (buyer) receive back' : 'Buyer receives')
  const sellerTitle = sellerHeading ?? (tutorial ? 'Gavin (seller) receives' : 'Seller receives')
  const classes = ['partial-refund-ledgers', className].filter(Boolean).join(' ')

  return (
    <div className={classes} data-partial-refund-ledgers="true">
      <div className="partial-refund-ledger-cell">
        <div className="partial-refund-ledger-heading">{buyerTitle}</div>
        <DepositLedger
          role="buyer"
          itemSats={itemSats}
          bondSats={buyerBondSats}
          buyerBondSats={buyerBondSats}
          sellerBondSats={sellerBondSats}
          discountSats={discountSats}
          viewerRole={viewerRole}
          tutorial={tutorial}
          totalLabel={buyerTotalLabel}
          compact={compact}
        />
      </div>
      <div className="partial-refund-ledger-cell">
        <div className="partial-refund-ledger-heading">{sellerTitle}</div>
        <DepositLedger
          role="seller"
          itemSats={itemSats}
          bondSats={sellerBondSats}
          bondLabel={tutorial ? "Seller's bond" : undefined}
          buyerBondSats={buyerBondSats}
          sellerBondSats={sellerBondSats}
          discountSats={discountSats}
          viewerRole={viewerRole}
          tutorial={tutorial}
          totalLabel={sellerTotalLabel}
          compact={compact}
        />
      </div>
    </div>
  )
}
