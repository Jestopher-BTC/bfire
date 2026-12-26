import { useEffect, useRef, useState } from 'react'
import type { Event as NostrEvent, EventTemplate } from 'nostr-tools'
import {
  isSignerDeniedError,
  isSignerTimeoutError,
  nip44DecryptWithSession,
  nip44EncryptWithSession,
  readSignerPubkey,
  signEventWithSession,
  signerDisplayName,
} from '../nostr/auth'
import { shortNpub } from '../lib/format'
import { useActionFeedback } from '../state/ActionFeedback'
import { npubFromPubkey } from '../nostr/keys'
import type { Session } from '../types'

export const SIGNER_PREFLIGHT_TIMEOUT_MS = 90_000
export const SIGNER_OPEN_HINT_MS = 15_000

export type SignerPreflightState = 'ready' | 'waiting' | 'approved' | 'timed_out' | 'denied' | 'wrong_account'
export type SignerPreflightAction = 'encrypt' | 'decrypt' | 'sign'

export interface SignerRuntime {
  getPublicKey: () => Promise<string>
  encrypt: (pubkey: string, plaintext: string) => Promise<string>
  decrypt: (pubkey: string, ciphertext: string) => Promise<string>
  sign: (event: EventTemplate) => Promise<NostrEvent>
}

export interface SignerPreflightRequest {
  action: SignerPreflightAction
  preview: string
  why: string
  recipientPubkey?: string
  plaintext?: string
  senderPubkey?: string
  ciphertext?: string
  unsignedEvent?: EventTemplate
}

export function defaultSignerRuntime(session: Session): SignerRuntime {
  return {
    getPublicKey: () => readSignerPubkey(session),
    encrypt: (pubkey, plaintext) => nip44EncryptWithSession(session, pubkey, plaintext),
    decrypt: (pubkey, ciphertext) => nip44DecryptWithSession(session, pubkey, ciphertext),
    sign: (event) => signEventWithSession(session, event),
  }
}

function openSignerHint(): string {
  if (typeof navigator === 'undefined') return 'Switch to your signer app, approve the request, then return here.'
  if (/Android/i.test(navigator.userAgent)) return 'Open your signer app with the button below, approve the request, then return here.'
  if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
    return 'Switch to Primal or Amber, approve the request, then come back to BFire.'
  }
  return 'Switch to your signer window or extension, approve the request, then return here.'
}

export function SignerPreflightCard({
  session,
  request,
  expectedPubkey,
  vaultOwnerPubkey,
  runtime,
  timeoutMs = SIGNER_PREFLIGHT_TIMEOUT_MS,
  waitHintMs = SIGNER_OPEN_HINT_MS,
  onApproved,
  onSwitchAccount,
}: {
  session: Session
  request: SignerPreflightRequest
  expectedPubkey?: string
  vaultOwnerPubkey?: string
  runtime?: SignerRuntime
  timeoutMs?: number
  waitHintMs?: number
  onApproved: (result: string | NostrEvent) => void
  onSwitchAccount?: () => void
}) {
  const owner = vaultOwnerPubkey ?? expectedPubkey ?? session.pubkey
  const signerName = signerDisplayName(session)
  const npub = session.npub || npubFromPubkey(session.pubkey)
  const vaultNpub = npubFromPubkey(owner)
  const [state, setState] = useState<SignerPreflightState>(() =>
    session.pubkey !== owner ? 'wrong_account' : 'ready',
  )
  const [copied, setCopied] = useState(false)
  const { notify } = useActionFeedback()
  const [showOpenHint, setShowOpenHint] = useState(false)
  const [signerNpub, setSignerNpub] = useState(npub)
  const startedAt = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hintTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const liveRuntime = runtime ?? defaultSignerRuntime(session)

  useEffect(() => {
    if (session.pubkey !== owner) setState('wrong_account')
  }, [owner, session.pubkey])

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current)
      if (hintTimer.current) clearTimeout(hintTimer.current)
    }
  }, [])

  async function copyNpub() {
    try {
      await navigator.clipboard.writeText(npub)
      setCopied(true)
      notify('Copied ✓')
    } catch {
      setCopied(false)
    }
  }

  function clearTimers() {
    if (timer.current) clearTimeout(timer.current)
    if (hintTimer.current) clearTimeout(hintTimer.current)
    timer.current = null
    hintTimer.current = null
  }

  async function runSigner(): Promise<string | NostrEvent> {
    if (request.action === 'encrypt') {
      if (!request.recipientPubkey || request.plaintext == null) throw new Error('Missing encrypt payload.')
      return liveRuntime.encrypt(request.recipientPubkey, request.plaintext)
    }
    if (request.action === 'decrypt') {
      if (!request.senderPubkey || !request.ciphertext) throw new Error('Missing decrypt payload.')
      return liveRuntime.decrypt(request.senderPubkey, request.ciphertext)
    }
    if (!request.unsignedEvent) throw new Error('Missing unsigned event.')
    return liveRuntime.sign(request.unsignedEvent)
  }

  async function sendToSigner() {
    if (session.pubkey !== owner) {
      setState('wrong_account')
      return
    }
    setShowOpenHint(false)
    setState('waiting')
    startedAt.current = Date.now()
    clearTimers()
    hintTimer.current = setTimeout(() => setShowOpenHint(true), waitHintMs)

    const timeout = new Promise<never>((_, reject) => {
      timer.current = setTimeout(() => reject(new Error('signer timed out')), timeoutMs)
    })

    try {
      const signerPubkey = await Promise.race([liveRuntime.getPublicKey(), timeout])
      if (signerPubkey !== owner) {
        clearTimers()
        setSignerNpub(npubFromPubkey(signerPubkey))
        setState('wrong_account')
        return
      }
      const result = await Promise.race([runSigner(), timeout])
      clearTimers()
      setState('approved')
      onApproved(result)
    } catch (error) {
      clearTimers()
      if (isSignerTimeoutError(error) || (error instanceof Error && error.message === 'signer timed out')) {
        setState('timed_out')
        return
      }
      if (isSignerDeniedError(error)) {
        setState('denied')
        return
      }
      setState('denied')
    }
  }

  function openSignerApp() {
    if (typeof window === 'undefined') return
    if (/Android/i.test(navigator.userAgent)) {
      window.location.href = 'nostrsigner:'
      return
    }
    setShowOpenHint(true)
  }

  return (
    <article className="panel stack signer-preflight" data-state={state}>
      <p className="kicker">Signer approval</p>
      {state === 'ready' ? (
        <>
          <h2>{request.preview}</h2>
          <p className="npub-row">
            <span>Your account</span>
            <span className="mono">{npub}</span>
            <button type="button" className="ghost tap copy-npub" onClick={() => void copyNpub()}>
              {copied ? 'Copied ✓' : 'Copy'}
            </button>
          </p>
          <p className="muted">{request.why}</p>
          <button type="button" className="primary tap" onClick={() => void sendToSigner()}>
            Send to Signer
          </button>
        </>
      ) : null}

      {state === 'waiting' ? (
        <>
          <h2>Check {signerName}. Waiting for your approval…</h2>
          <p className="muted spinner-line">Waiting for {signerName}</p>
          {showOpenHint ? (
            <>
              <p className="muted">{openSignerHint()}</p>
              <button type="button" className="ghost tap" onClick={openSignerApp}>
                Open signer app
              </button>
            </>
          ) : null}
        </>
      ) : null}

      {state === 'approved' ? (
        <>
          <h2 className="approved-line">Approved</h2>
          <p className="muted">Saved on this device. You will not be asked again after a reload.</p>
        </>
      ) : null}

      {state === 'timed_out' ? (
        <>
          <h2>
            {signerName} didn't answer in time. Nothing changed.
          </h2>
          <button type="button" className="primary tap" onClick={() => void sendToSigner()}>
            Send again
          </button>
        </>
      ) : null}

      {state === 'denied' ? (
        <>
          <h2>You declined. Nothing was changed.</h2>
          <p className="muted">{request.why}</p>
          <button type="button" className="primary tap" onClick={() => void sendToSigner()}>
            Try again
          </button>
          {onSwitchAccount ? (
            <button type="button" className="ghost tap" onClick={onSwitchAccount}>
              Use a different signer
            </button>
          ) : null}
        </>
      ) : null}

      {state === 'wrong_account' ? (
        <>
          <h2>
            Your signer is signed in as <span className="mono">{shortNpub(signerNpub)}</span>, but this vault belongs to{' '}
            <span className="mono">{shortNpub(vaultNpub)}</span>
          </h2>
          {onSwitchAccount ? (
            <button type="button" className="primary tap" onClick={onSwitchAccount}>
              Switch account
            </button>
          ) : null}
        </>
      ) : null}
    </article>
  )
}
