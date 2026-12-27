export interface DocEntry {
  slug: string
  path: string
  title: string
  navLabel: string
  section: string
  summary: string
  keywords: string[]
}

export const DOC_SECTIONS = [
  'Start here',
  'Trade',
  'Protocol',
  'Help',
] as const

export const DOC_ENTRIES: DocEntry[] = [
  {
    slug: '',
    path: '/docs',
    title: 'Overview & Getting Started',
    navLabel: 'Overview',
    section: 'Start here',
    summary: 'What ₿Fire is, how zero-server trades work, and where to go next.',
    keywords: ['getting started', 'overview', 'bondfire', 'zero-server', 'zero-arbiter', 'practice', 'live'],
  },
  {
    slug: 'live',
    path: '/docs/live',
    title: 'Live Mainnet Trades: What to Expect',
    navLabel: 'Live trades',
    section: 'Start here',
    summary: 'Bond math, realistic timing, withdraw-now, Lightning Address payouts, solver limits, and recovery.',
    keywords: [
      'live',
      'mainnet',
      'timing',
      'withdraw',
      'beta-solver',
      'strike',
      'partial fill',
      'partial payout',
      'vtxo',
      'recovery key',
      'bfire@ambosspay.com',
      'solverLimits',
      'coinLife',
    ],
  },
  {
    slug: 'lightning',
    path: '/docs/lightning',
    title: 'Lightning Addresses & Payouts',
    navLabel: 'Lightning',
    section: 'Trade',
    summary: 'lud16 addresses, BOLT11 invoices, Cash App, payout compatibility, and withdraw-now.',
    keywords: ['lightning', 'lud16', 'bolt11', 'cash app', 'cashtag', 'payout', 'strike', 'invoice', 'withdraw', 'payoutSweep'],
  },
  {
    slug: 'listings',
    path: '/docs/listings',
    title: 'Creating Listings & Media',
    navLabel: 'Listings',
    section: 'Trade',
    summary: 'Price in sats, Blossom photos, shipping regions, meetup radius, and what3words.',
    keywords: ['listing', 'sell', 'blossom', 'photos', 'shipping', 'meetup', 'what3words', 'price', 'sats'],
  },
  {
    slug: 'trading',
    path: '/docs/trading',
    title: 'Buying, Negotiating & Settling',
    navLabel: 'Trading',
    section: 'Trade',
    summary: 'Buy a listing, lock the 2-of-2 deposit, negotiate a discount, cancel, and attach proofs.',
    keywords: ['buy', 'escrow', 'bond', 'discount', 'partial refund', 'cancel', 'forfeit', 'proof', 'receipt', 'bfire@ambosspay.com', 'opensats', 'Open in Maps'],
  },
  {
    slug: 'proofs',
    path: '/docs/proofs',
    title: 'Proofs & Verification',
    navLabel: 'Proofs',
    section: 'Trade',
    summary: 'User-level delivery proofs and cryptographic Arkade / Nostr settlement verification.',
    keywords: [
      'proof',
      'verifyLive',
      'txid',
      'VTXO',
      'what3words',
      'Open in Maps',
      'Blossom',
      'NIP-17',
      'NIP-44',
      'receipt',
      'forfeit',
    ],
  },
  {
    slug: 'nostr',
    path: '/docs/nostr',
    title: 'Nostr Keys, Trade Keys & NIPs',
    navLabel: 'Nostr',
    section: 'Protocol',
    summary: 'Identity keys, per-trade keys, and the NIPs this app actually uses.',
    keywords: ['nostr', 'nip-07', 'nip-46', 'nip-99', 'nip-17', 'nip-44', 'keys', 'nsec', 'trade key'],
  },
  {
    slug: 'arkade',
    path: '/docs/arkade',
    title: 'Arkade Escrow, Settlement & Limitations',
    navLabel: 'Arkade',
    section: 'Protocol',
    summary: '2-of-2 MAD VTXO leaves, atomic funding, Lightning wrapping, keys, and live guardrails.',
    keywords: [
      'arkade',
      'escrow',
      'mad',
      'vtxo',
      'tapleaf',
      'mutinynet',
      'forfeit',
      'limitations',
      'solverLimits',
      'coinLife',
      'payoutSweep',
      'recoveryStore',
      'verifyLive',
      'trade.fund_psbt',
    ],
  },
  {
    slug: 'mcp',
    path: '/docs/mcp',
    title: 'Agentic Trading & MCP Specification',
    navLabel: 'MCP',
    section: 'Protocol',
    summary: 'Implementation-ready MCP tools, envelope types, and safety gates mapped to src/protocol and src/ark.',
    keywords: ['mcp', 'agent', 'tools', 'agentic', 'schema', 'automation', 'trade.fund_psbt', 'trade.fund_finalize'],
  },
  {
    slug: 'faq',
    path: '/docs/faq',
    title: 'FAQs',
    navLabel: 'FAQ',
    section: 'Help',
    summary: 'Double lock, bond return, withdraw-now, Strike payouts, trail fund, ghosting, Cash App, privacy, and keys.',
    keywords: ['faq', 'bond', 'ghost', 'privacy', 'cash app', 'forfeit', 'trail fund', 'bfire@ambosspay.com', 'withdraw', 'strike'],
  },
]

export const DOC_SLUGS = DOC_ENTRIES.filter((entry) => entry.slug).map((entry) => entry.slug)

export function docBySlug(slug: string | undefined): DocEntry | undefined {
  const key = (slug ?? '').trim()
  return DOC_ENTRIES.find((entry) => entry.slug === key)
}

export function docsMatching(query: string): DocEntry[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return DOC_ENTRIES
  return DOC_ENTRIES.filter((entry) => {
    const haystack = [entry.title, entry.navLabel, entry.section, entry.summary, ...entry.keywords]
      .join(' ')
      .toLowerCase()
    return haystack.includes(needle)
  })
}

export function groupedDocs(entries: DocEntry[] = DOC_ENTRIES): Array<{ section: string; items: DocEntry[] }> {
  return DOC_SECTIONS.map((section) => ({
    section,
    items: entries.filter((entry) => entry.section === section),
  })).filter((group) => group.items.length > 0)
}
