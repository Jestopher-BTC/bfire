import { useAppState } from '../state/AppState'
import { buildHandlerEvent } from '../protocol/handler'

export function AboutPage() {
  const { session } = useAppState()
  const handler = session?.secretHex ? buildHandlerEvent(session.secretHex, window.location.origin) : null

  return (
    <section className="stack narrow">
      <p className="eyebrow">Protocol</p>
      <h1>How BFire settles a physical trade</h1>
      <p>
        Seller locks 1P. Buyer locks 2P. The 3P MadEscrowVtxo has three leaves: collaborative settle, timeout forfeit to a configurable donation address, and a unilateral exit if the Arkade operator disappears.
      </p>
      <ul className="plain">
        <li>Happy path pays seller 2P and returns buyer 1P. Protocol fee is zero.</li>
        <li>If either side stalls past T, 3P is pinned to the donation address. Cheating is negative EV.</li>
        <li>Damaged goods push both parties to co-sign a partial refund before T.</li>
        <li>Users see Lightning invoices and lud16 addresses. VTXOs stay in the background.</li>
      </ul>
      <h2>NIP-89 handler</h2>
      <p className="muted">Handler metadata lets other Nostr clients deep-link naddr listings into BFire.</p>
      {handler ? <pre>{JSON.stringify(handler, null, 2)}</pre> : <p>Sign in with an ephemeral key to preview a signed kind 31990 handler event.</p>}
      <h2>Networks</h2>
      <p>Live Arkade wallet calls use Mutinynet at mutinynet.arkade.sh. Sandbox mode is on by default so the full lifecycle can be walked without testnet sats.</p>
    </section>
  )
}
