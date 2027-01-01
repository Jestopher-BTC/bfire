import { lazy, Suspense, useSyncExternalStore, type ReactNode } from 'react'
import { useAppState } from '../../state/AppState'
import { subscribeV03FeeWallet, v03FeeWalletMarked } from '../../lib/v03FeeWallet'
import { subscribeV03OpenTrades, v03OpenTradesMarked } from '../../lib/v03OpenTrades'
import { subscribeV03Trades, v03TradesEnabled } from '../../lib/v03Trades'
import type { Listing } from '../../types'

const ItemOffer = lazy(() => import('./ItemOffer').then((mod) => ({ default: mod.V03ItemOffer })))
const ListingOffers = lazy(() => import('./ListingOffers').then((mod) => ({ default: mod.V03ListingOffers })))
const TradesList = lazy(() => import('./TradesList').then((mod) => ({ default: mod.V03TradesList })))

function useV03On(): boolean {
  return useSyncExternalStore(subscribeV03Trades, v03TradesEnabled, () => false)
}

function useV03Visible(): boolean {
  const { session } = useAppState()
  const user = session?.pubkey ?? ''
  const on = useV03On()
  const open = useSyncExternalStore(subscribeV03OpenTrades, () => v03OpenTradesMarked(user), () => false)
  const fees = useSyncExternalStore(subscribeV03FeeWallet, () => v03FeeWalletMarked(user), () => false)
  return on || open || fees
}

export function LazyV03ItemOffer({ listing, fallback }: { listing: Listing; fallback: ReactNode }) {
  if (!useV03On()) return fallback
  return (
    <Suspense fallback={fallback}>
      <ItemOffer listing={listing} fallback={fallback} />
    </Suspense>
  )
}

export function LazyV03ListingOffers({ listing }: { listing: Listing }) {
  if (!useV03Visible()) return null
  return (
    <Suspense fallback={null}>
      <ListingOffers listing={listing} />
    </Suspense>
  )
}

export function LazyV03TradesList() {
  if (!useV03Visible()) return null
  return (
    <Suspense fallback={null}>
      <TradesList />
    </Suspense>
  )
}
