import { describe, expect, it } from 'vitest'
import {
  SWAP_CANCEL_LINE,
  SWAP_COSIGN_LINE,
  SWAP_DISCOUNT_LINE,
  SWAP_HAGGLE_REVIEW_LINE,
  SWAP_LOWBALL_DECLINE_LINE,
  SWAP_RELEASE_LINE,
  TUTORIAL_BEATS,
  TUTORIAL_BOND_WHY,
  TUTORIAL_ITEMS,
  escrowBeatLine,
  tutorialBondReturnLine,
  tutorialLockReassuranceLine,
  tutorialNetCostSats,
} from '../src/lib/tutorial'

describe('tutorial bond copy', () => {
  it('explains why the extra bond exists and that it comes back in full', () => {
    expect(TUTORIAL_BOND_WHY).toMatch(/no sheriff/)
    expect(TUTORIAL_BOND_WHY).toMatch(/skin in the game/)
    expect(TUTORIAL_BOND_WHY).toMatch(/forfeit their own bond/)
    expect(TUTORIAL_BOND_WHY).not.toMatch(/burn/)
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

describe('tutorial Oregon Trail voice', () => {
  it('introduces Gavin and keeps chapter lines in campfire voice', () => {
    expect(TUTORIAL_BEATS[0]?.line).toBe(
      'Long road, traveler. I’m Gavin—camp leader here. Warm your hands. Out on the open Internet, there’s no sheriff, no bank, and no complaint counter—just strangers with goods to trade.',
    )
    expect(TUTORIAL_BEATS[1]?.line).toBe(
      'Paper IOUs bounce. Credit cards get clawed back three towns later. Bitcoin is gold you can hand straight across the firepit—and Lightning moves it faster than a telegraph, right to your Lightning Address.',
    )
    expect(TUTORIAL_BEATS[2]?.line).toBe(
      'Best way to learn is to run a trade together. I’ll play the Seller, you’re the Buyer—pick what you want off the wagon.',
    )
    expect(TUTORIAL_BEATS[4]?.title).toBe('Run the trade')
    expect(TUTORIAL_BEATS[5]?.line).toBe(
      'That’s the whole trail code. No accounts, no middleman, no sheriff—just two honest travelers by the fire.',
    )
    expect(TUTORIAL_ITEMS.find((item) => item.id === 'bitcoin')?.inspect).toBe(
      'Zelle receipt landed clean—want to haggle 10% off or test a mutual cancel?',
    )
    expect(TUTORIAL_ITEMS.find((item) => item.id === 'bullets')?.inspect).toBe(
      'Box is a little dented and two rounds are tarnished—want to ask for 10% off?',
    )
    expect(TUTORIAL_ITEMS.map((item) => item.inspect).join('\n')).not.toMatch(/dry powder/i)
  })

  it('lowercases the practice item and uses Buyer, Seller, and bond in the escrow line', () => {
    expect(escrowBeatLine('Wagon Wheel')).toBe(
      'Here’s the hitch: if you toss your gold across first, I could ride off into the canyon. If I hand over the wagon wheel first, you could vanish without paying. Nobody wants a shootout. So as Buyer and Seller, we both drop a refundable bond into the firepit lockbox: you lock the price plus a bond, and I match your bond. Neither of us can open it alone—and if either side tries to cheat, the whole lockbox forfeits to the trail fund. Pulling a fast one only hurts yourself.',
    )
    expect(escrowBeatLine('Food')).toContain('the food')
    expect(escrowBeatLine('Ox')).not.toContain('the Ox')
  })

  it('keeps swap lines on bond language', () => {
    expect(SWAP_RELEASE_LINE).toBe(
      'Clink! I get paid, your bond rides straight back to your Lightning Address, and somehow nobody got dysentery.',
    )
    expect(SWAP_DISCOUNT_LINE).toBe(
      'A 10% trail discount splits the lockbox cleanly: both bonds still ride home safe, you keep the difference, and nobody needs a sheriff.',
    )
    expect(SWAP_CANCEL_LINE).toBe(
      'Mutual cancel. Both bonds ride home safe. Nobody got robbed, and nobody had to draw.',
    )
    expect(SWAP_LOWBALL_DECLINE_LINE).toBe(
      'Whoa there, partner—30% off? Not a chance. Neither of us can force a split alone; I have to sign off on it too. Try a fair 10% offer, pay full price, or we can call it off.',
    )
    expect(SWAP_HAGGLE_REVIEW_LINE).toBe(
      'Hmm… alright, you drive a hard bargain. Let me check the split—I don’t sign off unless my bond rides home whole.',
    )
    expect(SWAP_COSIGN_LINE).toBe(
      'Fair enough—I’ll sign my half. Both signatures are in; confirm you received the goods to release the lockbox.',
    )
  })
})
