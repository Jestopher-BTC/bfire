import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  splitTutorialGlossary,
  TUTORIAL_GLOSSARY,
  type TutorialGlossaryId,
} from '../lib/tutorialGlossary'

const VIEWPORT_PAD = 8
const POPOVER_GAP = 8
const POPOVER_MAX_WIDTH = 320

function clampPopover(term: DOMRect, popover: DOMRect) {
  const width = Math.min(POPOVER_MAX_WIDTH, Math.max(0, window.innerWidth - VIEWPORT_PAD * 2))
  const height = popover.height || 0
  let left = term.left
  left = Math.max(VIEWPORT_PAD, Math.min(left, window.innerWidth - width - VIEWPORT_PAD))
  let top = term.bottom + POPOVER_GAP
  if (top + height > window.innerHeight - VIEWPORT_PAD) {
    top = Math.max(VIEWPORT_PAD, term.top - height - POPOVER_GAP)
  }
  return { top, left, width }
}

export function TutorialGlossaryTerm({
  id,
  children,
  onOpenChange,
}: {
  id: TutorialGlossaryId
  children?: ReactNode
  onOpenChange?: (open: boolean) => void
}) {
  const entry = TUTORIAL_GLOSSARY[id]
  const tooltipId = useId()
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const closeTimer = useRef<number | null>(null)
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)

  function tellOpen(next: boolean) {
    setOpen(next)
    onOpenChange?.(next)
  }

  useEffect(() => {
    onOpenChange?.(open)
  }, [open, onOpenChange])
  const [coords, setCoords] = useState({ top: 0, left: 0, width: POPOVER_MAX_WIDTH })

  function clearCloseTimer() {
    if (closeTimer.current != null) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }

  function close() {
    clearCloseTimer()
    setPinned(false)
    tellOpen(false)
  }

  function openUnpinned() {
    clearCloseTimer()
    tellOpen(true)
  }

  function scheduleClose() {
    if (pinned) return
    clearCloseTimer()
    closeTimer.current = window.setTimeout(() => {
      tellOpen(false)
    }, 120)
  }

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return
    const update = () => {
      if (!buttonRef.current) return
      const term = buttonRef.current.getBoundingClientRect()
      const popover = popoverRef.current?.getBoundingClientRect() ?? new DOMRect(0, 0, POPOVER_MAX_WIDTH, 0)
      setCoords(clampPopover(term, popover))
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (buttonRef.current?.contains(target) || popoverRef.current?.contains(target)) return
      close()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open])

  useEffect(() => () => clearCloseTimer(), [])

  const popover =
    open && typeof document !== 'undefined' && document.body
      ? createPortal(
          <div
            ref={popoverRef}
            id={tooltipId}
            className="tutorial-glossary-pop"
            role="tooltip"
            style={{ top: coords.top, left: coords.left, width: coords.width }}
            onPointerEnter={openUnpinned}
            onPointerLeave={scheduleClose}
          >
            <p className="tutorial-glossary-pop-term">{entry.term}</p>
            <p>{entry.definition}</p>
          </div>,
          document.body,
        )
      : null

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="tutorial-glossary-term"
        data-tutorial-glossary={id}
        aria-expanded={open}
        aria-describedby={open ? tooltipId : undefined}
        onClick={(event) => {
          event.stopPropagation()
          if (open && pinned) {
            close()
            return
          }
          setPinned(true)
          tellOpen(true)
        }}
        onPointerEnter={(event) => {
          if (event.pointerType === 'mouse') openUnpinned()
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === 'mouse') scheduleClose()
        }}
        onFocus={openUnpinned}
        onBlur={(event) => {
          const next = event.relatedTarget
          if (next instanceof Node && popoverRef.current?.contains(next)) return
          if (!pinned) close()
        }}
      >
        {children ?? entry.term}
      </button>
      {popover}
    </>
  )
}

export function TutorialGlossaryText({
  text,
  ids,
  onOpenChange,
}: {
  text: string
  ids: readonly TutorialGlossaryId[]
  onOpenChange?: (open: boolean) => void
}) {
  return (
    <>
      {splitTutorialGlossary(text, ids).map((part, index) =>
        typeof part === 'string' ? (
          <span key={`text-${index}`}>{part}</span>
        ) : (
          <TutorialGlossaryTerm key={`${part.id}-${index}`} id={part.id} onOpenChange={onOpenChange} />
        ),
      )}
    </>
  )
}
