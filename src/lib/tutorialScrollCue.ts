export interface TutorialFooterRect {
  top: number
  bottom: number
}

/** True when the tutorial footer / Continue control sits entirely below the viewport. */
export function tutorialFooterBelowViewport(rect: TutorialFooterRect, viewportHeight: number): boolean {
  if (!Number.isFinite(rect.top) || !Number.isFinite(viewportHeight) || viewportHeight <= 0) return false
  return rect.top >= viewportHeight
}

export function shouldShowTutorialScrollCue(options: {
  footer: TutorialFooterRect | null
  viewportHeight: number
  footerIntersecting?: boolean
}): boolean {
  if (!options.footer) return false
  if (options.footerIntersecting) return false
  return tutorialFooterBelowViewport(options.footer, options.viewportHeight)
}

export function tutorialScrollCueTarget<T>(continueControl: T | null, footer: T | null): T | null {
  return continueControl ?? footer
}

export function tutorialScrollCueBottomOffset(options: {
  viewportHeight: number
  cueHeight: number
  baseOffset: number
  blockers: TutorialFooterRect[]
}): number {
  let offset = options.baseOffset
  let lifted = true
  while (lifted) {
    lifted = false
    for (const blocker of options.blockers) {
      const cueTop = options.viewportHeight - offset - options.cueHeight
      const cueBottom = options.viewportHeight - offset
      const overlaps =
        blocker.bottom > cueTop && blocker.top < cueBottom && blocker.bottom > 0 && blocker.top < options.viewportHeight
      if (!overlaps) continue
      const next = Math.max(offset, options.viewportHeight - blocker.top + 8)
      if (next > offset) {
        offset = next
        lifted = true
      }
    }
  }
  return offset
}
