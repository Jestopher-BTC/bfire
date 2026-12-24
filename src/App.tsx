import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AppStateProvider } from './state/AppState'
import { Shell } from './components/Shell'
import { MarketPage } from './pages/Market'
import { ItemPage } from './pages/Item'
import { SellPage } from './pages/Sell'
import { SandboxPage } from './pages/Sandbox'
import { WalletPage } from './pages/Wallet'
import { AboutPage } from './pages/About'

export default function App() {
  return (
    <AppStateProvider>
      <BrowserRouter>
        <Routes>
          <Route element={<Shell />}>
            <Route path="/" element={<MarketPage />} />
            <Route path="/item/:id" element={<ItemPage />} />
            <Route path="/sell" element={<SellPage />} />
            <Route path="/sandbox" element={<SandboxPage />} />
            <Route path="/wallet" element={<WalletPage />} />
            <Route path="/about" element={<AboutPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </AppStateProvider>
  )
}
