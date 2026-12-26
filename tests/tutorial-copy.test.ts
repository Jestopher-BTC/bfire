import { describe, expect, it } from 'vitest'
import {
  TUTORIAL_BOND_WHY,
  tutorialBondReturnLine,
  tutorialLockReassuranceLine,
  tutorialNetCostSats,
} from '../src/lib/tutorial'

describe('tutorial bond copy', () => {
  it('explains why the extra bond exists and that it comes back in full', () => {
    expect(TUTORIAL_BOND_WHY).toMatch(/no sheriff/)
    expect(TUTORIAL_BOND_WHY).toMatch(/skin in the game/)
    expect(tutorialBondReturnLine(18_000, 100_000)).toBe(
      'Not a fee—you get 100% of your ~$18 · 18,000 sats bond back the moment you both sign off. You only pay the ~$18 item price.',
    )
    expect(tutorialLockReassuranceLine(18_000, 100_000)).toBe(
      'You only pay the item price—your ~$18 bond comes straight back when the deal finishes.',
    )
  })

  it('drops the net cost when the traveler takes the 10% trail discount', () => {
    expect(tutorialNetCostSats(18_000)).toBe(18_000)
    expect(tutorialNetCostSats(18_000, true)).toBe(16_200)
  })
})
