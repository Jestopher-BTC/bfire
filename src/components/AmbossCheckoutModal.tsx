import { useEffect, useId, useRef, useState } from 'react'
import {
  AMBOSS_CHECKOUT_DEFAULT_HEIGHT,
  clampAmbossIframeHeight,
  isAmbossCheckoutUrl,
  parseAmbossCheckoutMessage,
  type AmbossCheckoutStatus,
} from '../lib/ambossCheckout'

export function AmbossCheckoutModal({
  checkoutUrl,
  onClose,
  onStatus,
}: {
  checkoutUrl: string
  onClose: () => void
  onStatus: (status: AmbossCheckoutStatus) => void
}) {
  const titleId = useId()
  const closeRef = useRef<HTMLButtonElement>(null)
  const previouslyFocused = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  const onStatusRef = useRef(onStatus)
  const [frameHeight, setFrameHeight] = useState(() => clampAmbossIframeHeight(AMBOSS_CHECKOUT_DEFAULT_HEIGHT))
  const safeUrl = isAmbossCheckoutUrl(checkoutUrl) ? checkoutUrl : ''

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    onStatusRef.current = onStatus
  }, [onStatus])

  useEffect(() => {
    previouslyFocused.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseRef.current()
      }
    }

    function onMessage(event: MessageEvent) {
      const message = parseAmbossCheckoutMessage(event)
      if (!message) return
      if (message.type === 'amboss:checkout:height') {
        setFrameHeight(clampAmbossIframeHeight(message.height))
        return
      }
      onStatusRef.current(message.status)
    }

    function onResize() {
      setFrameHeight((current) => clampAmbossIframeHeight(current))
    }

    window.addEventListener('keydown', onKey)
    window.addEventListener('message', onMessage)
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('message', onMessage)
      window.removeEventListener('resize', onResize)
      document.body.style.overflow = previousOverflow
      previouslyFocused.current?.focus()
    }
  }, [])

  return (
    <div
      className="amboss-checkout-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCloseRef.current()
      }}
    >
      <div className="amboss-checkout panel" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="amboss-checkout-bar">
          <h2 id={titleId}>Pay with Lightning</h2>
          <button ref={closeRef} type="button" className="ghost tap" onClick={onClose}>
            Close
          </button>
        </div>
        {safeUrl ? (
          <iframe
            className="amboss-checkout-frame"
            title="Amboss checkout"
            src={safeUrl}
            allow="clipboard-write"
            style={{ height: `${frameHeight}px` }}
          />
        ) : (
          <p className="muted">This checkout link could not be opened. Copy the invoice instead.</p>
        )}
      </div>
    </div>
  )
}
