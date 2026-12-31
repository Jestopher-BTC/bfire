import type { TradeRecord } from '../../state/v03/record'

/**
 * Hook for package 4b part 2: fee wallet and the agreed payout on Bitcoin.
 * This package does not build those screens.
 */
export function BitcoinPayoutHook({ record }: { record: TradeRecord }) {
  if (record.place.kind !== 'published' && record.place.kind !== 'swept') return null
  return (
    <section className="panel" data-v03-bitcoin-payout-hook="true">
      <h2>Bitcoin payout</h2>
      <p className="muted">
        The contract output is on Bitcoin. The fee wallet and the agreed payout on Bitcoin are not in this version yet.
      </p>
    </section>
  )
}
