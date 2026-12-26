import { describe, expect, it } from 'vitest'
import { OPERATOR_URL, networks } from '@arkade-os/sdk'
import {
  addressHrpFor,
  addressPrefixFor,
  defaultForfeitForNetwork,
  minSendAmountFor,
  operatorUrlFor,
  parseArkadeNetwork,
} from '../src/protocol/constants'

describe('Arkade network mapping', () => {
  it('defaults unknown values to bitcoin mainnet and keeps mutinynet optional', () => {
    expect(parseArkadeNetwork(undefined)).toBe('bitcoin')
    expect(parseArkadeNetwork('')).toBe('bitcoin')
    expect(parseArkadeNetwork('signet')).toBe('bitcoin')
    expect(parseArkadeNetwork('bitcoin')).toBe('bitcoin')
    expect(parseArkadeNetwork('mutinynet')).toBe('mutinynet')
  })

  it('maps mutinynet operator, prefix, and minimum send amount', () => {
    expect(operatorUrlFor('mutinynet')).toBe(OPERATOR_URL.mutinynet)
    expect(operatorUrlFor('mutinynet')).toBe('https://mutinynet.arkade.sh')
    expect(addressHrpFor('mutinynet')).toBe(networks.mutinynet.hrp)
    expect(addressPrefixFor('mutinynet')).toBe('tark1')
    expect(minSendAmountFor('mutinynet')).toBe(1)
  })

  it('maps bitcoin operator, prefix, and minimum send amount', () => {
    expect(operatorUrlFor('bitcoin')).toBe(OPERATOR_URL.bitcoin)
    expect(operatorUrlFor('bitcoin')).toBe('https://arkade.computer')
    expect(addressHrpFor('bitcoin')).toBe(networks.bitcoin.hrp)
    expect(addressPrefixFor('bitcoin')).toBe('ark1')
    expect(minSendAmountFor('bitcoin')).toBe(330)
  })

  it('defaults forfeit to the Mutinynet faucet on mutinynet and ₿Fire Protocol Maintainers on mainnet', () => {
    expect(defaultForfeitForNetwork('mutinynet')).toBe('refund@lnurl.mutinynet.com')
    expect(defaultForfeitForNetwork('bitcoin')).toBe('bfire@ambosspay.com')
  })
})
