import { useAppState } from '../state/AppState'
import { PriceAmount } from './PriceAmount'
import { computePayoff } from '../protocol/payoff'

export function Inspector() {
  const { inspectorOpen, setInspectorOpen, trade, listings } = useAppState()
  const listing = trade?.listing ?? listings[0]
  const partialDelta = trade?.partialRequest?.delta ?? trade?.partialDelta ?? 0
  const partialPayoff = trade ? computePayoff(trade.listing.priceSats, trade.listing.bondRatio, partialDelta) : null
  if (!inspectorOpen) return null

  return (
    <aside className="inspector" aria-label="Protocol inspector">
      <header>
        <div>
          <p className="eyebrow">Protocol inspector</p>
          <h2>Live trade artifacts</h2>
        </div>
        <button type="button" className="ghost" onClick={() => setInspectorOpen(false)}>
          Close
        </button>
      </header>

      <section>
        <h3>NIP-99 listing</h3>
        <pre>{JSON.stringify(listing?.event ?? { note: 'No listing selected' }, null, 2)}</pre>
      </section>

      <section>
        <h3>Trade envelope log</h3>
        {trade?.handshake.length ? (
          trade.handshake.map((item) => (
            <article key={item.id} className="inspect-card">
              <p>
                <strong>{item.type}</strong> · {item.from} → {item.to}
              </p>
              <p className="muted">Encrypted wrap kind {item.wrap?.kind ?? 1059}</p>
              <pre>{JSON.stringify({ wrap: item.wrap, rumor: item.rumor, payload: item.payload }, null, 2)}</pre>
            </article>
          ))
        ) : (
          <p className="muted">Handshake payloads appear here as the trade progresses.</p>
        )}
      </section>

      <section>
        <h3>MadEscrowVtxo</h3>
        {trade?.escrow ? (
          <>
            <pre>{JSON.stringify(trade.escrow, null, 2)}</pre>
            <div className="payoff-grid">
              <div>
                <span>Locked</span>
                <strong><PriceAmount sats={trade.payoff.totalLocked} compact /></strong>
              </div>
              <div>
                <span>Happy seller</span>
                <strong><PriceAmount sats={trade.payoff.happy.seller} compact /></strong>
              </div>
              <div>
                <span>Happy buyer</span>
                <strong><PriceAmount sats={trade.payoff.happy.buyer} compact /></strong>
              </div>
              <div>
                <span>Mutual cancel buyer (2P)</span>
                <strong><PriceAmount sats={trade.payoff.cancel?.buyer ?? trade.payoff.buyerLock} compact /></strong>
              </div>
              <div>
                <span>Mutual cancel seller (1P)</span>
                <strong><PriceAmount sats={trade.payoff.cancel?.seller ?? trade.payoff.sellerBond} compact /></strong>
              </div>
              <div>
                <span>Partial refund Δ</span>
                <strong><PriceAmount sats={partialDelta} compact /></strong>
              </div>
              <div>
                <span>Partial buyer</span>
                <strong><PriceAmount sats={partialPayoff?.partial?.buyer ?? 0} compact /></strong>
              </div>
              <div>
                <span>Partial seller</span>
                <strong><PriceAmount sats={partialPayoff?.partial?.seller ?? 0} compact /></strong>
              </div>
              <div>
                <span>Timeout forfeit</span>
                <strong><PriceAmount sats={trade.payoff.forfeit.donation} compact /></strong>
              </div>
            </div>
          </>
        ) : (
          <p className="muted">Contract parameters appear after the atomic 3P lock.</p>
        )}
      </section>
    </aside>
  )
}
