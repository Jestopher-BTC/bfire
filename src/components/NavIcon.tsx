import type { TabId } from '../lib/nav'

const PATHS: Record<TabId | 'back', string> = {
  market: 'M4 10v10h16V10M3 10l2-6h14l2 6a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0z',
  trades: 'M4 8h15l-4-4M20 16H5l4 4',
  wallet: 'M4 6h15v14H4zM4 6l11-3v3M15 11h6v4h-6z',
  you: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c1-5 4-7 8-7s7 2 8 7',
  back: 'M15 5l-7 7 7 7',
}

export function NavIcon({ name }: { name: TabId | 'back' }) {
  return (
    <svg className="nav-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  )
}
