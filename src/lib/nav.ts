export type TabId = 'market' | 'trades' | 'wallet' | 'you'

export const APP_TABS: { id: TabId; to: string; label: string }[] = [
  { id: 'market', to: '/listings', label: 'Market' },
  { id: 'trades', to: '/trades', label: 'Trades' },
  { id: 'wallet', to: '/wallet', label: 'Wallet' },
  { id: 'you', to: '/settings', label: 'You' },
]

const TAB_PATHS: [string, TabId][] = [
  ['/listings', 'market'],
  ['/item', 'market'],
  ['/l', 'market'],
  ['/btc', 'market'],
  ['/sell', 'market'],
  ['/trades', 'trades'],
  ['/v03', 'trades'],
  ['/wallet', 'wallet'],
  ['/settings', 'you'],
  ['/about', 'you'],
  ['/docs', 'you'],
]

const under = (pathname: string, base: string) => pathname === base || pathname.startsWith(`${base}/`)

export function tabForPath(pathname: string): TabId | null {
  return TAB_PATHS.find(([base]) => under(pathname, base))?.[1] ?? null
}

/** Pages one level below a tab get a Back link to it. */
export function backLinkForPath(pathname: string): { to: string; label: string } | null {
  if (pathname === '/btc/new') return { to: '/btc', label: 'Bitcoin offers' }
  if (under(pathname, '/item') || under(pathname, '/l') || pathname === '/sell') return { to: '/listings', label: 'Market' }
  if (pathname.startsWith('/trades/') || pathname.startsWith('/v03/')) return { to: '/trades', label: 'Trades' }
  if (pathname.startsWith('/docs/')) return { to: '/docs', label: 'Docs' }
  if (pathname === '/settings/logs' || pathname === '/about' || pathname === '/docs') return { to: '/settings', label: 'You' }
  return null
}

export function isPublicBrowsePath(pathname: string): boolean {
  if (
    pathname === '/' ||
    pathname === '/listings' ||
    pathname === '/about' ||
    pathname === '/docs' ||
    pathname === '/tutorial' ||
    pathname === '/practice' ||
    pathname === '/btc'
  ) {
    return true
  }
  return pathname.startsWith('/item/') || pathname.startsWith('/l/') || pathname.startsWith('/docs/')
}

/** Practice trades are pretend and stay on this device, so they need no account. */
export function isPracticePath(pathname: string): boolean {
  return pathname === '/trades' || pathname.startsWith('/trades/')
}

export function viewTitleForPath(pathname: string): string {
  if (pathname === '/') return 'Arrival'
  if (pathname === '/about') return 'About'
  if (pathname === '/docs' || pathname.startsWith('/docs/')) return 'Docs'
  if (pathname === '/listings') return 'Market'
  if (pathname === '/tutorial') return 'Tutorial'
  if (pathname === '/practice') return 'Practice'
  if (pathname.startsWith('/sell')) return 'Sell an item'
  if (pathname === '/btc') return 'Bitcoin offers'
  if (pathname.startsWith('/btc/')) return 'Post BTC offer'
  if (pathname === '/trades') return 'Trades'
  if (pathname.startsWith('/trades/') || pathname.startsWith('/v03/')) return 'Trade'
  if (pathname.startsWith('/item/') || pathname.startsWith('/l/')) return 'Offer details'
  if (pathname.startsWith('/settings/logs')) return 'Logs'
  if (pathname.startsWith('/settings')) return 'You'
  if (pathname.startsWith('/payout') || pathname.startsWith('/wallet')) return 'Wallet'
  if (pathname.startsWith('/welcome')) return 'Welcome'
  return '₿Fire'
}

export function sellActionForPath(pathname: string): { to: string; label: string } {
  if (pathname === '/btc' || pathname.startsWith('/btc/')) return { to: '/btc/new', label: 'Post offer' }
  return { to: '/sell', label: 'Sell' }
}

/** Marketing pages keep the stripped landing header for first-time visitors. */
export function isMarketingPath(pathname: string): boolean {
  return pathname === '/' || pathname === '/tutorial' || pathname === '/practice'
}

export function hasLiveAccount(session: { pubkey?: string } | null | undefined): boolean {
  return Boolean(session?.pubkey)
}

/** Signed-in users, and anyone already inside the app, get Market / Trades / Wallet / You / Sell. */
export function usesAppNav(pathname: string, signedIn: boolean): boolean {
  return signedIn || !isMarketingPath(pathname)
}

export function brandHomePath(pathname: string, signedIn: boolean): string {
  return usesAppNav(pathname, signedIn) ? '/listings' : '/'
}

/** Returning users who open `/` or the PWA should land on Market. */
export function shouldSendHomeToMarket(pathname: string, signedIn: boolean): boolean {
  return signedIn && pathname === '/'
}
