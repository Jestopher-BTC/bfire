import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AppStateProvider } from './state/AppState'
import { ActionFeedbackProvider } from './state/ActionFeedback'
import { BtcPriceProvider } from './state/BtcPrice'
import { Shell } from './components/Shell'
import { MarketPage } from './pages/Market'
import { ItemPage } from './pages/Item'
import { SellPage } from './pages/Sell'
import { TradesPage } from './pages/Trades'
import { TradePage } from './pages/Trade'
import { WalletPage } from './pages/Wallet'
import { SettingsPage } from './pages/Settings'
import { LogsPage } from './pages/Logs'
import { AboutPage } from './pages/About'
import { WelcomePage } from './pages/Welcome'
import { BtcMarketPage } from './pages/BtcMarket'
import { BtcOfferPage } from './pages/BtcOffer'
import { ArrivalPage } from './pages/Arrival'
import { TutorialPage } from './pages/Tutorial'
import { PracticePage } from './pages/Practice'
import { DocsPage } from './pages/Docs'
import { TradeScreenSkeleton } from './components/ListingSkeletons'

const V03TradePage = lazy(() => import('./pages/V03Trade').then((mod) => ({ default: mod.V03TradePage })))

export default function App() {
  return (
    <AppStateProvider>
      <ActionFeedbackProvider>
      <BtcPriceProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<Shell />}>
              <Route path="/" element={<ArrivalPage />} />
              <Route path="/listings" element={<MarketPage />} />
              <Route path="/tutorial" element={<TutorialPage />} />
              <Route path="/practice" element={<PracticePage />} />
              <Route path="/item/:id" element={<ItemPage />} />
              <Route path="/l/:pubkey/:dTag" element={<ItemPage />} />
              <Route path="/sell" element={<SellPage />} />
              <Route path="/btc" element={<BtcMarketPage />} />
              <Route path="/btc/new" element={<BtcOfferPage />} />
              <Route path="/trades" element={<TradesPage />} />
              <Route path="/trades/:id" element={<TradePage />} />
              <Route path="/v03/:id" element={<Suspense fallback={<TradeScreenSkeleton label="Opening v0.3 trades…" />}><V03TradePage /></Suspense>} />
              <Route path="/sandbox" element={<Navigate to="/trades?demo=1" replace />} />
              <Route path="/wallet" element={<WalletPage />} />
              <Route path="/payout" element={<Navigate to="/wallet" replace />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/settings/logs" element={<LogsPage />} />
              <Route path="/about" element={<AboutPage />} />
              <Route path="/docs" element={<DocsPage />} />
              <Route path="/docs/:slug" element={<DocsPage />} />
              <Route path="/welcome" element={<WelcomePage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </BtcPriceProvider>
      </ActionFeedbackProvider>
    </AppStateProvider>
  )
}
