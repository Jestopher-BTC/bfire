/** The case table that combines the operator and Bitcoin. */
import { describe, expect, it } from 'vitest'
import { PLACE_TABLE, placeFromSources, type BitcoinAnswer, type OperatorAnswer } from '../../src/state/v03/place'

const OPERATORS: OperatorAnswer[] = ['unspent', 'spent', 'unrolled', 'none']
const BITCOINS: BitcoinAnswer[] = ['nothing', 'unconfirmed', 'confirmed', 'spent', 'none']

describe('status sources', () => {
  it.each(OPERATORS.flatMap((operator) => BITCOINS.map((bitcoin) => [operator, bitcoin] as const)))(
    'operator %s and Bitcoin %s',
    (operator, bitcoin) => {
      expect(placeFromSources('open', operator, bitcoin)).toBe(PLACE_TABLE[operator][bitcoin])
    },
  )

  it('a finished result this device saw stays finished in every cell', () => {
    for (const operator of OPERATORS) {
      for (const bitcoin of BITCOINS) expect(placeFromSources('spent', operator, bitcoin)).toBe('spent')
    }
  })

  it('an explorer fault leaves an unspent output locked, and a missing operator keeps the saved place', () => {
    expect(PLACE_TABLE.unspent.none).toBe('locked')
    expect(PLACE_TABLE.none.nothing).toBe('keep')
    expect(PLACE_TABLE.none.none).toBe('keep')
    expect(PLACE_TABLE.spent.confirmed).toBe('spent')
    expect(PLACE_TABLE.unspent.confirmed).toBe('published')
  })
})
