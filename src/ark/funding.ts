import {
  ArkAddress,
  RestOperatorProvider,
  type ArkTxInput,
  type ExtendedVirtualCoin,
  type Identity,
  type OperatorInfo,
  type RelativeTimelock,
} from '@arkade-os/sdk'
import { bytesToHex } from '../lib/bytes'
import { ARKADE_DUST_SATS, dustAmountFromOperator } from '../protocol/constants'
import { madEscrowTotal } from './madEscrow'
import type { MadEscrowVtxo } from './madVtxo'
import {
  buildUnsignedOffchainTx,
  operatorProviderFor,
  serverUnrollFromInfo,
  signOffchainTx,
  signWithIdentities,
  submitSignedOffchainTx,
  type SignedOffchainTx,
  type UnsignedOffchainTx,
} from './offchain'

export interface FundingCoin {
  txid: string
  vout: number
  value: number
  tapLeafScript: ArkTxInput['tapLeafScript']
  tapTree: Uint8Array
}

export interface FundingParty {
  role: 'seller' | 'buyer'
  pubkey: string
  /** Wallet receive address from `getAddress()`. Change must pay this script, not a reconstructed twin. */
  address: string
  /** Optional exact pkScript from the wallet. When omitted, decoded from `address`. */
  pkScript?: Uint8Array
  amountSats: number
  coins: FundingCoin[]
}

export function changePkScriptForParty(party: Pick<FundingParty, 'address' | 'pkScript'>): Uint8Array {
  if (party.pkScript && party.pkScript.length > 0) return party.pkScript
  return ArkAddress.decode(party.address).pkScript
}

export interface BuiltFundingTx {
  unsigned: UnsignedOffchainTx
  sellerAmount: number
  buyerAmount: number
  escrowAmount: number
  sellerChange: number
  buyerChange: number
  escrowAddress: string
}

function coinToInput(coin: FundingCoin): ArkTxInput {
  return {
    txid: coin.txid,
    vout: coin.vout,
    value: coin.value,
    tapLeafScript: coin.tapLeafScript,
    tapTree: coin.tapTree,
  }
}

export function fundingCoinFromVtxo(vtxo: ExtendedVirtualCoin): FundingCoin {
  return {
    txid: vtxo.txid,
    vout: vtxo.vout,
    value: vtxo.value,
    tapLeafScript: vtxo.forfeitTapLeafScript,
    tapTree: vtxo.tapTree,
  }
}

function coinKey(coin: FundingCoin): string {
  return `${coin.txid}:${coin.vout}`
}

function dustSafeChange(leftover: number, dustSats: number): boolean {
  return leftover === 0 || leftover >= dustSats
}

function compareSelections(left: FundingCoin[], right: FundingCoin[], amountSats: number): number {
  const leftTotal = left.reduce((sum, coin) => sum + coin.value, 0)
  const rightTotal = right.reduce((sum, coin) => sum + coin.value, 0)
  const leftChange = leftTotal - amountSats
  const rightChange = rightTotal - amountSats
  if ((leftChange === 0) !== (rightChange === 0)) return leftChange === 0 ? -1 : 1
  if (left.length !== right.length) return left.length - right.length
  if (leftChange !== rightChange) return leftChange - rightChange
  return left.map(coinKey).join(',').localeCompare(right.map(coinKey).join(','))
}

/**
 * Pick a spendable subset that covers `amountSats` with change of either 0 or at least `dustSats`.
 * Live Mutinynet rejects change outputs below the operator `dust` threshold even when `vtxoMinAmount` is 1.
 */
export function selectCoveringCoins(
  coins: FundingCoin[],
  amountSats: number,
  dustSats: number = ARKADE_DUST_SATS,
): FundingCoin[] {
  if (!Number.isInteger(amountSats) || amountSats <= 0) {
    throw new Error('Funding amount must be a positive whole number of sats')
  }
  const dust = Number.isInteger(dustSats) && dustSats > 0 ? dustSats : ARKADE_DUST_SATS
  const usable = coins.filter((coin) => Number.isInteger(coin.value) && coin.value > 0)
  const total = usable.reduce((sum, coin) => sum + coin.value, 0)
  if (total < amountSats) {
    throw new Error(`Need ${amountSats} sats to fund escrow, found ${total}`)
  }
  const walletChange = total - amountSats
  if (!dustSafeChange(walletChange, dust)) {
    throw new Error(
      `Cannot fund ${amountSats} sats without leaving ${walletChange} sats of dust change below the operator dust threshold of ${dust} sats. Add another VTXO worth at least ${dust - walletChange} sats, or consolidate wallet outputs so leftover change is 0 or at least ${dust} sats.`,
    )
  }

  const ranked = [...usable].sort((left, right) => right.value - left.value || coinKey(left).localeCompare(coinKey(right)))
  let best: FundingCoin[] | null = null
  const consider = (selected: FundingCoin[]) => {
    const selectedTotal = selected.reduce((sum, coin) => sum + coin.value, 0)
    if (selectedTotal < amountSats) return
    if (!dustSafeChange(selectedTotal - amountSats, dust)) return
    if (!best || compareSelections(selected, best, amountSats) < 0) best = selected
  }

  if (ranked.length <= 16) {
    const limit = 1 << ranked.length
    for (let mask = 1; mask < limit; mask++) {
      const selected: FundingCoin[] = []
      for (let index = 0; index < ranked.length; index++) {
        if (mask & (1 << index)) selected.push(ranked[index])
      }
      consider(selected)
    }
  } else {
    const selected: FundingCoin[] = []
    let selectedTotal = 0
    for (const coin of ranked) {
      selected.push(coin)
      selectedTotal += coin.value
      if (selectedTotal >= amountSats && dustSafeChange(selectedTotal - amountSats, dust)) {
        consider([...selected])
        break
      }
    }
    if (!best) consider(ranked)
  }

  if (!best) {
    throw new Error(
      `Cannot select VTXOs for ${amountSats} sats with change of 0 or at least ${dust} sats. Consolidate wallet outputs or add another VTXO, then retry funding.`,
    )
  }
  return best
}

function changeOutput(input: {
  leftover: number
  party: FundingParty
  dustSats: number
}): { script: Uint8Array; amount: bigint } | null {
  if (input.leftover <= 0) return null
  if (input.leftover < input.dustSats) {
    throw new Error(
      `Funding change of ${input.leftover} sats is below the operator dust threshold of ${input.dustSats} sats`,
    )
  }
  return { script: changePkScriptForParty(input.party), amount: BigInt(input.leftover) }
}

export function buildAtomicFundingTx(input: {
  escrow: MadEscrowVtxo
  seller: FundingParty
  buyer: FundingParty
  priceSats: number
  bondSats: number
  exitDelay: RelativeTimelock
  operator: Pick<OperatorInfo, 'checkpointTapscript' | 'forfeitPubkey' | 'network' | 'signerPubkey'> & {
    dust?: OperatorInfo['dust']
  }
  dustSats?: number
}): BuiltFundingTx {
  const sellerAmount = input.bondSats
  const buyerAmount = input.priceSats + input.bondSats
  const escrowAmount = madEscrowTotal(input.priceSats, input.bondSats)
  if (input.seller.amountSats !== sellerAmount) {
    throw new Error('Seller funding amount must equal the bond')
  }
  if (input.buyer.amountSats !== buyerAmount) {
    throw new Error('Buyer funding amount must equal price + bond')
  }

  const dustSats = input.dustSats ?? dustAmountFromOperator(input.operator)
  const sellerCoins = selectCoveringCoins(input.seller.coins, sellerAmount, dustSats)
  const buyerCoins = selectCoveringCoins(input.buyer.coins, buyerAmount, dustSats)
  const sellerTotal = sellerCoins.reduce((sum, coin) => sum + coin.value, 0)
  const buyerTotal = buyerCoins.reduce((sum, coin) => sum + coin.value, 0)
  const sellerChange = sellerTotal - sellerAmount
  const buyerChange = buyerTotal - buyerAmount

  const outputs: Array<{ script: Uint8Array; amount: bigint }> = [
    { script: input.escrow.pkScript, amount: BigInt(escrowAmount) },
  ]
  const sellerChangeOut = changeOutput({
    leftover: sellerChange,
    party: input.seller,
    dustSats,
  })
  const buyerChangeOut = changeOutput({
    leftover: buyerChange,
    party: input.buyer,
    dustSats,
  })
  if (sellerChangeOut) outputs.push(sellerChangeOut)
  if (buyerChangeOut) outputs.push(buyerChangeOut)

  const unsigned = buildUnsignedOffchainTx(
    [...sellerCoins, ...buyerCoins].map(coinToInput),
    outputs,
    serverUnrollFromInfo(input.operator, input.escrow.network),
  )

  const escrowOut = unsigned.arkTx.getOutput(0)
  if (!escrowOut || Number(escrowOut.amount) !== escrowAmount) {
    throw new Error('Funding transaction must lock price + 2 * bond into the escrow output')
  }
  if (!escrowOut.script || bytesToHex(escrowOut.script) !== input.escrow.pkScriptHex) {
    throw new Error('Funding transaction output 0 must pay the escrow script')
  }

  return {
    unsigned,
    sellerAmount,
    buyerAmount,
    escrowAmount,
    sellerChange: sellerChangeOut ? sellerChange : 0,
    buyerChange: buyerChangeOut ? buyerChange : 0,
    escrowAddress: input.escrow.address,
  }
}

export async function signFundingAsSeller(
  built: BuiltFundingTx,
  identity: Identity,
  sellerInputCount: number,
): Promise<SignedOffchainTx> {
  const indexes = Array.from({ length: sellerInputCount }, (_, index) => index)
  return signOffchainTx(built.unsigned, identity, indexes)
}

export async function signFundingAsBuyer(
  built: BuiltFundingTx,
  identity: Identity,
  sellerInputCount: number,
  buyerInputCount: number,
): Promise<SignedOffchainTx> {
  const indexes = Array.from({ length: buyerInputCount }, (_, index) => sellerInputCount + index)
  return signOffchainTx(built.unsigned, identity, indexes)
}

export async function coSignFundingTx(
  built: BuiltFundingTx,
  seller: Identity,
  buyer: Identity,
  sellerInputCount: number,
  buyerInputCount: number,
): Promise<SignedOffchainTx> {
  return signWithIdentities(built.unsigned, [
    { identity: seller, inputIndexes: Array.from({ length: sellerInputCount }, (_, index) => index) },
    {
      identity: buyer,
      inputIndexes: Array.from({ length: buyerInputCount }, (_, index) => sellerInputCount + index),
    },
  ])
}

export async function submitFundingTx(input: {
  signed: SignedOffchainTx
  operatorUrl: string
  provider?: Pick<RestOperatorProvider, 'submitTx' | 'finalizeTx'>
}): Promise<string> {
  const provider = input.provider ?? operatorProviderFor(input.operatorUrl)
  return submitSignedOffchainTx({ provider, signed: input.signed })
}

export function assertFundingPaysEscrow(built: BuiltFundingTx, escrowAddress: string): void {
  const decoded = ArkAddress.decode(escrowAddress)
  const output = built.unsigned.arkTx.getOutput(0)
  if (!output) throw new Error('Funding transaction is missing the escrow output')
  if (!output.script || bytesToHex(output.script) !== bytesToHex(decoded.pkScript)) {
    throw new Error('Funding output 0 does not pay the verified escrow address')
  }
}
