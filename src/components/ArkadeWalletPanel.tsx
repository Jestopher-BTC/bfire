import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { qrDataUrl } from '../lib/qr'
import { formatSats } from '../lib/format'
import {
  ARKADE_NETWORK,
  addressPrefixFor,
  minSendAmountFor,
  networkLabelFor,
  operatorUrlFor,
} from '../protocol/constants'
import { deriveMadEscrow } from '../protocol/madEscrow'
import { fundMadEscrow, getEscrowBalance } from '../ark/escrow'
import { validateArkadeSend } from '../ark/wallet'
import type { MadEscrowContract } from '../types'
import { randomSecretHex, pubkeyFromSecret } from '../nostr/keys'

function AddressBlock({
  label,
  value,
  qr,
  onCopy,
}: {
  label: string
  value: string
  qr: string
  onCopy: () => void
}) {
  return (
    <div className="stack ark-address">
      <p className="muted">{label}</p>
      <p className="mono break">{value}</p>
      {qr ? <img className="pairing-qr" src={qr} alt={`${label} QR code`} /> : null}
      <button type="button" className="ghost tap" onClick={onCopy}>
        Copy {label.toLowerCase()}
      </button>
    </div>
  )
}

export function ArkadeWalletPanel() {
  const { sandbox, session, arkWallet, arkStatus, arkError, arkOpening, refreshArkWallet } = useAppState()
  const [status, setStatus] = useState('')
  const [addressQr, setAddressQr] = useState('')
  const [boardingQr, setBoardingQr] = useState('')
  const [sendAddress, setSendAddress] = useState('')
  const [sendAmount, setSendAmount] = useState('')
  const [confirmSend, setConfirmSend] = useState(false)
  const [sendBusy, setSendBusy] = useState(false)
  const [escrowBuyerDraft, setEscrowBuyerDraft] = useState('')
  const escrowBuyer = escrowBuyerDraft || session?.arkPubkey || ''
  const [escrowSeller, setEscrowSeller] = useState('')
  const [escrowAmount, setEscrowAmount] = useState('')
  const [escrow, setEscrow] = useState<MadEscrowContract | null>(null)
  const [escrowBalance, setEscrowBalance] = useState<number | null>(null)
  const [escrowBusy, setEscrowBusy] = useState(false)

  const networkLabel = networkLabelFor()
  const prefix = addressPrefixFor()
  const minimum = minSendAmountFor()
  const operator = operatorUrlFor()

  useEffect(() => {
    let cancelled = false
    async function paint() {
      if (!arkStatus?.address) {
        setAddressQr('')
        setBoardingQr('')
        return
      }
      const [nextAddress, nextBoarding] = await Promise.all([
        qrDataUrl(arkStatus.address),
        arkStatus.boardingAddress ? qrDataUrl(arkStatus.boardingAddress) : Promise.resolve(''),
      ])
      if (!cancelled) {
        setAddressQr(nextAddress)
        setBoardingQr(nextBoarding)
      }
    }
    void paint()
    return () => {
      cancelled = true
    }
  }, [arkStatus?.address, arkStatus?.boardingAddress])

  useEffect(() => {
    if (!arkWallet) return
    let stop: (() => void) | undefined
    let cancelled = false
    void arkWallet.notifyIncomingFunds(() => {
      void refreshArkWallet()
    }).then((unsubscribe) => {
      if (cancelled) unsubscribe()
      else stop = unsubscribe
    })
    return () => {
      cancelled = true
      stop?.()
    }
  }, [arkWallet, refreshArkWallet])

  const parsedAmount = useMemo(() => Number.parseInt(sendAmount, 10), [sendAmount])

  if (sandbox) {
    return (
      <article className="panel stack">
        <h2>Arkade wallet</h2>
        <p>
          Practice mode keeps payments simulated. No real Arkade wallet opens here, and this page will not send sats.
        </p>
        <p className="muted">
          Switch to Live mode in Settings to open a real {networkLabel} wallet, receive funds, and fund a MAD escrow.
        </p>
        <Link className="ghost tap" to="/settings">
          Open Settings
        </Link>
      </article>
    )
  }

  async function copy(value: string, label: string) {
    await navigator.clipboard.writeText(value)
    setStatus(`${label} copied.`)
  }

  async function reviewSend() {
    try {
      validateArkadeSend({ address: sendAddress, amount: parsedAmount })
      setConfirmSend(true)
      setStatus('')
    } catch (error) {
      setConfirmSend(false)
      setStatus(error instanceof Error ? error.message : 'Could not review that send.')
    }
  }

  async function submitSend() {
    if (!arkWallet) return
    setSendBusy(true)
    try {
      const txid = await arkWallet.send({ address: sendAddress, amount: parsedAmount })
      setStatus(`Sent. Transaction ${txid}`)
      setConfirmSend(false)
      setSendAddress('')
      setSendAmount('')
      await refreshArkWallet()
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Send failed.')
    } finally {
      setSendBusy(false)
    }
  }

  async function deriveEscrow() {
    setEscrowBusy(true)
    try {
      const seller = escrowSeller.trim() || pubkeyFromSecret(randomSecretHex())
      if (!escrowSeller.trim()) setEscrowSeller(seller)
      const timeoutAt = Math.floor(Date.now() / 1000) + 60 * 60 * 48
      const next = await deriveMadEscrow({
        buyerPubkey: escrowBuyer.trim() || session?.arkPubkey || '',
        sellerPubkey: seller,
        timeoutAt,
        serverPubkey: arkStatus?.serverPubkey,
      })
      setEscrow(next)
      setEscrowBalance(null)
      setStatus(next.source === 'arkade-sdk' ? 'MAD escrow address derived.' : next.notes[0] ?? 'Fallback escrow address.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not derive the escrow.')
    } finally {
      setEscrowBusy(false)
    }
  }

  async function fundEscrow() {
    if (!arkWallet || !escrow) return
    const amount = Number.parseInt(escrowAmount, 10)
    setEscrowBusy(true)
    try {
      const txid = await fundMadEscrow(arkWallet, escrow.address, amount)
      const balance = await getEscrowBalance(escrow.pkScript, operator)
      setEscrowBalance(balance.availableSats)
      setStatus(`Escrow funded. Transaction ${txid}`)
      await refreshArkWallet()
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not fund the escrow.')
    } finally {
      setEscrowBusy(false)
    }
  }

  async function inspectEscrow() {
    if (!escrow) return
    setEscrowBusy(true)
    try {
      const balance = await getEscrowBalance(escrow.pkScript, operator)
      setEscrowBalance(balance.availableSats)
      setStatus(`Escrow holds ${formatSats(balance.availableSats)} across ${balance.vtxoCount} unspent output(s).`)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not read the escrow balance.')
    } finally {
      setEscrowBusy(false)
    }
  }

  return (
    <article className="panel stack">
      <div className="section-head">
        <h2>Arkade wallet</h2>
        <span className="network-badge">{networkLabel}</span>
      </div>
      <p className="muted">
        Live {networkLabel} wallet on {operator}. Addresses use the {prefix} prefix. Minimum send is {minimum} sat
        {minimum === 1 ? '' : 's'}.
      </p>
      {arkOpening ? <p>Opening the Arkade wallet…</p> : null}
      {arkError ? <p className="error">{arkError}</p> : null}

      {arkStatus?.address ? (
        <AddressBlock
          label="Arkade address"
          value={arkStatus.address}
          qr={addressQr}
          onCopy={() => void copy(arkStatus.address!, 'Arkade address')}
        />
      ) : null}
      {arkStatus?.boardingAddress ? (
        <AddressBlock
          label="Boarding address"
          value={arkStatus.boardingAddress}
          qr={boardingQr}
          onCopy={() => void copy(arkStatus.boardingAddress!, 'Boarding address')}
        />
      ) : null}

      <div className="section-head">
        <p>
          Available:{' '}
          <strong>{arkStatus?.balanceSats != null ? formatSats(arkStatus.balanceSats) : '—'}</strong>
        </p>
        <button type="button" className="ghost tap" onClick={() => void refreshArkWallet()} disabled={!arkWallet}>
          Refresh balance
        </button>
      </div>
      {arkStatus?.boardingSats ? (
        <p className="muted">Boarding deposits waiting to settle: {formatSats(arkStatus.boardingSats)}.</p>
      ) : null}
      {ARKADE_NETWORK === 'mutinynet' ? (
        <p className="muted">
          Fund this wallet from the Mutinynet faucet at https://faucet.mutinynet.com using the boarding address.
        </p>
      ) : (
        <p className="muted">Mainnet sends need at least 330 sats. This wallet uses real bitcoin.</p>
      )}

      <h3>Send</h3>
      <label>
        Destination Arkade address
        <input
          value={sendAddress}
          onChange={(e) => {
            setSendAddress(e.target.value)
            setConfirmSend(false)
          }}
          placeholder={`${prefix}…`}
          autoCapitalize="none"
          autoCorrect="off"
        />
      </label>
      <label>
        Amount in sats
        <input
          value={sendAmount}
          onChange={(e) => {
            setSendAmount(e.target.value)
            setConfirmSend(false)
          }}
          inputMode="numeric"
        />
      </label>
      {!confirmSend ? (
        <button type="button" className="primary tap" onClick={() => void reviewSend()} disabled={!arkWallet}>
          Review send
        </button>
      ) : (
        <div className="stack">
          <p>
            Send {formatSats(parsedAmount)} to <span className="mono break">{sendAddress.trim()}</span>?
          </p>
          <button type="button" className="primary tap" onClick={() => void submitSend()} disabled={sendBusy}>
            {sendBusy ? 'Sending…' : 'Confirm send'}
          </button>
          <button type="button" className="ghost tap" onClick={() => setConfirmSend(false)}>
            Cancel
          </button>
        </div>
      )}

      <details className="panel advanced-box">
        <summary>Escrow contract</summary>
        <p className="muted">
          Derive a MAD escrow address, fund it from this wallet, and read its live virtual-output balance. Two-device
          co-signing to spend the 2-of-2 escrow is follow-up work.
        </p>
        <label>
          Buyer Arkade pubkey
          <input value={escrowBuyer} onChange={(e) => setEscrowBuyerDraft(e.target.value)} autoCapitalize="none" />
        </label>
        <label>
          Seller Arkade pubkey
          <input
            value={escrowSeller}
            onChange={(e) => setEscrowSeller(e.target.value)}
            placeholder="Leave blank to use a one-off demo key"
            autoCapitalize="none"
          />
        </label>
        <button type="button" className="ghost tap" onClick={() => void deriveEscrow()} disabled={escrowBusy}>
          Derive MAD escrow
        </button>
        {escrow ? (
          <div className="stack">
            <p className="mono break">{escrow.address}</p>
            <p className="muted">Source: {escrow.source}</p>
            <label>
              Fund amount in sats
              <input value={escrowAmount} onChange={(e) => setEscrowAmount(e.target.value)} inputMode="numeric" />
            </label>
            <button type="button" className="primary tap" onClick={() => void fundEscrow()} disabled={escrowBusy || !arkWallet}>
              Fund escrow from wallet
            </button>
            <button type="button" className="ghost tap" onClick={() => void inspectEscrow()} disabled={escrowBusy}>
              Check escrow balance
            </button>
            {escrowBalance != null ? <p>Escrow balance: {formatSats(escrowBalance)}</p> : null}
          </div>
        ) : null}
      </details>

      {status ? <p>{status}</p> : null}
    </article>
  )
}
