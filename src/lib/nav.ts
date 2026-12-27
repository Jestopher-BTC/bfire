export const APP_NAV = [
  { to: '/about', label: 'About' },
  { to: '/docs', label: 'Docs' },
  { to: '/listings', label: 'Listings' },
  { to: '/btc', label: 'Buy/Sell BTC' },
  { to: '/trades', label: 'Your Trades' },
  { to: '/wallet', label: 'Wallet' },
  { to: '/settings', label: 'Settings' },
] as const

export function isPublicBrowsePath(pathname: string): boolean {
  if (
    pathname === '/' ||
    pathname === '/listings' ||
    pathname === '/about' ||
    pathname === '/docs' ||
    pathname === '/tutorial' ||
    pathname === '/btc'
  ) {
    return true
  }
  return pathname.startsWith('/item/') || pathname.startsWith('/docs/')
}

/** Practice trades are pretend and stay on this device, so they need no account. */
export function isPracticePath(pathname: string): boolean {
  return pathname === '/trades' || pathname.startsWith('/trades/')
}

export function viewTitleForPath(pathname: string): string {
  if (pathname === '/') return 'Arrival'
  if (pathname === '/about') return 'About'
  if (pathname === '/docs' || pathname.startsWith('/docs/')) return 'Docs'
  if (pathname === '/listings') return 'Listings'
  if (pathname === '/tutorial') return 'Tutorial'
  if (pathname.startsWith('/sell')) return 'Sell an item'
  if (pathname === '/btc') return 'Buy/Sell BTC'
  if (pathname.startsWith('/btc/')) return 'Post BTC offer'
  if (pathname === '/trades') return 'Your Trades'
  if (pathname.startsWith('/trades/')) return 'Trade'
  if (pathname.startsWith('/item/')) return 'Offer details'
  if (pathname.startsWith('/settings/logs')) return 'Logs'
  if (pathname.startsWith('/settings')) return 'Settings'
  if (pathname.startsWith('/payout') || pathname.startsWith('/wallet')) return 'Wallet'
  if (pathname.startsWith('/welcome')) return 'Welcome'
  return '₿Fire'
}

export function sellActionForPath(pathname: string): { to: string; label: string } {
  if (pathname === '/btc' || pathname.startsWith('/btc/')) return { to: '/btc/new', label: '+ Offer' }
  return { to: '/sell', label: '+ Sell' }
}
