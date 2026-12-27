export type VaultLock = 'none' | 'passphrase'
export type VaultKdfAlg = 'pbkdf2-sha256' | 'argon2id'

export interface VaultPendingSwap {
  id: string
  direction: 'in' | 'out'
  invoice?: string
  amountSats: number
  netSats?: number
  preimageHash?: string
  refundLocktime?: number
  status: string
  createdAt: number
  updatedAt: number
}

export interface VaultTradeArkBackup {
  tradeId: string
  ciphertext: string
  createdAt: number
}

export interface VaultRecovery {
  pendingSwaps?: VaultPendingSwap[]
  tradeArkBackups?: VaultTradeArkBackup[]
}

export interface VaultSecrets {
  tradeSecretHex: string
  arkSeedHex: string
  createdAt: number
  rotatedFrom?: string
  recovery?: VaultRecovery
}

export interface VaultKdf {
  alg: VaultKdfAlg
  iterations?: number
  m?: number
  t?: number
  p?: number
  salt: string
}

export interface VaultEnvelopeV2 {
  v: 2
  lock: VaultLock
  kdf?: VaultKdf
  iv?: string
  secrets: VaultSecrets | string
}

export const VAULT_VERSION = 2 as const
/** OWASP guidance for PBKDF2-HMAC-SHA256. Each vault stores its own count, so older vaults still open. */
export const DEFAULT_PBKDF2_ITERATIONS = 600_000
const HEX_SECRET = /^[0-9a-f]{64}$/i
const AES_GCM_IV_BYTES = 12
const PBKDF2_SALT_BYTES = 16
const AES_KEY_BITS = 256

export class WrongPassphraseError extends Error {
  readonly code = 'wrong_passphrase' as const
  constructor(message = 'That passphrase did not unlock this vault.') {
    super(message)
    this.name = 'WrongPassphraseError'
  }
}

export class TamperedVaultError extends Error {
  readonly code = 'tampered_vault' as const
  constructor(message = 'This vault could not be opened. The encrypted record looks damaged.') {
    super(message)
    this.name = 'TamperedVaultError'
  }
}

export class VaultFormatError extends Error {
  readonly code = 'vault_format' as const
  constructor(message = 'This vault record is not a BFire v2 vault.') {
    super(message)
    this.name = 'VaultFormatError'
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  return bytes
}

function asBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy
}

function isHexSecret(value: unknown): value is string {
  return typeof value === 'string' && HEX_SECRET.test(value)
}

export function isVaultSecrets(value: unknown): value is VaultSecrets {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  if (!isHexSecret(record.tradeSecretHex) || !isHexSecret(record.arkSeedHex)) return false
  if (typeof record.createdAt !== 'number' || !Number.isFinite(record.createdAt)) return false
  if (record.rotatedFrom != null && typeof record.rotatedFrom !== 'string') return false
  if (record.recovery != null && (typeof record.recovery !== 'object' || Array.isArray(record.recovery))) return false
  return true
}

function normalizeRecovery(value: unknown): VaultRecovery | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const pendingSwaps = Array.isArray(record.pendingSwaps)
    ? record.pendingSwaps.filter((item): item is VaultPendingSwap => {
        if (!item || typeof item !== 'object') return false
        const swap = item as Record<string, unknown>
        return typeof swap.id === 'string' && (swap.direction === 'in' || swap.direction === 'out')
      })
    : undefined
  const tradeArkBackups = Array.isArray(record.tradeArkBackups)
    ? record.tradeArkBackups.filter((item): item is VaultTradeArkBackup => {
        if (!item || typeof item !== 'object') return false
        const backup = item as Record<string, unknown>
        return typeof backup.tradeId === 'string' && typeof backup.ciphertext === 'string'
      })
    : undefined
  if (!pendingSwaps?.length && !tradeArkBackups?.length) return undefined
  return {
    ...(pendingSwaps?.length ? { pendingSwaps } : {}),
    ...(tradeArkBackups?.length ? { tradeArkBackups } : {}),
  }
}

function secretsFromRecord(secrets: VaultSecrets): VaultSecrets {
  return {
    tradeSecretHex: secrets.tradeSecretHex.toLowerCase(),
    arkSeedHex: secrets.arkSeedHex.toLowerCase(),
    createdAt: secrets.createdAt,
    ...(secrets.rotatedFrom ? { rotatedFrom: secrets.rotatedFrom } : {}),
    ...(normalizeRecovery(secrets.recovery) ? { recovery: normalizeRecovery(secrets.recovery) } : {}),
  }
}

export function parseVaultEnvelope(value: unknown): VaultEnvelopeV2 {
  if (!value || typeof value !== 'object') throw new VaultFormatError()
  const record = value as Record<string, unknown>
  if (record.v !== 2) throw new VaultFormatError()
  if (record.lock !== 'none' && record.lock !== 'passphrase') throw new VaultFormatError()
  if (record.lock === 'none') {
    if (!isVaultSecrets(record.secrets)) throw new VaultFormatError('This vault is missing its trade key.')
    return {
      v: 2,
      lock: 'none',
      secrets: secretsFromRecord(record.secrets),
    }
  }
  if (typeof record.secrets !== 'string' || !record.secrets) throw new VaultFormatError()
  if (typeof record.iv !== 'string' || !record.iv) throw new VaultFormatError()
  const kdf = record.kdf
  if (!kdf || typeof kdf !== 'object') throw new VaultFormatError()
  const kdfRecord = kdf as Record<string, unknown>
  if (kdfRecord.alg !== 'pbkdf2-sha256' && kdfRecord.alg !== 'argon2id') throw new VaultFormatError()
  if (typeof kdfRecord.salt !== 'string' || !kdfRecord.salt) throw new VaultFormatError()
  return {
    v: 2,
    lock: 'passphrase',
    kdf: {
      alg: kdfRecord.alg,
      salt: kdfRecord.salt,
      ...(typeof kdfRecord.iterations === 'number' ? { iterations: kdfRecord.iterations } : {}),
      ...(typeof kdfRecord.m === 'number' ? { m: kdfRecord.m } : {}),
      ...(typeof kdfRecord.t === 'number' ? { t: kdfRecord.t } : {}),
      ...(typeof kdfRecord.p === 'number' ? { p: kdfRecord.p } : {}),
    },
    iv: record.iv,
    secrets: record.secrets,
  }
}

async function derivePassphraseKey(passphrase: string, kdf: VaultKdf): Promise<CryptoKey> {
  if (kdf.alg === 'argon2id') {
    throw new VaultFormatError('This vault uses Argon2id, which this browser build does not open yet. Use a PBKDF2 vault.')
  }
  const iterations = kdf.iterations && kdf.iterations > 0 ? kdf.iterations : DEFAULT_PBKDF2_ITERATIONS
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, [
    'deriveKey',
  ])
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: asBufferSource(base64ToBytes(kdf.salt)),
      iterations,
    },
    material,
    { name: 'AES-GCM', length: AES_KEY_BITS },
    false,
    ['encrypt', 'decrypt'],
  )
}

function encodeSecrets(secrets: VaultSecrets): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      tradeSecretHex: secrets.tradeSecretHex.toLowerCase(),
      arkSeedHex: secrets.arkSeedHex.toLowerCase(),
      createdAt: secrets.createdAt,
      ...(secrets.rotatedFrom ? { rotatedFrom: secrets.rotatedFrom } : {}),
      ...(normalizeRecovery(secrets.recovery) ? { recovery: normalizeRecovery(secrets.recovery) } : {}),
    }),
  )
}

function decodeSecrets(bytes: ArrayBuffer): VaultSecrets {
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw new TamperedVaultError()
  }
  if (!isVaultSecrets(parsed)) throw new TamperedVaultError()
  return {
    tradeSecretHex: parsed.tradeSecretHex.toLowerCase(),
    arkSeedHex: parsed.arkSeedHex.toLowerCase(),
    createdAt: parsed.createdAt,
    ...(parsed.rotatedFrom ? { rotatedFrom: parsed.rotatedFrom } : {}),
    ...(normalizeRecovery(parsed.recovery) ? { recovery: normalizeRecovery(parsed.recovery) } : {}),
  }
}

export async function lockVaultSecrets(
  secrets: VaultSecrets,
  options?: { passphrase?: string; iterations?: number },
): Promise<VaultEnvelopeV2> {
  if (!isVaultSecrets(secrets)) throw new VaultFormatError('Vault secrets are incomplete.')
  const passphrase = options?.passphrase?.trim() ?? ''
  if (!passphrase) {
    return {
      v: 2,
      lock: 'none',
      secrets: {
        tradeSecretHex: secrets.tradeSecretHex.toLowerCase(),
        arkSeedHex: secrets.arkSeedHex.toLowerCase(),
        createdAt: secrets.createdAt,
        ...(secrets.rotatedFrom ? { rotatedFrom: secrets.rotatedFrom } : {}),
        ...(normalizeRecovery(secrets.recovery) ? { recovery: normalizeRecovery(secrets.recovery) } : {}),
      },
    }
  }

  const salt = randomBytes(PBKDF2_SALT_BYTES)
  const iv = randomBytes(AES_GCM_IV_BYTES)
  const kdf: VaultKdf = {
    alg: 'pbkdf2-sha256',
    iterations: options?.iterations && options.iterations > 0 ? options.iterations : DEFAULT_PBKDF2_ITERATIONS,
    salt: bytesToBase64(salt),
  }
  const key = await derivePassphraseKey(passphrase, kdf)
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, asBufferSource(encodeSecrets(secrets)))
  return {
    v: 2,
    lock: 'passphrase',
    kdf,
    iv: bytesToBase64(iv),
    secrets: bytesToBase64(new Uint8Array(ciphertext)),
  }
}

export async function unlockVaultSecrets(envelope: VaultEnvelopeV2, passphrase?: string): Promise<VaultSecrets> {
  const parsed = parseVaultEnvelope(envelope)
  if (parsed.lock === 'none') {
    if (!isVaultSecrets(parsed.secrets)) throw new VaultFormatError()
    return parsed.secrets
  }
  const secret = passphrase ?? ''
  if (!secret) throw new WrongPassphraseError('Enter the vault passphrase to unlock this account.')
  if (!parsed.kdf || !parsed.iv || typeof parsed.secrets !== 'string') throw new VaultFormatError()
  try {
    const key = await derivePassphraseKey(secret, parsed.kdf)
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: asBufferSource(base64ToBytes(parsed.iv)) },
      key,
      asBufferSource(base64ToBytes(parsed.secrets)),
    )
    return decodeSecrets(plain)
  } catch (error) {
    if (error instanceof VaultFormatError || error instanceof TamperedVaultError) throw error
    throw new WrongPassphraseError()
  }
}

export function vaultEnvelopeJson(envelope: VaultEnvelopeV2): string {
  return JSON.stringify(parseVaultEnvelope(envelope))
}
