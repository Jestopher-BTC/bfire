import { ARKADE_NETWORK, networkLabelFor } from '../protocol/constants'

export interface ModeCopy {
  kind: 'practice' | 'live'
  label: string
  short: string
  detail: string
  switchLabel: string
}

export function modeCopy(sandbox: boolean): ModeCopy {
  const network = networkLabelFor()
  if (sandbox) {
    return {
      kind: 'practice',
      label: 'Practice mode',
      short: 'Practice · simulated payments · no real sats',
      detail:
        'Practice mode keeps trades on this phone with simulated Lightning payments. No real sats move, and the Arkade wallet stays closed. Listings still publish to real Nostr relays.',
      switchLabel: 'Switch to Live',
    }
  }
  return {
    kind: 'live',
    label: 'Live mode',
    short: `Live · ${network} Arkade wallet · Lightning still simulated`,
    detail:
      ARKADE_NETWORK === 'bitcoin'
        ? 'Live mode opens a real Arkade wallet on Bitcoin mainnet. You can receive to the Arkade or boarding address, send sats, and fund a MAD escrow, then read its live balance. Live trades sync across devices with private Nostr messages. Lightning swaps and two-device escrow settlement are still follow-up work.'
        : 'Live mode opens a real Arkade wallet on Mutinynet. You can receive to the Arkade or boarding address, send sats, and fund a MAD escrow, then read its live balance. Live trades sync across devices with private Nostr messages. Lightning swaps and two-device escrow settlement are still follow-up work. Mutinynet sats are not Bitcoin mainnet.',
    switchLabel: 'Switch to Practice',
  }
}
