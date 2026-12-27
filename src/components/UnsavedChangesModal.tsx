import { useEffect, useId, useRef } from 'react'

export function UnsavedChangesModal({
  busy = false,
  onStayAndSave,
  onDiscardAndLeave,
  onCancel,
}: {
  busy?: boolean
  onStayAndSave: () => void
  onDiscardAndLeave: () => void
  onCancel: () => void
}) {
  const titleId = useId()
  const stayRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    stayRef.current?.focus()
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCancel()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  return (
    <div
      className="trade-confirm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel()
      }}
    >
      <div className="trade-confirm panel" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="trade-confirm-header">
          <p className="kicker">Unsaved changes</p>
          <h2 id={titleId}>Leave Settings?</h2>
        </div>
        <div className="trade-confirm-body">
          <p>You have unsaved Settings changes. Save them before leaving, or discard them.</p>
        </div>
        <div className="trade-confirm-actions">
          <button type="button" className="ghost tap" onClick={onDiscardAndLeave} disabled={busy}>
            Discard & leave
          </button>
          <button ref={stayRef} type="button" className="primary tap" onClick={onStayAndSave} disabled={busy}>
            {busy ? 'Saving…' : 'Stay and save'}
          </button>
        </div>
      </div>
    </div>
  )
}
