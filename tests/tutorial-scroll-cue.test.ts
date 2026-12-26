import { describe, expect, it } from 'vitest'
import {
  shouldShowTutorialScrollCue,
  tutorialFooterBelowViewport,
  tutorialScrollCueBottomOffset,
  tutorialScrollCueTarget,
} from '../src/lib/tutorialScrollCue'

describe('tutorial scroll cue visibility', () => {
  it('treats a footer whose top is at or below the viewport as below the fold', () => {
    expect(tutorialFooterBelowViewport({ top: 740, bottom: 800 }, 740)).toBe(true)
    expect(tutorialFooterBelowViewport({ top: 741, bottom: 800 }, 740)).toBe(true)
    expect(tutorialFooterBelowViewport({ top: 739, bottom: 800 }, 740)).toBe(false)
    expect(tutorialFooterBelowViewport({ top: 120, bottom: 180 }, 740)).toBe(false)
  })

  it('shows the cue only while Continue is below the viewport', () => {
    expect(
      shouldShowTutorialScrollCue({
        footer: { top: 900, bottom: 960 },
        viewportHeight: 740,
        footerIntersecting: false,
      }),
    ).toBe(true)
    expect(
      shouldShowTutorialScrollCue({
        footer: { top: 680, bottom: 740 },
        viewportHeight: 740,
        footerIntersecting: true,
      }),
    ).toBe(false)
    expect(
      shouldShowTutorialScrollCue({
        footer: { top: -40, bottom: 20 },
        viewportHeight: 740,
        footerIntersecting: false,
      }),
    ).toBe(false)
    expect(
      shouldShowTutorialScrollCue({
        footer: null,
        viewportHeight: 740,
      }),
    ).toBe(false)
  })

  it('watches Continue when it exists, otherwise the footer', () => {
    expect(tutorialScrollCueTarget('continue', 'footer')).toBe('continue')
    expect(tutorialScrollCueTarget(null, 'footer')).toBe('footer')
  })

  it('lifts the cue above an interactive card that occupies the bottom of the viewport', () => {
    expect(
      tutorialScrollCueBottomOffset({
        viewportHeight: 740,
        cueHeight: 36,
        baseOffset: 12,
        blockers: [{ top: 680, bottom: 860 }],
      }),
    ).toBe(68)
    expect(
      tutorialScrollCueBottomOffset({
        viewportHeight: 740,
        cueHeight: 36,
        baseOffset: 12,
        blockers: [{ top: 120, bottom: 240 }],
      }),
    ).toBe(12)
  })

  it('keeps lifting when clearing one blocker would cover the block above it', () => {
    expect(
      tutorialScrollCueBottomOffset({
        viewportHeight: 740,
        cueHeight: 36,
        baseOffset: 12,
        blockers: [
          { top: 620, bottom: 700 },
          { top: 708, bottom: 820 },
        ],
      }),
    ).toBe(128)
  })
})
