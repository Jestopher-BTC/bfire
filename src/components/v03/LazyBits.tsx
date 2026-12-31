import { lazy, Suspense, useSyncExternalStore, type ReactNode } from 'react'
import { subscribeV03Trades, v03TradesOn } from '../../lib/v03Trades'
import type { Listing } from '../../types'

const ItemOffer = lazy(() => import('./ItemOffer').then((mod) => ({ default: mod.V03ItemOffer })))
const ListingOffers = lazy(() => import('./ListingOffers').then((mod) => ({ default: mod.V03ListingOffers })))
const TradesList = lazy(() => import('./TradesList').then((mod) => ({ default: mod.V03TradesList })))
const SwitchSetting = lazy(() => import('./SwitchSetting').then((mod) => ({ default: mod.V03SwitchSetting })))

function useV03On(): boolean {
  return useSyncExternalStore(subscribeV03Trades, v03TradesOn, () => false)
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
  if (!useV03On()) return null
  return (
    <Suspense fallback={null}>
      <ListingOffers listing={listing} />
    </Suspense>
  )
}

export function LazyV03TradesList() {
  if (!useV03On()) return null
  return (
    <Suspense fallback={null}>
      <TradesList />
    </Suspense>
  )
}

export function LazyV03SwitchSetting() {
  return (
    <Suspense fallback={null}>
      <SwitchSetting />
    </Suspense>
  )
}
