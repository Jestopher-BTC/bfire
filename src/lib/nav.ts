export const APP_NAV = [
  { to: '/about', label: 'About' },
  { to: '/', label: 'Listings', end: true },
  { to: '/btc', label: 'Buy/Sell BTC' },
  { to: '/trades', label: 'Your Trades' },
  { to: '/settings', label: 'Settings' },
] as const

export function viewTitleForPath(pathname: string): string {
  if (pathname === '/about') return 'About'
  if (pathname === '/' || pathname === '/listings') return 'Listings'
  if (pathname.startsWith('/sell')) return 'Sell an item'
  if (pathname === '/btc') return 'Buy/Sell BTC'
  if (pathname.startsWith('/btc/')) return 'Post BTC offer'
  if (pathname === '/trades') return 'Your Trades'
  if (pathname.startsWith('/trades/')) return 'Trade'
  if (pathname.startsWith('/item/')) return 'Offer details'
  if (pathname.startsWith('/settings')) return 'Settings'
  if (pathname.startsWith('/payout') || pathname.startsWith('/wallet')) return 'Payout'
  if (pathname.startsWith('/welcome')) return 'Welcome'
  return 'BFire'
}

export function sellActionForPath(pathname: string): { to: string; label: string } {
  if (pathname === '/btc' || pathname.startsWith('/btc/')) return { to: '/btc/new', label: '+ Offer' }
  return { to: '/sell', label: '+ Sell' }
}
