import { failedActionCopy, sendingActionCopy, sentActionCopy, type RelayActionStatus } from '../lib/relayAction'

export function RelayDots({ ok, total }: { ok: number; total: number }) {
  const count = Math.max(total, 0)
  return (
    <span className="relay-confirm-dots" aria-hidden="true" data-relay-dots={String(ok)}>
      {Array.from({ length: count }, (_, index) => (
        <span key={index} className={index < ok ? 'relay-confirm-dot on' : 'relay-confirm-dot'} />
      ))}
    </span>
  )
}

export function TradeActionProgress({
  action,
  onRetry,
}: {
  action: RelayActionStatus
  onRetry: () => void
}) {
  const copy =
    action.phase === 'sending'
      ? sendingActionCopy(action.type, action.ok, action.total)
      : action.phase === 'failed'
        ? failedActionCopy(action.type)
        : sentActionCopy(action.type, action.ok, action.total)

  return (
    <div
      className={action.phase === 'failed' ? 'trade-action-progress failed' : 'trade-action-progress'}
      role="status"
      aria-live="polite"
      data-trade-action-progress={action.phase}
    >
      <p>{copy}</p>
      <RelayDots ok={action.ok} total={action.total} />
      {action.phase === 'failed' ? (
        <button type="button" className="ghost tap" data-trade-action-retry="true" onClick={onRetry}>
          Retry
        </button>
      ) : null}
    </div>
  )
}

export function TradeEventTicks({ tick }: { tick: 'sent' | 'seen' | null }) {
  if (!tick) return null
  return (
    <p className="trade-event-ticks muted" data-trade-tick={tick}>
      {tick === 'seen' ? '✓✓ seen by the other side' : '✓ sent to relays'}
    </p>
  )
}
