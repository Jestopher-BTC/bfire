import { computePayoff, isValidPartialDelta } from '../protocol/payoff'
import { deriveMadEscrow } from '../protocol/madEscrow'
import type { HandshakePayload } from '../protocol/handshake'
import { wrapHandshake } from '../nostr/messages'
import { randomId, randomSecretHex, pubkeyFromSecret } from '../nostr/keys'
import { FLAKE_SEC, MAX_TRADE_TIMEOUT_SEC, PROTOCOL_VERSION, flakeWindowAdjective, flakeWindowPhrase } from '../protocol/constants'
import type { HandoffMode, Listing, Role, TradeState } from '../types'
import { liveNow as readLiveNow, wallNow } from '../lib/timers'
import { diagLog } from '../lib/diagLog'
import { listingPublisherRole } from '../lib/btcOffers'
import { sampleSecretFor } from './samples'

export interface SandboxActors {
  buyerSecret: string
  sellerSecret: string
  buyerPubkey: string
  sellerPubkey: string
  buyerArkSecret: string
  sellerArkSecret: string
  buyerArkPk: string
  sellerArkPk: string
  buyerTradePubkey?: string
  sellerTradePubkey?: string
  buyerTradeSecret?: string
  sellerTradeSecret?: string
}

export function createActors(listing: Listing): SandboxActors {
  const publisherIsSeller = listingPublisherRole(listing) === 'seller'
  const sellerSecret = publisherIsSeller ? (sampleSecretFor(listing) ?? randomSecretHex()) : randomSecretHex()
  const buyerSecret = publisherIsSeller ? randomSecretHex() : (sampleSecretFor(listing) ?? randomSecretHex())
  const buyerArkSecret = randomSecretHex()
  const sellerArkSecret = randomSecretHex()
  return {
    buyerSecret,
    sellerSecret,
    buyerPubkey: publisherIsSeller ? pubkeyFromSecret(buyerSecret) : listing.pubkey,
    sellerPubkey: publisherIsSeller ? listing.pubkey : pubkeyFromSecret(sellerSecret),
    buyerArkSecret,
    sellerArkSecret,
    buyerArkPk: pubkeyFromSecret(buyerArkSecret),
    sellerArkPk: pubkeyFromSecret(sellerArkSecret),
  }
}

export function createLiveActors(
  listing: Listing,
  session: {
    pubkey: string
    arkPubkey: string
    arkSecretHex: string
    secretHex?: string
    tradePubkey?: string
    tradeSecretHex?: string
  },
  userRole: Role,
): SandboxActors {
  const publisherIsSeller = listingPublisherRole(listing) === 'seller'
  const sellerPubkey = publisherIsSeller ? listing.pubkey : userRole === 'seller' ? session.pubkey : ''
  const buyerPubkey = publisherIsSeller ? (userRole === 'buyer' ? session.pubkey : '') : listing.pubkey
  const sellerIsLocal = userRole === 'seller' || session.pubkey === sellerPubkey
  const buyerIsLocal = userRole === 'buyer' || session.pubkey === buyerPubkey
  const listingTrade = listing.tradePubkey || listing.event.tags.find((tag) => tag[0] === 'tp')?.[1] || ''
  return {
    buyerSecret: buyerIsLocal ? session.secretHex ?? '' : '',
    sellerSecret: sellerIsLocal ? session.secretHex ?? '' : '',
    buyerPubkey: buyerPubkey || session.pubkey,
    sellerPubkey: sellerPubkey || session.pubkey,
    buyerArkSecret: buyerIsLocal ? session.arkSecretHex : '',
    sellerArkSecret: sellerIsLocal ? session.arkSecretHex : '',
    buyerArkPk: buyerIsLocal ? session.arkPubkey : '',
    sellerArkPk: sellerIsLocal ? session.arkPubkey : '',
    // The listing's trade key belongs to its publisher. Never fill the remote party's trade key
    // with it when the remote party is not the publisher (a seller waiting for an offer does not
    // know the buyer's trade key yet).
    buyerTradePubkey: buyerIsLocal ? session.tradePubkey ?? listingTrade : publisherIsSeller ? '' : listingTrade,
    sellerTradePubkey: sellerIsLocal ? session.tradePubkey ?? listingTrade : publisherIsSeller ? listingTrade : '',
    buyerTradeSecret: buyerIsLocal ? session.tradeSecretHex ?? '' : '',
    sellerTradeSecret: sellerIsLocal ? session.tradeSecretHex ?? '' : '',
  }
}

function invoice(role: Role, sats: number, tradeId: string): string {
  return `lnbc${sats}n1bfire${role}${tradeId.replace(/[^a-z0-9]/gi, '').slice(0, 18)}invoice`
}

function pushLog(state: TradeState, line: string): TradeState {
  return { ...state, log: [...state.log, line] }
}

export function liveNow(state: TradeState): number {
  return readLiveNow(state)
}

async function recordHandshake(
  state: TradeState,
  actors: SandboxActors,
  from: Role,
  payload: HandshakePayload,
): Promise<TradeState> {
  const senderSecret = from === 'buyer' ? actors.buyerSecret : actors.sellerSecret
  const senderPubkey = from === 'buyer' ? actors.buyerPubkey : actors.sellerPubkey
  const recipient = from === 'buyer' ? actors.sellerPubkey : actors.buyerPubkey
  const createdAt = Math.floor(Date.now() / 1000)
  if (!senderSecret || !recipient) {
    return {
      ...state,
      handshake: [
        ...state.handshake,
        {
          id: `${payload.type}:${state.tradeId}:${createdAt}`,
          type: payload.type,
          from,
          to: from === 'buyer' ? 'seller' : 'buyer',
          createdAt,
          payload,
        },
      ],
    }
  }
  const wrapped = wrapHandshake(senderSecret, recipient, senderPubkey, payload)
  return {
    ...state,
    handshake: [
      ...state.handshake,
      {
        id: wrapped.wrap.id,
        type: payload.type,
        from,
        to: from === 'buyer' ? 'seller' : 'buyer',
        createdAt: wrapped.wrap.created_at,
        payload,
        rumor: wrapped.rumor,
        wrap: wrapped.wrap,
        wrapForSender: wrapped.wrapForSender,
      },
    ],
  }
}

export function createTrade(
  listing: Listing,
  actors: SandboxActors,
  buyerLud16: string,
  sellerLud16: string,
  sandbox = true,
): TradeState {
  const now = Math.floor(Date.now() / 1000)
  return {
    tradeId: randomId('trade'),
    listing,
    stage: 'idle',
    sandbox,
    buyerLud16,
    sellerLud16,
    buyerArkPk: actors.buyerArkPk,
    sellerArkPk: actors.sellerArkPk,
    buyerBoarded: false,
    sellerBoarded: false,
    flakeDeadline: null,
    timeoutAt: null,
    handoffMode: 'meetup',
    handoffDetails: `${listing.location} public meetup`,
    deliveryMode: 'meetup',
    deliveryDetails: '',
    deliveryReady: false,
    deliveryHistory: [],
    partialDelta: 0,
    escrow: null,
    payoff: computePayoff(listing.priceSats, listing.bondRatio),
    handshake: [],
    log: [
      sandbox
        ? 'Sandbox trade opened. Both roles are playable in this browser.'
        : 'Live trade opened. The other person will see this trade on their device.',
    ],
    invoices: {},
    payouts: {},
    clock: now,
    clockAt: now,
    detailsReady: false,
    shipped: false,
    chat: [],
    cancelRequest: null,
    partialRequest: null,
  }
}

export async function startBoarding(state: TradeState): Promise<TradeState> {
  const next = {
    ...state,
    stage: 'boarding' as const,
    invoices: {
      buyer: invoice('buyer', state.payoff.buyerLock, state.tradeId),
      seller: invoice('seller', state.payoff.sellerBond, state.tradeId),
    },
    flakeDeadline: liveNow(state) + FLAKE_SEC,
  }
  return pushLog(next, `Lightning boarding invoices issued. Buyer ${state.payoff.buyerLock} sats (2P), seller ${state.payoff.sellerBond} sats (1P).`)
}

export async function payBoard(state: TradeState, role: Role): Promise<TradeState> {
  const firstPartyBoarding = !state.buyerBoarded && !state.sellerBoarded
  const now = wallNow()
  const boarded = {
    ...state,
    buyerBoarded: role === 'buyer' ? true : state.buyerBoarded,
    sellerBoarded: role === 'seller' ? true : state.sellerBoarded,
    ...(firstPartyBoarding
      ? {
          clock: now,
          clockAt: now,
          flakeDeadline: Math.max(state.flakeDeadline ?? 0, now + FLAKE_SEC),
        }
      : {}),
  }
  const both = boarded.buyerBoarded && boarded.sellerBoarded
  const next = pushLog(
    {
      ...boarded,
      stage: both ? 'boarded' : 'boarding',
    },
    `${role === 'buyer' ? 'Buyer' : 'Seller'} paid the BOLT11 boarding invoice. Ark VTXOs credited invisibly.`,
  )
  diagLog('trade', 'pay-board', {
    tradeId: next.tradeId,
    stage: next.stage,
    buyerBoarded: next.buyerBoarded,
    sellerBoarded: next.sellerBoarded,
    flakeDeadline: next.flakeDeadline,
    liveNow: liveNow(next),
  })
  return next
}

export async function flakeSweep(state: TradeState): Promise<TradeState> {
  diagLog('trade', 'flake-sweep', {
    tradeId: state.tradeId,
    stage: state.stage,
    buyerBoarded: state.buyerBoarded,
    sellerBoarded: state.sellerBoarded,
    flakeDeadline: state.flakeDeadline,
    liveNow: liveNow(state),
  })
  if (state.buyerBoarded && state.sellerBoarded) {
    throw new Error('Both parties boarded; flake sweep does not apply')
  }
  if (state.flakeDeadline && liveNow(state) < state.flakeDeadline) {
    throw new Error(`The ${flakeWindowPhrase()} window is still open`)
  }
  return pushLog(
    {
      ...state,
      stage: 'flake_swept',
      cancelRequest: null,
      partialRequest: null,
      payouts: {
        buyer: state.buyerBoarded ? state.buyerLud16 : undefined,
        seller: state.sellerBoarded ? state.sellerLud16 : undefined,
      },
    },
    `${flakeWindowAdjective()} flake window elapsed. Boarded funds auto-swept back to the funded party’s lud16.`,
  )
}

export async function cancelBoarding(state: TradeState): Promise<TradeState> {
  if (state.escrow || state.stage === 'locked' || state.stage === 'handoff' || state.stage === 'rolled') {
    throw new Error('Both deposits are locked. Ask the other person to cancel together.')
  }
  if (state.stage === 'canceled' || state.stage === 'flake_swept' || state.stage === 'closed' || state.stage === 'forfeit') {
    throw new Error('This trade is already finished.')
  }
  return pushLog(
    {
      ...state,
      stage: 'canceled',
      cancelRequest: null,
      partialRequest: null,
      payouts: {
        buyer: state.buyerBoarded ? state.buyerLud16 : undefined,
        seller: state.sellerBoarded ? state.sellerLud16 : undefined,
      },
    },
    'Boarding cancel: any paid deposit returned in full. Escrow was never locked.',
  )
}

export async function proposeTrade(state: TradeState, actors: SandboxActors): Promise<TradeState> {
  if (!state.buyerBoarded || !state.sellerBoarded) throw new Error('Both parties must board first')
  const payload: HandshakePayload = {
    bf: PROTOCOL_VERSION,
    type: 'trade.propose',
    d: state.listing.d,
    tradeId: state.tradeId,
    buyerArkPk: state.buyerArkPk,
    buyerVtxoOutpoints: [`sandbox:${state.tradeId}:buyer:0`],
    buyerChangeAddr: `tark1buyer${state.buyerArkPk.slice(0, 20)}`,
    buyerLud16: state.buyerLud16,
  }
  const next = await recordHandshake({ ...state, stage: 'proposed' }, actors, 'buyer', payload)
  return pushLog(next, 'Buyer sent NIP-17 trade.propose.')
}

export async function fundInit(state: TradeState, actors: SandboxActors): Promise<TradeState> {
  const timeoutAt = liveNow(state) + Math.min(state.listing.timeoutSec, MAX_TRADE_TIMEOUT_SEC)
  const escrow = await deriveMadEscrow({
    buyerPubkey: state.buyerArkPk,
    sellerPubkey: state.sellerArkPk,
    timeoutAt,
    forfeitDestination: state.listing.forfeit,
  })
  const payload: HandshakePayload = {
    bf: PROTOCOL_VERSION,
    type: 'trade.fund_init',
    tradeId: state.tradeId,
    sellerArkPk: state.sellerArkPk,
    escrowAddr: escrow.address,
    timeoutAt,
    forfeitScript: escrow.forfeitScript,
    unsignedFundingArkTx: {
      inputs: ['seller:1P', 'buyer:2P'],
      outputs: [{ address: escrow.address, sats: state.payoff.totalLocked }],
      note: 'Atomic 2-input Arkade off-chain funding tx',
    },
    sellerFundingSig: `sandbox-sig-${state.sellerArkPk.slice(0, 16)}`,
  }
  const next = await recordHandshake(
    { ...state, stage: 'locked', timeoutAt, escrow },
    actors,
    'seller',
    payload,
  )
  return pushLog(next, `Atomic 3P lock confirmed at ${escrow.address}. Timeout T = ${timeoutAt}.`)
}

export async function fulfill(state: TradeState, actors: SandboxActors, mode: HandoffMode, details: string): Promise<TradeState> {
  const payload: HandshakePayload = {
    bf: PROTOCOL_VERSION,
    type: 'trade.fulfill',
    tradeId: state.tradeId,
    handoff: { mode, details },
  }
  const next = await recordHandshake(
    { ...state, stage: 'handoff', handoffMode: mode, handoffDetails: details },
    actors,
    'seller',
    payload,
  )
  return pushLog(next, `Seller posted NIP-17 handoff (${mode}).`)
}

function assertEscrowLocked(state: TradeState): void {
  if (!state.escrow || (state.stage !== 'locked' && state.stage !== 'handoff' && state.stage !== 'rolled')) {
    throw new Error('Both deposits need to be locked before you can change this trade together.')
  }
}

function assertNoPendingProposal(state: TradeState): void {
  if (state.cancelRequest) {
    throw new Error('A cancel request is already waiting. Finish that first, then you can propose something else.')
  }
  if (state.partialRequest) {
    throw new Error('A partial refund proposal is already waiting. Finish that first, then you can propose something else.')
  }
}

async function settle(
  state: TradeState,
  actors: SandboxActors,
  action: 'close' | 'partial' | 'rollover' | 'cancel',
  from: Role,
): Promise<TradeState> {
  const payoff = computePayoff(state.listing.priceSats, state.listing.bondRatio, state.partialDelta)
  let outputs: Array<{ role: string; sats: number; destination: string }>
  let stage: TradeState['stage']
  let payouts = state.payouts
  let line = ''
  let escrow = state.escrow
  let timeoutAt = state.timeoutAt

  if (action === 'close') {
    outputs = [
      { role: 'seller', sats: payoff.happy.seller, destination: state.sellerLud16 },
      { role: 'buyer', sats: payoff.happy.buyer, destination: state.buyerLud16 },
    ]
    stage = 'closed'
    payouts = { seller: state.sellerLud16, buyer: state.buyerLud16 }
    line = `Happy close: seller ${payoff.happy.seller} sats (2P) and buyer ${payoff.happy.buyer} sats (1P) auto-swept to lud16.`
  } else if (action === 'cancel') {
    outputs = [
      { role: 'buyer', sats: payoff.cancel.buyer, destination: state.buyerLud16 },
      { role: 'seller', sats: payoff.cancel.seller, destination: state.sellerLud16 },
    ]
    stage = 'canceled'
    payouts = { seller: state.sellerLud16, buyer: state.buyerLud16 }
    line = `Mutual cancel settle leaf: buyer ${payoff.cancel.buyer} sats (2P) and seller ${payoff.cancel.seller} sats (1P) returned in full. Zero penalty.`
  } else if (action === 'partial') {
    if (!isValidPartialDelta(state.listing.priceSats, state.partialDelta)) {
      throw new Error('A partial refund must be at least 1 sat and less than the item price.')
    }
    outputs = [
      { role: 'seller', sats: payoff.partial!.seller, destination: state.sellerLud16 },
      { role: 'buyer', sats: payoff.partial!.buyer, destination: state.buyerLud16 },
    ]
    stage = 'partial'
    payouts = { seller: state.sellerLud16, buyer: state.buyerLud16 }
    line = `Negotiated partial refund Δ=${payoff.partial!.delta}. Seller ${payoff.partial!.seller}, buyer ${payoff.partial!.buyer}.`
  } else {
    const nextTimeout = liveNow(state) + state.listing.timeoutSec
    escrow = await deriveMadEscrow({
      buyerPubkey: state.buyerArkPk,
      sellerPubkey: state.sellerArkPk,
      timeoutAt: nextTimeout,
      forfeitDestination: state.listing.forfeit,
    })
    timeoutAt = nextTimeout
    outputs = [{ role: 'escrow', sats: payoff.totalLocked, destination: escrow.address }]
    stage = 'rolled'
    line = `Timeout rollover: 3P moved into a fresh MadEscrowVtxo with T'=${nextTimeout}.`
  }

  const payload: HandshakePayload = {
    bf: PROTOCOL_VERSION,
    type: 'trade.settle',
    tradeId: state.tradeId,
    action,
    outputs,
    unsignedSettleArkTx: { action, outputs },
    partialSig: `sandbox-sig-${from}-${action}`,
  }
  const next = await recordHandshake(
    { ...state, stage, payouts, escrow, timeoutAt, payoff, cancelRequest: null, partialRequest: null },
    actors,
    from,
    payload,
  )
  return pushLog(next, line)
}

export async function closeTrade(state: TradeState, actors: SandboxActors): Promise<TradeState> {
  if (state.cancelRequest || state.partialRequest) {
    throw new Error('Finish the open proposal first, or withdraw it, before releasing payment.')
  }
  return settle(state, actors, 'close', 'buyer')
}

export async function partialRefund(state: TradeState, actors: SandboxActors, delta: number): Promise<TradeState> {
  assertEscrowLocked(state)
  if (!state.partialRequest) throw new Error('Both people need to agree before a partial refund can close the trade.')
  return settle({ ...state, partialDelta: delta }, actors, 'partial', 'buyer')
}

export async function rollover(state: TradeState, actors: SandboxActors): Promise<TradeState> {
  return settle(state, actors, 'rollover', 'seller')
}

export async function requestMutualCancel(
  state: TradeState,
  actors: SandboxActors,
  from: Role,
  note = '',
): Promise<TradeState> {
  assertEscrowLocked(state)
  assertNoPendingProposal(state)
  const trimmed = note.trim().slice(0, 140)
  const payload: HandshakePayload = {
    bf: PROTOCOL_VERSION,
    type: 'trade.cancel_request',
    tradeId: state.tradeId,
    note: trimmed,
  }
  const next = await recordHandshake(
    {
      ...state,
      cancelRequest: { from, note: trimmed, createdAt: state.clock },
    },
    actors,
    from,
    payload,
  )
  return pushLog(next, `${from === 'buyer' ? 'Buyer' : 'Seller'} asked to cancel together with a full refund.`)
}

export async function withdrawMutualCancel(
  state: TradeState,
  actors: SandboxActors,
  from: Role,
): Promise<TradeState> {
  if (!state.cancelRequest) throw new Error('There is no cancel request to withdraw.')
  if (state.cancelRequest.from !== from) throw new Error('Only the person who asked can withdraw the request.')
  const payload: HandshakePayload = {
    bf: PROTOCOL_VERSION,
    type: 'trade.cancel_withdraw',
    tradeId: state.tradeId,
  }
  const next = await recordHandshake({ ...state, cancelRequest: null }, actors, from, payload)
  return pushLog(next, `${from === 'buyer' ? 'Buyer' : 'Seller'} withdrew the cancel request.`)
}

export async function declineMutualCancel(
  state: TradeState,
  actors: SandboxActors,
  from: Role,
): Promise<TradeState> {
  if (!state.cancelRequest) throw new Error('There is no cancel request to decline.')
  if (state.cancelRequest.from === from) throw new Error('Wait for the other person to answer, or withdraw your request.')
  const payload: HandshakePayload = {
    bf: PROTOCOL_VERSION,
    type: 'trade.cancel_decline',
    tradeId: state.tradeId,
  }
  const next = await recordHandshake({ ...state, cancelRequest: null }, actors, from, payload)
  return pushLog(next, `${from === 'buyer' ? 'Buyer' : 'Seller'} chose to keep the trade going.`)
}

export async function agreeMutualCancel(
  state: TradeState,
  actors: SandboxActors,
  from: Role,
): Promise<TradeState> {
  assertEscrowLocked(state)
  if (!state.cancelRequest) throw new Error('There is no cancel request to agree to.')
  if (state.cancelRequest.from === from) throw new Error('The other person needs to agree before everyone is refunded.')
  return settle(state, actors, 'cancel', from)
}

export async function requestPartialRefund(
  state: TradeState,
  actors: SandboxActors,
  from: Role,
  delta: number,
  note = '',
): Promise<TradeState> {
  assertEscrowLocked(state)
  assertNoPendingProposal(state)
  if (!isValidPartialDelta(state.listing.priceSats, delta)) {
    throw new Error(`Enter a discount from 1 to ${state.listing.priceSats - 1} sats.`)
  }
  const trimmed = note.trim().slice(0, 140)
  const payload: HandshakePayload = {
    bf: PROTOCOL_VERSION,
    type: 'trade.partial_request',
    tradeId: state.tradeId,
    delta,
    note: trimmed,
  }
  const next = await recordHandshake(
    {
      ...state,
      partialRequest: { from, delta, note: trimmed, createdAt: state.clock },
    },
    actors,
    from,
    payload,
  )
  const who = from === 'buyer' ? 'Buyer' : 'Seller'
  return pushLog(next, `${who} proposed a partial refund of ${delta} sats off the item price.`)
}

export async function withdrawPartialRefund(
  state: TradeState,
  actors: SandboxActors,
  from: Role,
): Promise<TradeState> {
  if (!state.partialRequest) throw new Error('There is no partial refund proposal to withdraw.')
  if (state.partialRequest.from !== from) throw new Error('Only the person who proposed can withdraw it.')
  const payload: HandshakePayload = {
    bf: PROTOCOL_VERSION,
    type: 'trade.partial_withdraw',
    tradeId: state.tradeId,
  }
  const next = await recordHandshake({ ...state, partialRequest: null }, actors, from, payload)
  return pushLog(next, `${from === 'buyer' ? 'Buyer' : 'Seller'} withdrew the partial refund proposal.`)
}

export async function declinePartialRefund(
  state: TradeState,
  actors: SandboxActors,
  from: Role,
): Promise<TradeState> {
  if (!state.partialRequest) throw new Error('There is no partial refund proposal to decline.')
  if (state.partialRequest.from === from) throw new Error('Wait for the other person to answer, or withdraw your proposal.')
  const payload: HandshakePayload = {
    bf: PROTOCOL_VERSION,
    type: 'trade.partial_decline',
    tradeId: state.tradeId,
  }
  const next = await recordHandshake({ ...state, partialRequest: null }, actors, from, payload)
  return pushLog(next, `${from === 'buyer' ? 'Buyer' : 'Seller'} declined the partial refund. The trade stays open.`)
}

export async function agreePartialRefund(
  state: TradeState,
  actors: SandboxActors,
  from: Role,
): Promise<TradeState> {
  assertEscrowLocked(state)
  if (!state.partialRequest) throw new Error('There is no partial refund proposal to agree to.')
  if (state.partialRequest.from === from) throw new Error('The other person needs to agree before the trade can close.')
  return settle({ ...state, partialDelta: state.partialRequest.delta }, actors, 'partial', from)
}

export async function timeoutForfeit(state: TradeState): Promise<TradeState> {
  if (!state.escrow) throw new Error('No escrow to forfeit')
  if (state.timeoutAt && liveNow(state) < state.timeoutAt) {
    throw new Error('Timeout T has not elapsed')
  }
  return pushLog(
    {
      ...state,
      stage: 'forfeit',
      cancelRequest: null,
      partialRequest: null,
      payouts: { donation: state.listing.forfeit },
    },
    `Timeout forfeit: 3P (${state.payoff.totalLocked} sats) pinned to outputs[0] → ${state.listing.forfeit}.`,
  )
}

export function advanceClock(state: TradeState, seconds: number): TradeState {
  return pushLog(
    { ...state, clock: liveNow(state) + seconds, clockAt: wallNow() },
    `Clock advanced by ${seconds}s.`,
  )
}
