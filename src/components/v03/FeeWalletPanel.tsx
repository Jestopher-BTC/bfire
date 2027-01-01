import { useEffect, useState } from 'react'
import { formatSats } from '../../lib/format'
import { qrDataUrl } from '../../lib/qr'
import { setV03FeeWalletMarked } from '../../lib/v03FeeWallet'
import { TradeConfirmModal } from '../TradeConfirmModal'
import { useV03 } from './runtime'

/** Recommended fee-wallet total. Only confirmed coins can pay miner fees. */
export const FEE_RECOMMENDED_SATS = 20_000
/** How often the fee wallet asks the explorer. The trade screen still loads every 3 seconds. */
export const FEE_WALLET_REFRESH_MS = 30_000

export function FeeWalletPanel() {
  const runtime = useV03()
  const desk = runtime.desk
  const [wallet, setWallet] = useState<{ address: string; balance: number; confirmed: number } | null>(null)
  const [qr, setQr] = useState('')
  const [address, setAddress] = useState('')
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  const openDefense = runtime.restoring || runtime.trades.some(({ record }) => !record.closed && (
    record.place.kind === 'locked' || record.place.kind === 'published'
    || record.attempts.some(({ signedAt, dead }) => signedAt && !dead)
  ))

  useEffect(() => {
    if (!desk) return
    let cancelled = false
    async function load() {
      try {
        const next = await desk!.feeWallet()
        if (cancelled) return
        setWallet(next)
        if (runtime.user) setV03FeeWalletMarked(runtime.user, Boolean(next && next.balance > 0))
        if (next?.address) setQr(await qrDataUrl(next.address))
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : 'The fee wallet could not be read')
      }
    }
    void load()
    const timer = window.setInterval(() => void load(), FEE_WALLET_REFRESH_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [desk, runtime.user])

  if (!desk) return null
  return (
    <article className="panel stack" data-v03-fee-wallet="true">
      <h2>Fee wallet</h2>
      <p>
        Keep {formatSats(FEE_RECOMMENDED_SATS)} or more in total, in three separate payments, because only confirmed coins can pay.
      </p>
      {wallet ? (
        <>
          <p className="muted">Send Bitcoin to this address. This is not the Arkade wallet address.</p>
          {qr ? <img src={qr} alt="Fee wallet address" width={180} height={180} /> : null}
          <p data-v03-fee-address="true">{wallet.address}</p>
          <p>Balance {formatSats(wallet.balance)}. Confirmed {formatSats(wallet.confirmed)}.</p>
        </>
      ) : (
        <p className="muted">This device has no fee wallet.</p>
      )}
      {openDefense ? (
        <p className="notice" data-v03-fee-defense="true">
          A trade is still locked or published. Emptying the fee wallet would remove the defense. Wait until that trade ends.
        </p>
      ) : null}
      <label>
        Send every fee coin to this Bitcoin address
        <input value={address} onChange={(event) => setAddress(event.target.value)} autoComplete="off" />
      </label>
      <button
        type="button"
        className="ghost tap"
        disabled={!wallet || wallet.balance <= 0 || !address.trim() || openDefense}
        onClick={() => setConfirm(true)}
      >
        Empty the fee wallet
      </button>
      {error ? <p className="error">{error}</p> : null}
      {confirm ? (
        <TradeConfirmModal
          title="Empty the fee wallet"
          confirmLabel="Send every fee coin"
          danger
          onCancel={() => setConfirm(false)}
          onConfirm={() => {
            setConfirm(false)
            setError('')
            void desk.sendFeeCoins(address.trim()).then(() => runtime.refresh()).catch((caught: unknown) => {
              setError(caught instanceof Error ? caught.message : 'The fee coins were not sent')
            })
          }}
        >
          <p>This sends every fee-wallet coin to {address.trim()}. After that, this device cannot pay a defense until you fill the fee wallet again.</p>
        </TradeConfirmModal>
      ) : null}
    </article>
  )
}
