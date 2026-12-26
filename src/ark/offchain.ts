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

function isAlreadyFinalizedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /already\s+finali[sz]ed/i.test(message)
}

export async function submitSignedOffchainTx(input: {
  provider: Pick<OperatorProvider, 'submitTx' | 'finalizeTx'>
  signed: SignedOffchainTx
}): Promise<string> {
  const response = await input.provider.submitTx(input.signed.arkTxPsbt, input.signed.checkpointPsbts)
  // Live arkd always returns finalArkTx from submitTx. That only means the operator
  // accepted and co-signed the Ark tx. Unsigned arkadeOnlyLeaf checkpoints still
  // need finalizeTx with the operator-signed checkpoints.
  const signedCheckpointTxs = response.signedCheckpointTxs ?? []
  if (signedCheckpointTxs.length === 0) {
    return response.arkTxid
  }
  const finalized = signedCheckpointTxs.map((serverPsbt, index) => {
    const server = decodePsbt(serverPsbt)
    const local = input.signed.checkpoints[index]
    if (local) server.combine(local)
    return encodePsbt(server)
  })
  try {
    await input.provider.finalizeTx(response.arkTxid, finalized)
  } catch (error) {
    // Cooperative one-shot spends can already be finalized when submitTx returns.
    if (!isAlreadyFinalizedError(error)) throw error
  }
  return response.arkTxid
}

export function operatorProviderFor(operatorUrl: string): RestOperatorProvider {
  return new RestOperatorProvider(operatorUrl)
}

export function countTapScriptSigs(tx: Transaction, inputIndex = 0): number {
  return tx.getInput(inputIndex).tapScriptSig?.length ?? 0
}
