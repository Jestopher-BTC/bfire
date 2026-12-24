export interface ModeCopy {
  kind: 'practice' | 'live'
  label: string
  short: string
  detail: string
  switchLabel: string
}

export function modeCopy(sandbox: boolean): ModeCopy {
  if (sandbox) {
    return {
      kind: 'practice',
      label: 'Practice mode',
      short: 'Practice · simulated payments · no real sats',
      detail:
        'Practice mode keeps trades on this phone with simulated Lightning payments. No real sats move. Listings still publish to real Nostr relays.',
      switchLabel: 'Switch to Live',
    }
  }
  return {
    kind: 'live',
    label: 'Live Nostr mode',
    short: 'Live Nostr · Mutinynet · Lightning still simulated',
    detail:
      'Live mode uses real Nostr relays for listings and messages. Arkade settlement is Mutinynet, not Bitcoin mainnet. Lightning boarding in this build is still simulated, so this is not a real-money mainnet wallet.',
    switchLabel: 'Switch to Practice',
  }
}
