import { partialPresetDelta } from '../protocol/payoff'
import { formatSats } from './format'
import { formatSatsWithUsd, formatUsdFromSats } from './btcPrice'

export const TUTORIAL_BOND_RATIO = 1

export interface TutorialItem {
  id: 'wagon-wheel' | 'ox' | 'bullets' | 'food' | 'bitcoin'
  name: string
  detail?: string
  sats: number
  image: string
  inspect: string
}

export const TUTORIAL_ITEMS: TutorialItem[] = [
  {
    id: 'wagon-wheel',
    name: 'Wagon Wheel',
    sats: 18_000,
    image: '/tutorial/item-wagon-wheel.webp',
    inspect: 'One spoke on that wagon wheel’s a hair wobbly—want to ask for a 10% discount?',
  },
  {
    id: 'ox',
    name: 'Ox',
    sats: 95_000,
    image: '/tutorial/item-ox.webp',
    inspect: 'This ox looks mildly insulted, but he’ll pull—want to haggle 10% off anyway?',
  },
  {
    id: 'bullets',
    name: 'Bullets',
    sats: 12_000,
    image: '/tutorial/item-bullets.webp',
    inspect: 'That dented box of bullets has two tarnished rounds—want to ask for 10% off?',
  },
  {
    id: 'food',
    name: 'Food',
    detail: 'hardtack & bacon',
    sats: 8_500,
    image: '/tutorial/item-food.webp',
    inspect: 'Hardtack’s older than the territory, bacon’s fresh—ask for 10% off?',
  },
  {
    id: 'bitcoin',
    name: 'Bitcoin',
    detail: 'via Zelle',
    sats: 100_000,
    image: '/tutorial/item-bitcoin.webp',
    inspect: 'Zelle receipt landed clean—want to haggle 10% off or test a mutual cancel?',
  },
]

export type TraderFrame = 1 | 2 | 3
export type TraderLoop = 'listen' | 'speak'

export const TRADER_LOOPS: TraderLoop[] = ['listen', 'speak']

export const TRADER_LOOP_SRC: Record<TraderLoop, string> = {
  listen: '/tutorial/trader-loop.webp',
  speak: '/tutorial/trader-speaking-loop.webp',
}

export const TUTORIAL_THUMBS_UP_MS = 1500

export const TUTORIAL_PRELOAD = [
  '/tutorial/trader-loop.webp',
  '/tutorial/trader-speaking-loop.webp',
  '/tutorial/trader-frame-1.webp',
  '/tutorial/trader-frame-2.webp',
  '/tutorial/trader-frame-3.webp',
  '/tutorial/art-arrival-firepit.webp',
  '/tutorial/art-mad-escrow-scene.webp',
  '/tutorial/escrow-loop.webp',
  ...TUTORIAL_ITEMS.map((item) => item.image),
]

/** Static Gavin expression for each tutorial chapter. Frame 1 listens, 2 explains, 3 grins. */
export function tutorialTraderFrame(beat: number, released = false): TraderFrame {
  if (beat <= 0 || beat === 2) return 1
  if (beat === 1 || beat === 3) return 2
  if (beat === 4) return released ? 3 : 2
  return 3
}

/** Animated Gavin loop for each tutorial chapter when motion is allowed. */
export function tutorialTraderLoop(beat: number, released = false): TraderLoop {
  if (beat <= 0 || beat === 2) return 'listen'
  if (beat === 1 || beat === 3) return 'speak'
  if (beat === 4) return released ? 'listen' : 'speak'
  return 'listen'
}

/** Chapter 5 release and Chapter 6 arrival get a brief static thumbs-up before the listening loop. */
export function tutorialThumbsUpBeat(beat: number, released = false): boolean {
  return (beat === 4 && released) || beat === 5
}

export function tutorialItemById(id: string | null | undefined): TutorialItem | undefined {
  return TUTORIAL_ITEMS.find((item) => item.id === id)
}

export function tutorialBondSats(priceSats: number): number {
  return Math.round(priceSats * TUTORIAL_BOND_RATIO)
}

export function tutorialDiscountSats(priceSats: number): number {
  return partialPresetDelta(priceSats, 10)
}

export function tutorialNetCostSats(priceSats: number, discounted = false): number {
  return discounted ? priceSats - tutorialDiscountSats(priceSats) : priceSats
}

export function tutorialBondAmountLabel(sats: number, usdPerBtc: number | null): string {
  return formatSatsWithUsd(sats, usdPerBtc, true)
}

export function tutorialItemPriceShortLabel(sats: number, usdPerBtc: number | null): string {
  return formatUsdFromSats(sats, usdPerBtc, true) ?? formatSats(sats)
}

export function tutorialBondReturnLine(itemSats: number, usdPerBtc: number | null): string {
  const bond = tutorialBondAmountLabel(tutorialBondSats(itemSats), usdPerBtc)
  const price = tutorialItemPriceShortLabel(itemSats, usdPerBtc)
  return `Not a fee—you get 100% of your ${bond} bond back the moment you both sign off. You only pay the ${price} item price.`
}

export function tutorialLockReassuranceLine(itemSats: number, usdPerBtc: number | null): string {
  const bond = tutorialItemPriceShortLabel(tutorialBondSats(itemSats), usdPerBtc)
  return `You only pay the item price—your ${bond} bond comes straight back when the deal finishes.`
}

export const TUTORIAL_BOND_WHY =
  'On the open trail there’s no sheriff, no bank, and no middleman to step in and reverse a trade. Without a bond, a crooked buyer could take the goods and walk off, or a crooked seller could send junk and stall forever. Both of us put a refundable bond in the shared firepit lockbox: Buyer puts in Price + Bond, Seller puts in Bond. Cheating then costs more than playing fair. The second both sides sign off honest, both get 100% of their bond right back—so it’s never a fee.'

export const TUTORIAL_BITCOIN_WHY =
  'Paper IOUs bounce, and cards get clawed back three towns later. Bitcoin is gold you can hand across the firepit—nobody can freeze it, charge it back, or skim a 15% toll. Sats are tiny slices of a Bitcoin, so every price still reads in everyday dollars. Lightning lands it at your Lightning Address, an email-style address like you@wallet.com. Cash App turns a $cashtag into cashtag@cash.app.'

export const TUTORIAL_ESCROW_WHY =
  'Mutual Escrow means both keys are needed. This 2-of-2 shared firepit lockbox cannot be opened by Buyer or Seller alone.'

export const TUTORIAL_SHOOTOUT_WHY =
  'If someone truly refuses to cooperate, the clock runs out and the lockbox forfeits to the trail fund—a mutually agreed neutral third party like the ₿Fire protocol maintainers or OpenSats, with no dog in the fight. Stalling hurts the bad actor too, so honest deals stay the smart move.'

export const TUTORIAL_HAGGLE_WHY =
  'A two-way partial refund lets both sides adjust the price and split cleanly if goods arrive less than perfect. Both bonds still return 100%.'

export const TUTORIAL_BEATS = [
  {
    id: 'log',
    title: 'Take a seat by the fire',
    line: 'Long road, traveler. I’m Gavin—camp leader here. Warm your hands. Out on the open trail there’s no sheriff, no bank, and no middleman to undo a bad deal—just strangers with goods, and the need to deal fair.',
  },
  {
    id: 'gold',
    title: 'Gold that works on the Internet',
    line: 'So we keep a trail code. Both sides put a little skin in the game, so playing fair always pays better than cheating—and you get every bit of it back. Easier to show you than tell you.',
  },
  {
    id: 'pick',
    title: 'Pick your practice trade',
    line: 'Best way to learn is to run a trade together. I’ll play the Seller, you’re the Buyer—pick what you want off the wagon.',
  },
  {
    id: 'escrow',
    title: 'No Sheriff. No Standoff.',
    line: '',
  },
  {
    id: 'swap',
    title: 'Run the trade',
    line: '',
  },
  {
    id: 'trail',
    title: 'Hit the trail',
    line: 'That’s the whole trail code. No accounts, no middleman, no sheriff—just two honest travelers by the fire. Play straight, and every sat of your bond rides home.',
  },
] as const

export function escrowBeatLine(itemName: string): string {
  return `Here’s the hitch: pay first and I could ride off; hand over the ${itemName.toLowerCase()} first and you could vanish. Nobody wants a shootout. So as Buyer and Seller we both drop a refundable bond into the shared firepit lockbox—you lock price plus bond, I match the bond. Neither of us can open it alone. Stall for keeps and it forfeits to the trail fund.`
}

export const SWAP_LOCK_LINE = 'Locked. Nobody’s riding off now. Both bonds sit tight until we both sign off.'
export const SWAP_RELEASE_LINE =
  'Clink! I get paid, your bond rides straight back to your Lightning Address, and somehow nobody got dysentery.'
export const SWAP_DISCOUNT_LINE =
  'A 10% trail discount splits the lockbox cleanly: both bonds still ride home safe, you keep the difference, and nobody needs a sheriff.'
export const SWAP_CANCEL_LINE =
  'Mutual cancel. Both bonds ride home safe. Nobody got robbed, and nobody had to draw.'
export const SWAP_LOWBALL_DECLINE_LINE =
  'Whoa there, partner—30% off? Not a chance. Neither of us can force a split alone; I have to sign off on it too. Try a fair 10% offer, pay full price, or we can call it off.'
export const SWAP_HAGGLE_REVIEW_LINE =
  'Hmm… alright, you drive a hard bargain. Let me check the split—I don’t sign off unless my bond rides home whole.'
export const SWAP_COSIGN_LINE =
  'Fair enough—I’ll sign my half. Both signatures are in; confirm you received the goods to release the lockbox.'

/** v0.3 chapter lines. Same campfire voice. Shown only when the v0.3 trades switch is on. */
export const V03_REVIEW_LINE =
  'Before any sat moves, look the terms over by the fire. Tap Review my offer. You’ll see what you put in, the price, and your deposit. Sending an offer costs nothing.'
export const V03_OFFER_SENT_LINE =
  'Your offer is with me now. I’ll tap Accept the offer or Decline. Nothing is owed yet, and neither of us has to sit staring at the other phone—except when we lock.'
export const V03_LOCK_LINE =
  'This is the one step that needs both of us at the fire together. Both sides lock at the same moment. If one side cannot, nothing is taken. Keep BFire open till the lockbox clicks.'
export const V03_RELAY_LINE =
  'Watch the connection light—the ring of message servers. Dots fill as the relays confirm, then a tick says it went out. If I’m slow to answer, the trail can say Still waiting for the other person. Your money stays put.'
export const V03_SAVE_COPY_LINE =
  'Lock’s in. Tap Save a copy, traveler. If this device wanders off, Copies and restore can Find my trades online. Keep BFire open, then tap Finish restore.'
export const V03_ADD_FUNDS_LINE =
  'Shipping can raise the price. From the deposit, I can move at most half the first deposit, and a quarter of the new price must stay as deposit. Past that, tap I need something changed, Ask for a different price, then The buyer adds money—only if both our apps can do it. You tap Add after we both agree.'
export const V03_PAY_LINE =
  'You’ve got the goods in hand. Look them over. When they sit right, tap It is good, pay the seller. Your bond rides home, and I get paid.'
export const V03_RELEASE_LINE =
  'Clink! I get paid, your bond rides straight back, and somehow nobody got dysentery. Withdraw those sats to your Lightning Address before you leave the fire.'
export const V03_TRAIL_LINE =
  'That’s the whole trail code. No accounts, no middleman, no sheriff—just two honest travelers by the fire. Play straight, save a copy, turn on Trade notifications if you want a nudge, and every sat of your bond rides home.'
