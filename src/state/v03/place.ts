/**
 * Where the funds are. The operator is the source for everything inside Arkade.
 * Bitcoin is the source only for the newest output, and only once that output is actually there.
 * A result this device already saw stays final.
 */

export type OperatorAnswer = 'unspent' | 'spent' | 'unrolled' | 'none'
export type BitcoinAnswer = 'nothing' | 'unconfirmed' | 'confirmed' | 'spent' | 'none'
export type SeenPlace = 'open' | 'spent' | 'none'
export type PlaceAnswer = 'locked' | 'published' | 'spent' | 'keep'

/**
 * Every cell of the two sources.
 * Rows: operator unspent, spent, unrolled, no answer.
 * Columns: Bitcoin nothing, unconfirmed, confirmed, spent, no answer.
 */
export const PLACE_TABLE: Record<OperatorAnswer, Record<BitcoinAnswer, PlaceAnswer>> = {
  unspent: {
    nothing: 'locked',
    unconfirmed: 'published',
    confirmed: 'published',
    spent: 'spent',
    none: 'locked',
  },
  spent: {
    nothing: 'spent',
    unconfirmed: 'spent',
    confirmed: 'spent',
    spent: 'spent',
    none: 'spent',
  },
  unrolled: {
    nothing: 'locked',
    unconfirmed: 'published',
    confirmed: 'published',
    spent: 'spent',
    none: 'published',
  },
  none: {
    nothing: 'keep',
    unconfirmed: 'published',
    confirmed: 'published',
    spent: 'spent',
    none: 'keep',
  },
}

/** The place that follows from the two sources. A finished result this device saw does not change. */
export function placeFromSources(seen: SeenPlace, operator: OperatorAnswer, bitcoin: BitcoinAnswer): PlaceAnswer {
  if (seen === 'spent') return 'spent'
  return PLACE_TABLE[operator][bitcoin]
}

export function seenPlace(kind: string): SeenPlace {
  if (kind === 'settled' || kind === 'expired' || kind === 'unknown' || kind === 'swept') return 'spent'
  if (kind === 'locked' || kind === 'published') return 'open'
  return 'none'
}
