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
