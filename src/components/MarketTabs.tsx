import type { ReactNode } from 'react'
import { NavLink } from 'react-router-dom'

export function MarketTabs({ children }: { children?: ReactNode }) {
  return (
    <div className="market-tabs">
      <nav aria-label="What to buy">
        <NavLink to="/listings">Goods</NavLink>
        <NavLink to="/btc">Bitcoin</NavLink>
      </nav>
      {children ? <div className="market-tabs-tools">{children}</div> : null}
    </div>
  )
}
