import { Link } from 'react-router-dom'
import { gavinSays, type GavinFace } from '../lib/gavin'
import { isTradeFinished } from '../lib/tradeGuide'
import type { Role, TradeState } from '../types'

export function GavinSpeech({ face, line, note }: { face: GavinFace; line: string; note?: string }) {
  return (
    <aside className="gavin" aria-label="Gavin">
      <img src={`/tutorial/trader-frame-${face}.webp`} alt="" />
      <div aria-live="polite">
        <strong>Gavin</strong>
        <p>{line}</p>
        {note ? <p className="muted">{note}</p> : null}
      </div>
    </aside>
  )
}

/** Sits above the real trade page during a practice trade with Gavin. */
export function GavinCoach({ trade, role }: { trade: TradeState; role: Role }) {
  const said = gavinSays(trade, role)
  return (
    <div className="stack">
      <GavinSpeech {...said} note="This is practice. No real money moves." />
      {isTradeFinished(trade) ? (
        <div className="hero-actions">
          <Link className="primary tap" to={role === 'seller' ? '/sell' : '/listings'}>
            {role === 'seller' ? 'Sell something for real' : 'Browse real items'}
          </Link>
          <Link className="ghost tap" to="/tutorial">
            Practice again
          </Link>
        </div>
      ) : null}
    </div>
  )
}
