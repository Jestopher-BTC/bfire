import {
  RestOperatorProvider,
  Transaction,
  assertValidServerUnrollScript,
  buildOffchainTx,
  getNetwork,
  type ArkTxInput,
  type CSVMultisigTapscript,
  type Identity,
  type OperatorInfo,
  type OperatorProvider,
} from '@arkade-os/sdk'
import type { ArkadeNetworkName } from '../protocol/constants'

function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

export interface UnsignedOffchainTx {
  arkTx: Transaction
  checkpoints: Transaction[]
}

export interface SignedOffchainTx extends UnsignedOffchainTx {
  arkTxPsbt: string
  checkpointPsbts: string[]
}

export function encodePsbt(tx: Transaction): string {
  return encodeBase64(tx.toPSBT())
}

export function decodePsbt(psbt: string): Transaction {
  return Transaction.fromPSBT(decodeBase64(psbt))
}

export function serverUnrollFromInfo(
  info: Pick<OperatorInfo, 'checkpointTapscript' | 'forfeitPubkey' | 'network'>,
  network: ArkadeNetworkName,
): CSVMultisigTapscript.Type {
  return assertValidServerUnrollScript(
    info.checkpointTapscript,
    getNetwork(network),
    undefined,
  )
}

export function buildUnsignedOffchainTx(
  inputs: ArkTxInput[],
  outputs: Array<{ script: Uint8Array; amount: bigint }>,
  serverUnrollScript: CSVMultisigTapscript.Type,
): UnsignedOffchainTx {
  return buildOffchainTx(inputs, outputs, serverUnrollScript)
}

export function mergeSignedTransactions(base: Transaction, signed: Transaction[]): Transaction {
  const merged = Transaction.fromPSBT(base.toPSBT())
  for (const tx of signed) {
    merged.combine(tx)
  }
  return merged
}

export async function signOffchainTx(
  unsigned: UnsignedOffchainTx,
  identity: Identity,
  inputIndexes?: number[],
): Promise<SignedOffchainTx> {
  const arkTx = await identity.sign(unsigned.arkTx.clone(), inputIndexes)
  const checkpoints = await Promise.all(
    unsigned.checkpoints.map(async (checkpoint, index) => {
      if (inputIndexes && !inputIndexes.includes(index)) return checkpoint.clone()
      return identity.sign(checkpoint.clone(), [0])
    }),
  )
  return {
    arkTx,
    checkpoints,
    arkTxPsbt: encodePsbt(arkTx),
    checkpointPsbts: checkpoints.map(encodePsbt),
  }
}

export async function signWithIdentities(
  unsigned: UnsignedOffchainTx,
  signers: Array<{ identity: Identity; inputIndexes: number[] }>,
): Promise<SignedOffchainTx> {
  const signedArk: Transaction[] = []
  const checkpointBuckets: Transaction[][] = unsigned.checkpoints.map((checkpoint) => [checkpoint.clone()])
  for (const signer of signers) {
    signedArk.push(await signer.identity.sign(unsigned.arkTx.clone(), signer.inputIndexes))
    for (const index of signer.inputIndexes) {
      checkpointBuckets[index].push(await signer.identity.sign(unsigned.checkpoints[index].clone(), [0]))
    }
  }
  const arkTx = mergeSignedTransactions(unsigned.arkTx, signedArk)
  const checkpoints = checkpointBuckets.map((bucket, index) =>
    mergeSignedTransactions(unsigned.checkpoints[index], bucket),
  )
  return {
    arkTx,
    checkpoints,
    arkTxPsbt: encodePsbt(arkTx),
    checkpointPsbts: checkpoints.map(encodePsbt),
  }
}

export function signedOffchainFromPsbts(input: {
  unsigned: UnsignedOffchainTx
  arkTxPsbt: string
  checkpointPsbts: string[]
}): SignedOffchainTx {
  const arkTx = mergeSignedTransactions(input.unsigned.arkTx, [decodePsbt(input.arkTxPsbt)])
  const checkpoints = input.unsigned.checkpoints.map((checkpoint, index) => {
    const signed = input.checkpointPsbts[index]
    return signed ? mergeSignedTransactions(checkpoint, [decodePsbt(signed)]) : checkpoint.clone()
  })
  return {
    arkTx,
    checkpoints,
    arkTxPsbt: encodePsbt(arkTx),
    checkpointPsbts: checkpoints.map(encodePsbt),
  }
}

export function combineSignedOffchainTx(
  unsigned: UnsignedOffchainTx,
  parts: SignedOffchainTx[],
): SignedOffchainTx {
  const arkTx = mergeSignedTransactions(
    unsigned.arkTx,
    parts.map((part) => part.arkTx),
  )
  const checkpoints = unsigned.checkpoints.map((checkpoint, index) =>
    mergeSignedTransactions(
      checkpoint,
      parts.map((part) => part.checkpoints[index]).filter((item): item is Transaction => Boolean(item)),
    ),
  )
  return {
    arkTx,
    checkpoints,
    arkTxPsbt: encodePsbt(arkTx),
    checkpointPsbts: checkpoints.map(encodePsbt),
  }
}

const ARK_TXID = /^[0-9a-f]{64}$/i
const DUPLICATED_OFFCHAIN_TX = /duplicated\s+offchain\s+tx\s+([0-9a-f]{64})(?![0-9a-f])/i

function errorMessages(error: unknown, depth = 0): string[] {
  if (depth > 4 || error == null) return []
  if (typeof error === 'string') return [error]
  if (error instanceof Error) {
    const parts = [error.message]
    if (error.name && error.name !== 'Error') parts.push(`${error.name}: ${error.message}`)
    return [...parts, ...errorMessages(error.cause, depth + 1)]
  }
  if (typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return [error.message]
  }
  return [String(error)]
}

function isAlreadyFinalizedError(error: unknown): boolean {
  return errorMessages(error).some((message) => /already\s+finali[sz]ed/i.test(message))
}

/**
 * Arkade rejects a retry of an already-accepted offchain tx with
 * `INVALID_ARK_PSBT (1): duplicated offchain tx <txid>`. The SDK may also
 * surface the inner ArkError message alone. Return the 64-hex txid when present.
 */
export function extractDuplicatedOffchainTxid(error: unknown): string | null {
  for (const message of errorMessages(error)) {
    const match = message.match(DUPLICATED_OFFCHAIN_TX)
    const txid = match?.[1]
    if (txid && ARK_TXID.test(txid)) return txid.toLowerCase()
  }
  return null
}

function signedArkTxid(signed: SignedOffchainTx): string | null {
  const candidates = [signed.arkTx?.id]
  try {
    candidates.push(decodePsbt(signed.arkTxPsbt).id)
  } catch {
    // The in-memory arkTx is the primary source; PSBT decode is a fallback.
  }
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && ARK_TXID.test(candidate)) return candidate.toLowerCase()
  }
  return null
}

function isIdempotentFinalizeError(error: unknown, arkTxid: string): boolean {
  if (isAlreadyFinalizedError(error)) return true
  const duplicated = extractDuplicatedOffchainTxid(error)
  return Boolean(duplicated && duplicated === arkTxid.toLowerCase())
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false
  for (let index = 0; index < left.byteLength; index++) {
    if (left[index] !== right[index]) return false
  }
  return true
}

function checkpointHasUserSignatures(tx: Transaction): boolean {
  for (let index = 0; index < tx.inputsLength; index++) {
    const input = tx.getInput(index)
    if ((input.tapScriptSig?.length ?? 0) > 0) return true
    if ((input.partialSig?.length ?? 0) > 0) return true
  }
  return false
}

function copyMissingCheckpointSignatures(operator: Transaction, local: Transaction): Transaction {
  const merged = operator.clone()
  const inputCount = Math.min(merged.inputsLength, local.inputsLength)
  for (let index = 0; index < inputCount; index++) {
    const operatorInput = merged.getInput(index)
    const localInput = local.getInput(index)
    const missingTapScriptSig = (localInput.tapScriptSig ?? []).filter(([localKey]) => {
      return !(operatorInput.tapScriptSig ?? []).some(
        ([operatorKey]) =>
          bytesEqual(operatorKey.pubKey, localKey.pubKey) && bytesEqual(operatorKey.leafHash, localKey.leafHash),
      )
    })
    const missingPartialSig = (localInput.partialSig ?? []).filter(([localPubKey]) => {
      return !(operatorInput.partialSig ?? []).some(([operatorPubKey]) => bytesEqual(operatorPubKey, localPubKey))
    })
    if (missingTapScriptSig.length === 0 && missingPartialSig.length === 0) continue
    merged.updateInput(index, {
      ...(missingTapScriptSig.length > 0 ? { tapScriptSig: missingTapScriptSig } : {}),
      ...(missingPartialSig.length > 0 ? { partialSig: missingPartialSig } : {}),
    })
  }
  return merged
}

function checkpointPsbtForFinalize(serverPsbt: string, local: Transaction | undefined): string {
  // Live arkd can return a checkpoint whose proprietary Arkade taptree unknown
  // field differs from the locally built checkpoint. Blind combine() then throws
  // keyMap(unknown) before finalizeTx can run.
  if (!local || !checkpointHasUserSignatures(local)) return serverPsbt
  return encodePsbt(copyMissingCheckpointSignatures(decodePsbt(serverPsbt), local))
}

async function finalizeAcceptedOffchainTx(input: {
  provider: Pick<OperatorProvider, 'finalizeTx'>
  signed: SignedOffchainTx
  arkTxid: string
  checkpointPsbts: string[]
}): Promise<void> {
  if (input.checkpointPsbts.length === 0) return
  const finalized = input.checkpointPsbts.map((serverPsbt, index) =>
    checkpointPsbtForFinalize(serverPsbt, input.signed.checkpoints[index]),
  )
  try {
    await input.provider.finalizeTx(input.arkTxid, finalized)
  } catch (error) {
    // Cooperative one-shot spends can already be finalized when submitTx returns.
    // A retry after a dropped HTTP response can also see duplicated/already-finalized.
    if (!isIdempotentFinalizeError(error, input.arkTxid)) throw error
  }
}

export async function submitSignedOffchainTx(input: {
  provider: Pick<OperatorProvider, 'submitTx' | 'finalizeTx'>
  signed: SignedOffchainTx
}): Promise<string> {
  let arkTxid: string
  let signedCheckpointTxs: string[]
  try {
    const response = await input.provider.submitTx(input.signed.arkTxPsbt, input.signed.checkpointPsbts)
    // Live arkd always returns finalArkTx from submitTx. That only means the operator
    // accepted and co-signed the Ark tx. Unsigned arkadeOnlyLeaf checkpoints still
    // need finalizeTx with the operator-signed checkpoints.
    arkTxid = response.arkTxid
    signedCheckpointTxs = response.signedCheckpointTxs ?? []
  } catch (error) {
    const duplicatedTxid = extractDuplicatedOffchainTxid(error)
    const expectedTxid = signedArkTxid(input.signed)
    // A dropped submitTx response leaves the operator holding this exact tx.
    // Treat a matching duplicate as success so settlement can record the txid.
    if (!duplicatedTxid || !expectedTxid || duplicatedTxid !== expectedTxid) throw error
    arkTxid = duplicatedTxid
    signedCheckpointTxs = input.signed.checkpointPsbts
  }
  await finalizeAcceptedOffchainTx({
    provider: input.provider,
    signed: input.signed,
    arkTxid,
    checkpointPsbts: signedCheckpointTxs,
  })
  return arkTxid
}

export function operatorProviderFor(operatorUrl: string): RestOperatorProvider {
  return new RestOperatorProvider(operatorUrl)
}

export function countTapScriptSigs(tx: Transaction, inputIndex = 0): number {
  return tx.getInput(inputIndex).tapScriptSig?.length ?? 0
}
