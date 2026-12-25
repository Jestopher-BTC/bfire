import { useEffect, useId, useRef, type ReactNode } from 'react'

export function TradeConfirmModal({
  title,
  children,
  confirmLabel,
  cancelLabel = 'Cancel / Go back',
  busy = false,
  confirmDisabled = false,
  danger = false,
  onCancel,
  onConfirm,
}: {
  title: string
  children: ReactNode
  confirmLabel: string
  cancelLabel?: string
  busy?: boolean
  confirmDisabled?: boolean
  danger?: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const titleId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const previouslyFocused = useRef<HTMLElement | null>(null)
  const onCancelRef = useRef(onCancel)

  useEffect(() => {
    onCancelRef.current = onCancel
  }, [onCancel])

  useEffect(() => {
    previouslyFocused.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    cancelRef.current?.focus()
    const node = dialogRef.current

    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCancelRef.current()
        return
      }
      if (event.key !== 'Tab' || !node) return
      const focusable = [...node.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(
        (item) => !item.hasAttribute('disabled'),
      )
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = previousOverflow
      previouslyFocused.current?.focus()
    }
  }, [])

  return (
    <div
      className="trade-confirm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancelRef.current()
      }}
    >
      <div
        ref={dialogRef}
        className="trade-confirm panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="trade-confirm-header">
          <p className="kicker">Confirm this trade step</p>
          <h2 id={titleId}>{title}</h2>
        </div>
        <div className="trade-confirm-body">{children}</div>
        <div className="trade-confirm-actions">
          <button ref={cancelRef} type="button" className="ghost tap" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={danger ? 'primary tap danger' : 'primary tap'}
            onClick={onConfirm}
            disabled={busy || confirmDisabled}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
