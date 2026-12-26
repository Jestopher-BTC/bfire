import { useActionFeedback } from '../state/ActionFeedback'

export function ActionToast() {
  const { toast, dismiss } = useActionFeedback()
  if (!toast) return null

  return (
    <div
      className={`action-toast action-toast-${toast.tone}`}
      role="status"
      aria-live="polite"
      data-action-toast="true"
    >
      <p>{toast.message}</p>
      <button type="button" className="ghost tap" onClick={dismiss}>
        Dismiss
      </button>
    </div>
  )
}
