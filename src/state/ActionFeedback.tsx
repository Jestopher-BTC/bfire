import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'

export type FeedbackTone = 'ok' | 'error' | 'working'

export interface ActionToastState {
  id: number
  message: string
  tone: FeedbackTone
}

interface ActionFeedbackValue {
  toast: ActionToastState | null
  notify: (message: string, tone?: FeedbackTone) => void
  dismiss: () => void
}

const ActionFeedbackContext = createContext<ActionFeedbackValue>({
  toast: null,
  notify: () => {},
  dismiss: () => {},
})

export function ActionFeedbackProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ActionToastState | null>(null)
  const timer = useRef<number | null>(null)
  const seq = useRef(0)

  const dismiss = useCallback(() => {
    if (timer.current != null) window.clearTimeout(timer.current)
    timer.current = null
    setToast(null)
  }, [])

  const notify = useCallback(
    (message: string, tone: FeedbackTone = 'ok') => {
      const id = ++seq.current
      if (timer.current != null) window.clearTimeout(timer.current)
      setToast({ id, message, tone })
      timer.current = window.setTimeout(() => {
        setToast((current) => (current?.id === id ? null : current))
        timer.current = null
      }, tone === 'working' ? 8000 : tone === 'error' ? 6000 : 2500)
    },
    [],
  )

  const value = useMemo(() => ({ toast, notify, dismiss }), [toast, notify, dismiss])
  return <ActionFeedbackContext.Provider value={value}>{children}</ActionFeedbackContext.Provider>
}

export function useActionFeedback() {
  return useContext(ActionFeedbackContext)
}
