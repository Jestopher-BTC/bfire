import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AppStateProvider } from './state/AppState'
import { Shell } from './components/Shell'
import { MarketPage } from './pages/Market'
import { ItemPage } from './pages/Item'
import { SellPage } from './pages/Sell'
import { TradesPage } from './pages/Trades'
import { TradePage } from './pages/Trade'
import { WalletPage } from './pages/Wallet'
import { SettingsPage } from './pages/Settings'
import { AboutPage } from './pages/About'
import { WelcomePage } from './pages/Welcome'
import { BtcMarketPage } from './pages/BtcMarket'
import { BtcOfferPage } from './pages/BtcOffer'

export default function App() {
  return (
    <AppStateProvider>
      <BrowserRouter>
        <Routes>
          <Route element={<Shell />}>
            <Route path="/" element={<MarketPage />} />
            <Route path="/listings" element={<MarketPage />} />
            <Route path="/item/:id" element={<ItemPage />} />
            <Route path="/sell" element={<SellPage />} />
            <Route path="/btc" element={<BtcMarketPage />} />
            <Route path="/btc/new" element={<BtcOfferPage />} />
            <Route path="/trades" element={<TradesPage />} />
            <Route path="/trades/:id" element={<TradePage />} />
            <Route path="/sandbox" element={<Navigate to="/trades?demo=1" replace />} />
            <Route path="/wallet" element={<Navigate to="/payout" replace />} />
            <Route path="/payout" element={<WalletPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/about" element={<AboutPage />} />
            <Route path="/welcome" element={<WelcomePage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </AppStateProvider>
  )
}
