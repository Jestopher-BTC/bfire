export type TutorialGlossaryId =
  | 'trail-fund'
  | 'refundable-bond'
  | 'lightning-address'
  | 'mutual-escrow'
  | 'shared-firepit-lockbox'

export interface TutorialGlossaryEntry {
  id: TutorialGlossaryId
  term: string
  definition: string
}

export const TUTORIAL_GLOSSARY: Record<TutorialGlossaryId, TutorialGlossaryEntry> = {
  'trail-fund': {
    id: 'trail-fund',
    term: 'trail fund',
    definition:
      'A payment made to a neutral third party agreed upon by both sides—such as the ₿Fire protocol maintainers at bfire@ambosspay.com or OpenSats—where neither party has a vested interest in the recipient, preventing any conflict of interest.',
  },
  'refundable-bond': {
    id: 'refundable-bond',
    term: 'refundable bond',
    definition:
      'A temporary security deposit (not a fee) that both Buyer and Seller lock so cheating costs more than playing fair. It comes 100% back when both sides sign off.',
  },
  'lightning-address': {
    id: 'lightning-address',
    term: 'Lightning Address',
    definition:
      'An email-style address (like you@wallet.com) that receives Bitcoin straight to your wallet when a trade finishes. Cash App $cashtag becomes cashtag@cash.app.',
  },
  'mutual-escrow': {
    id: 'mutual-escrow',
    term: 'Mutual escrow',
    definition:
      'A 2-of-2 lockbox that requires both buyer and seller signatures to open—neither side can take the funds alone.',
  },
  'shared-firepit-lockbox': {
    id: 'shared-firepit-lockbox',
    term: 'shared firepit lockbox',
    definition:
      'A 2-of-2 lockbox that requires both buyer and seller signatures to open—neither side can take the funds alone.',
  },
}

export type TutorialGlossaryPart = string | TutorialGlossaryEntry

export function splitTutorialGlossary(text: string, ids: readonly TutorialGlossaryId[]): TutorialGlossaryPart[] {
  if (!text || ids.length === 0) return text ? [text] : []

  const entries = ids
    .map((id) => TUTORIAL_GLOSSARY[id])
    .sort((left, right) => right.term.length - left.term.length)

  const parts: TutorialGlossaryPart[] = []
  let remaining = text

  while (remaining) {
    let earliest = -1
    let match: TutorialGlossaryEntry | undefined
    for (const entry of entries) {
      const index = remaining.indexOf(entry.term)
      if (index === -1) continue
      if (earliest === -1 || index < earliest) {
        earliest = index
        match = entry
      }
    }
    if (!match || earliest === -1) {
      parts.push(remaining)
      break
    }
    if (earliest > 0) parts.push(remaining.slice(0, earliest))
    parts.push(match)
    remaining = remaining.slice(earliest + match.term.length)
    const used = entries.findIndex((entry) => entry.id === match.id)
    if (used >= 0) entries.splice(used, 1)
  }

  return parts
}

export function glossaryIdsForSpokenLine(beat: number, spoken: string): TutorialGlossaryId[] {
  const ids: TutorialGlossaryId[] = []
  if (beat === 1 && spoken.includes(TUTORIAL_GLOSSARY['lightning-address'].term)) ids.push('lightning-address')
  if (beat === 3) {
    if (spoken.includes(TUTORIAL_GLOSSARY['refundable-bond'].term)) ids.push('refundable-bond')
    if (spoken.includes(TUTORIAL_GLOSSARY['shared-firepit-lockbox'].term)) ids.push('shared-firepit-lockbox')
    if (spoken.includes(TUTORIAL_GLOSSARY['trail-fund'].term)) ids.push('trail-fund')
  }
  return ids
}
