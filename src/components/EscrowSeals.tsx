type SealKind = 'escrow' | 'bond' | 'safe'

const SEALS: Array<{ kind: SealKind; label: string; icon: 'shield' | 'lock' | 'hearth' }> = [
  { kind: 'escrow', label: 'Both must sign', icon: 'shield' },
  { kind: 'bond', label: 'Bond Locked', icon: 'lock' },
  { kind: 'safe', label: 'Safe Trade', icon: 'hearth' },
]

function SealIcon({ name }: { name: 'shield' | 'lock' | 'hearth' }) {
  if (name === 'shield') {
    return (
      <svg className="seal-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <path
          d="M8 1.6 13.2 3.4v4.3c0 3.2-2.1 5.5-5.2 6.7C4.9 13.2 2.8 10.9 2.8 7.7V3.4L8 1.6Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
        <path d="M5.6 8.1 7.2 9.7 10.5 6.3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    )
  }
  if (name === 'lock') {
    return (
      <svg className="seal-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <rect x="3.4" y="7.1" width="9.2" height="6.4" rx="1.1" fill="none" stroke="currentColor" strokeWidth="1.3" />
        <path
          d="M5.4 7.1V5.3a2.6 2.6 0 0 1 5.2 0v1.8"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      </svg>
    )
  }
  return (
    <svg className="seal-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M2.8 12.6h10.4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M4.2 12.6V9.4h7.6v3.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path
        d="M8 3.2c.6 1.3 2.3 2.4 2.3 4.2 0 1.5-1 2.6-2.3 2.6S5.7 8.9 5.7 7.4c0-1.8 1.7-2.9 2.3-4.2Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function EscrowSeals({
  kinds = ['escrow', 'bond', 'safe'],
}: {
  kinds?: SealKind[]
}) {
  return (
    <div className="seal-row">
      {SEALS.filter((seal) => kinds.includes(seal.kind)).map((seal) => (
        <span key={seal.kind} className={`seal seal-${seal.kind}`}>
          <SealIcon name={seal.icon} />
          {seal.label}
        </span>
      ))}
    </div>
  )
}

export function ShelterCallout({ compact = false }: { compact?: boolean }) {
  return (
    <aside className={compact ? 'shelter compact' : 'shelter'}>
      <div className="shelter-copy">
        <strong>
          <SealIcon name="shield" />
          Escrow opens only when both people sign
        </strong>
        <p>Both sides lock a refundable deposit before the trade.</p>
      </div>
      {compact ? <EscrowSeals kinds={['bond', 'safe']} /> : <EscrowSeals />}
    </aside>
  )
}
