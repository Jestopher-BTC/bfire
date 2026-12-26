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
    inspect: 'Dry powder, honest count—unless you want to test a 10% trail discount?',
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
    inspect: 'Zelle receipt landed clean—want to try a 10% adjustment or mutual cancel?',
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

/** Static Trail Trader expression for each tutorial beat. Frame 1 listens, 2 explains, 3 grins. */
export function tutorialTraderFrame(beat: number, released = false): TraderFrame {
  if (beat <= 0 || beat === 2) return 1
  if (beat === 1 || beat === 3) return 2
  if (beat === 4) return released ? 3 : 2
  return 3
}

/** Animated Trail Trader loop for each tutorial beat when motion is allowed. */
export function tutorialTraderLoop(beat: number, released = false): TraderLoop {
  if (beat <= 0 || beat === 2) return 'listen'
  if (beat === 1 || beat === 3) return 'speak'
  if (beat === 4) return released ? 'listen' : 'speak'
  return 'listen'
}

/** Beat 5 release and Beat 6 arrival get a brief static thumbs-up before the listening loop. */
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
  'Because there’s no sheriff, your bond is your skin in the game—if either side tries to walk away or lie about delivery, they burn their own bond too.'

export const TUTORIAL_BEATS = [
  {
    id: 'log',
    title: 'Take a seat by the fire',
    line: 'Long road, traveler. Warm your hands. Out here on the open Internet, there’s no sheriff, no bank, and no customer-support desk—just strangers with things to trade.',
  },
  {
    id: 'gold',
    title: 'Gold that works on the Internet',
    line: 'Paper IOUs bounce. Credit cards get clawed back three towns later. Bitcoin is gold you can hand straight across the firepit—and Lightning moves it faster than a telegraph, straight to your Lightning Address.',
  },
  {
    id: 'pick',
    title: 'Pick your practice trade',
    line: 'Best way to learn is to run one. What’ll it be?',
  },
  {
    id: 'escrow',
    title: 'No Sheriff. No Standoff.',
    line: '',
  },
  {
    id: 'swap',
    title: 'Run the swap',
    line: '',
  },
  {
    id: 'trail',
    title: 'Hit the trail',
    line: 'That’s the whole protocol. No accounts, no middleman, no sheriff.',
  },
] as const

export function escrowBeatLine(itemName: string): string {
  return `Here’s the hitch: if you toss your gold across first, I could ride off into the canyon. If I hand over the ${itemName} first, you could vanish without paying. Nobody wants a shootout. So we both drop a refundable deposit into the firepit lockbox: you lock the price plus a deposit, and I match your deposit. Neither of us can open it alone—and if either side tries to cheat, the whole pot burns to the trail fund. Pulling a fast one only hurts yourself.`
}

export const SWAP_LOCK_LINE = 'Locked. Nobody’s riding off now.'
export const SWAP_RELEASE_LINE =
  'Clink! I get paid, your deposit rides straight back to your Lightning Address, and somehow nobody got dysentery.'
export const SWAP_DISCOUNT_LINE =
  'A 10% trail discount is a two-way partial refund: both deposits still come home, you get the difference back, and nobody needs a sheriff.'
export const SWAP_CANCEL_LINE =
  'Mutual cancel. Both deposits walk home safe. Nobody got robbed, and nobody had to draw.'
