import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { sampleListings } from '../sandbox/samples'
import { BrandMark } from '../components/BrandMark'
import { Wordmark } from '../components/Wordmark'
import { flakeWindowPhrase } from '../protocol/constants'

export function AboutPage() {
  const { startTrade } = useAppState()
  const navigate = useNavigate()
  const [demoBusy, setDemoBusy] = useState(false)

  async function startDemo() {
    const listing = sampleListings()[0]
    if (!listing) return
    setDemoBusy(true)
    try {
      const stored = await startTrade(listing, { demo: true, userRole: 'buyer' })
      navigate(`/trades/${stored.id}`)
    } finally {
      setDemoBusy(false)
    }
  }

  return (
    <section className="stack narrow">
      <div className="about-wordmark">
        <BrandMark />
        <Wordmark />
      </div>
      <h1>Buy and sell with a refundable deposit on both sides</h1>
      <p>
        ₿Fire is a peer-to-peer market for physical goods and Bitcoin. You pay and get paid with a Lightning Address.
        There is no company holding the money in the middle.
      </p>

      <article className="panel stack">
        <h2>How the shared deposit works</h2>
        <ol className="how-list">
          <li>The seller posts a listing and shares a BFire link. Goods listings start at 1,000 sats.</li>
          <li>
            Buyer and seller each lock a refundable deposit. On a goods listing the buyer locks twice the item price
            (price + deposit) and the seller locks a matching deposit.
          </li>
          <li>They arrange pickup, shipping, or a fiat payment such as Zelle in a private chat.</li>
          <li>The buyer confirms. Settled funds land in each embedded wallet, and both deposits come back.</li>
        </ol>
        <p>
          After the seller accepts, both sides have {flakeWindowPhrase()} to lock. Once both parties act, funding takes about
          10–30 seconds after paying the Lightning invoice, locking takes about 3–10 seconds, paying the seller takes about 3–10
          seconds, and a Lightning withdrawal takes about 5–15 seconds. If you close the browser mid-swap, reopen ₿Fire
          and pending swaps recover automatically.
        </p>
        <p>
          If the other person never locks, sats that never entered escrow stay in the embedded wallet so you can
          withdraw them. If something is a little off, either person can propose a partial refund. If you both agree to
          stop, you can cancel together and everyone gets a full refund. If a trade stalls and nobody agrees on a fix,
          the deposits are donated so neither side can profit by walking away.
        </p>
        <p>
          ₿Fire is built for active trades. Withdraw settled funds to your Lightning Address right away. Arkade funds
          have a ~30-day refresh window. For payouts, Cash App, Primal, Phoenix, Zeus, Wallet of Satoshi, and Ambosspay
          work smoothly. Read the full Live guide in <Link to="/docs/live">Docs</Link>.
        </p>
      </article>

      <article className="panel demo-card">
        <p className="kicker">New here?</p>
        <h2>Try the 60-second interactive demo</h2>
        <p>
          Click through a pretend trade step by step. No real sats needed. After both deposits lock, try a partial
          refund or canceling together for a full refund.
        </p>
        <button type="button" className="primary tap" onClick={() => void startDemo()} disabled={demoBusy}>
          {demoBusy ? 'Starting demo…' : 'Start the demo'}
        </button>
      </article>

      <div className="hero-actions">
        <Link className="primary tap" to="/listings">
          Browse listings
        </Link>
        <Link className="ghost tap" to="/tutorial">
          Replay the tutorial
        </Link>
        <Link className="ghost tap" to="/docs">
          Read the docs
        </Link>
        <Link className="ghost tap" to="/btc">
          Buy/Sell BTC
        </Link>
      </div>
    </section>
  )
}
