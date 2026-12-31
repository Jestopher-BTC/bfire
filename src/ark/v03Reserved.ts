/** Coins that a v0.3 lock still needs. Empty until the v0.3 desk is running. */
let reserved = new Set<string>()

export function reservedV03Coins(): ReadonlySet<string> {
  return reserved
}

export function setReservedV03Coins(keys: Iterable<string>): void {
  reserved = new Set(keys)
}

export function clearReservedV03Coins(): void {
  reserved = new Set()
}

/** Same array when nothing is reserved, so every spend path stays byte-for-byte the same. */
export function coinsFreeForWallet<T extends { txid: string; vout: number }>(vtxos: T[]): T[] {
  if (reserved.size === 0) return vtxos
  return vtxos.filter((vtxo) => !reserved.has(`${vtxo.txid}:${vtxo.vout}`))
}
