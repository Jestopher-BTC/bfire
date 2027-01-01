import type { EscrowCheck } from '../types'

export const ESCROW_UNCONFIRMED_MESSAGE =
  'Wait for the escrow check. Do not ship, share an address, or send money until it passes.'

export function EscrowCheckBanner({ check }: { check?: EscrowCheck }) {
  const failed = check?.status === 'rejected'
  return (
    <article className={`panel stack escrow-check${failed ? '' : ' hearth-glow'}`} role="alert" data-escrow-check={failed ? 'failed' : 'pending'}>
      <h2>{failed ? 'The escrow check failed' : 'Checking the escrow'}</h2>
      <p>
        {failed
          ? 'The other person says both deposits are locked, but the Arkade operator does not confirm it. Do not ship, share an address, or send money.'
          : ESCROW_UNCONFIRMED_MESSAGE}
      </p>
      {check?.reason ? <p className="muted">{check.reason}.</p> : null}
    </article>
  )
}
