import { describe, expect, it } from 'vitest'
import {
  SWAP_CANCEL_LINE,
  SWAP_COSIGN_LINE,
  SWAP_DISCOUNT_LINE,
  SWAP_HAGGLE_REVIEW_LINE,
  SWAP_LOWBALL_DECLINE_LINE,
  SWAP_RELEASE_LINE,
  TUTORIAL_BEATS,
  TUTORIAL_BITCOIN_WHY,
  TUTORIAL_BOND_WHY,
  TUTORIAL_ESCROW_WHY,
  TUTORIAL_HAGGLE_WHY,
  TUTORIAL_ITEMS,
  TUTORIAL_SHOOTOUT_WHY,
  escrowBeatLine,
  tutorialBondReturnLine,
  tutorialLockReassuranceLine,
  tutorialNetCostSats,
} from '../src/lib/tutorial'

describe('tutorial bond copy', () => {
  it('explains why the extra bond exists and that it comes back in full', () => {
    expect(TUTORIAL_BOND_WHY).toMatch(/On the open trail there’s no sheriff, no bank, and no middleman/)
    expect(TUTORIAL_BOND_WHY).not.toMatch(/and on Bitcoin/)
    expect(TUTORIAL_BOND_WHY).toMatch(/crooked buyer could take the goods and walk off/)
    expect(TUTORIAL_BOND_WHY).toMatch(/crooked seller could send junk and stall forever/)
    expect(TUTORIAL_BOND_WHY).toMatch(/Price \+ Bond/)
    expect(TUTORIAL_BOND_WHY).toMatch(/Seller puts in Bond/)
    expect(TUTORIAL_BOND_WHY).toMatch(/100% of their bond right back/)
    expect(TUTORIAL_BOND_WHY).toMatch(/never a fee/)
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
      'Long road, traveler. I’m Gavin—camp leader here. Warm your hands. Out on the open trail there’s no sheriff, no bank, and no middleman to undo a bad deal—just strangers with goods, and the need to deal fair.',
    )
    expect(TUTORIAL_BEATS[1]?.line).toBe(
      'So we keep a trail code. Both sides put a little skin in the game, so playing fair always pays better than cheating—and you get every bit of it back. Easier to show you than tell you.',
    )
    expect(TUTORIAL_BEATS[0]?.line).not.toMatch(/Bitcoin/)
    expect(TUTORIAL_BEATS[1]?.line).not.toMatch(/Bitcoin|Paper IOUs/)
    expect(TUTORIAL_BEATS[2]?.line).toBe(
      'Best way to learn is to run a trade together. I’ll play the Seller, you’re the Buyer—pick what you want off the wagon.',
    )
    expect(TUTORIAL_BEATS[4]?.title).toBe('Run the trade')
    expect(TUTORIAL_BEATS[5]?.line).toBe(
      'That’s the whole trail code. No accounts, no middleman, no sheriff—just two honest travelers by the fire. Play straight, and every sat of your bond rides home.',
    )
    expect(TUTORIAL_ITEMS.find((item) => item.id === 'bitcoin')?.inspect).toBe(
      'Zelle receipt landed clean—want to haggle 10% off or test a mutual cancel?',
    )
    expect(TUTORIAL_ITEMS.find((item) => item.id === 'bullets')?.inspect).toBe(
      'That dented box of bullets has two tarnished rounds—want to ask for 10% off?',
    )
    expect(TUTORIAL_ITEMS.map((item) => item.inspect).join('\n')).not.toMatch(/dry powder/i)
    expect(TUTORIAL_BITCOIN_WHY).toMatch(/you@wallet\.com/)
    expect(TUTORIAL_BITCOIN_WHY).toMatch(/cashtag@cash\.app/)
    expect(TUTORIAL_BITCOIN_WHY).toMatch(/everyday dollars/)
    expect(TUTORIAL_BITCOIN_WHY).toMatch(/Paper IOUs bounce, and cards get clawed back three towns later/)
    expect(TUTORIAL_BITCOIN_WHY).toMatch(/Bitcoin is gold you can hand across the firepit/)
    expect(TUTORIAL_BITCOIN_WHY).toMatch(/nobody can freeze it, charge it back, or skim a 15% toll/)
    expect(TUTORIAL_ESCROW_WHY).toMatch(/2-of-2/)
    expect(TUTORIAL_ESCROW_WHY).toMatch(/neither side can take the funds alone|cannot be opened by Buyer or Seller alone/)
    expect(TUTORIAL_SHOOTOUT_WHY).toMatch(/trail fund/)
    expect(TUTORIAL_SHOOTOUT_WHY).toMatch(/OpenSats/)
    expect(TUTORIAL_SHOOTOUT_WHY).toMatch(/no dog in the fight/)
    expect(TUTORIAL_HAGGLE_WHY).toMatch(/two-way partial refund/)
    expect(TUTORIAL_HAGGLE_WHY).toMatch(/Both bonds still return 100%/)
  })

  it('lowercases the practice item and uses Buyer, Seller, and bond in the escrow line', () => {
    expect(escrowBeatLine('Wagon Wheel')).toBe(
      'Here’s the hitch: pay first and I could ride off; hand over the wagon wheel first and you could vanish. Nobody wants a shootout. So as Buyer and Seller we both drop a refundable bond into the shared firepit lockbox—you lock price plus bond, I match the bond. Neither of us can open it alone. Stall for keeps and it forfeits to the trail fund.',
    )
    expect(escrowBeatLine('Food')).toContain('the food')
    expect(escrowBeatLine('Ox')).not.toContain('the Ox')
    expect(escrowBeatLine('Wagon Wheel')).not.toMatch(/Mexican standoff/i)
    expect(escrowBeatLine('Wagon Wheel')).not.toMatch(/\bpot\b/)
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
