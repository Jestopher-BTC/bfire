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
