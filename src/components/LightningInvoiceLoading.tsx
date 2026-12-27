export function LightningInvoiceLoading({
  title = 'Creating Lightning invoice…',
  detail = 'Requesting quote from Lightning solver…',
}: {
  title?: string
  detail?: string
}) {
  return (
    <div
      className="lightning-invoice-loading"
      role="status"
      aria-busy="true"
      aria-live="polite"
      aria-label={title}
      data-lightning-invoice-loading="true"
    >
      <div className="lightning-invoice-loading-head">
        <span className="lightning-spinner" aria-hidden="true" />
        <div>
          <strong>{title}</strong>
          <p>{detail}</p>
        </div>
      </div>
      <div className="lightning-qr-skeleton" aria-hidden="true" />
      <div className="lightning-invoice-skeleton-lines" aria-hidden="true">
        <span />
        <span />
      </div>
    </div>
  )
}

export function LightningInvoiceError({
  message,
  onRetry,
  busy = false,
}: {
  message: string
  onRetry?: () => void
  busy?: boolean
}) {
  return (
    <div className="stack lightning-invoice-error" data-lightning-invoice-error="true">
      <p className="error">{message}</p>
      {onRetry ? (
        <button type="button" className="ghost tap" disabled={busy} onClick={onRetry}>
          {busy ? (
            <>
              <span className="lightning-spinner lightning-spinner-inline" aria-hidden="true" />
              Creating Lightning invoice…
            </>
          ) : (
            'Try again'
          )}
        </button>
      ) : null}
    </div>
  )
}

export function LightningBusyLabel({ idle, busy }: { idle: string; busy: boolean }) {
  if (!busy) return idle
  return (
    <>
      <span className="lightning-spinner lightning-spinner-inline" aria-hidden="true" />
      Creating Lightning invoice…
    </>
  )
}
