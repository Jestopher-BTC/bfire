import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CACHE_TTL_MS, DISK_CACHE_MAX_BYTES, MEMORY_CACHE_MAX_BYTES } from './config.ts'

interface MemoryEntry {
  value: Buffer
  bytes: number
  expiresAt: number
}

export class MemoryLru {
  private readonly entries = new Map<string, MemoryEntry>()
  private bytes = 0

  constructor(
    private readonly maxBytes = MEMORY_CACHE_MAX_BYTES,
    private readonly ttlMs = CACHE_TTL_MS,
  ) {}

  get sizeBytes(): number {
    return this.bytes
  }

  get(key: string, now = Date.now()): Buffer | null {
    const entry = this.entries.get(key)
    if (!entry) return null
    if (entry.expiresAt <= now) {
      this.delete(key)
      return null
    }
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.value
  }

  set(key: string, value: Buffer, now = Date.now()): void {
    this.delete(key)
    const bytes = value.byteLength
    if (bytes > this.maxBytes) return
    this.entries.set(key, { value, bytes, expiresAt: now + this.ttlMs })
    this.bytes += bytes
    this.evict()
  }

  delete(key: string): void {
    const entry = this.entries.get(key)
    if (!entry) return
    this.entries.delete(key)
    this.bytes -= entry.bytes
  }

  private evict(): void {
    while (this.bytes > this.maxBytes) {
      const oldest = this.entries.keys().next().value
      if (oldest == null) break
      this.delete(oldest)
    }
  }
}

export class DiskCache {
  constructor(
    readonly dir: string,
    private readonly maxBytes = DISK_CACHE_MAX_BYTES,
    private readonly ttlMs = CACHE_TTL_MS,
  ) {}

  pathFor(key: string): string {
    const hash = createHash('sha256').update(key).digest('hex')
    return join(this.dir, hash)
  }

  async ensure(): Promise<void> {
    await mkdir(this.dir, { recursive: true })
  }

  async get(key: string, now = Date.now()): Promise<Buffer | null> {
    const path = this.pathFor(key)
    try {
      const info = await stat(path)
      if (now - info.mtimeMs > this.ttlMs) {
        await rm(path, { force: true })
        return null
      }
      return await readFile(path)
    } catch {
      return null
    }
  }

  async set(key: string, value: Buffer): Promise<void> {
    await this.ensure()
    await writeFile(this.pathFor(key), value)
    await this.enforceCap()
  }

  async enforceCap(): Promise<void> {
    let files: { path: string; bytes: number; mtimeMs: number }[] = []
    try {
      const names = await readdir(this.dir)
      files = (
        await Promise.all(
          names.map(async (name) => {
            const path = join(this.dir, name)
            try {
              const info = await stat(path)
              if (!info.isFile()) return null
              return { path, bytes: info.size, mtimeMs: info.mtimeMs }
            } catch {
              return null
            }
          }),
        )
      ).filter((item): item is { path: string; bytes: number; mtimeMs: number } => Boolean(item))
    } catch {
      return
    }
    let total = files.reduce((sum, file) => sum + file.bytes, 0)
    files.sort((a, b) => a.mtimeMs - b.mtimeMs)
    for (const file of files) {
      if (total <= this.maxBytes) break
      await rm(file.path, { force: true })
      total -= file.bytes
    }
  }
}

export class CombinedCache {
  constructor(
    readonly memory: MemoryLru,
    readonly disk: DiskCache,
  ) {}

  async get(key: string): Promise<Buffer | null> {
    const hot = this.memory.get(key)
    if (hot) return hot
    const cold = await this.disk.get(key)
    if (cold) this.memory.set(key, cold)
    return cold
  }

  async set(key: string, value: Buffer): Promise<void> {
    this.memory.set(key, value)
    await this.disk.set(key, value)
  }
}

export class SingleFlight {
  private readonly inflight = new Map<string, Promise<unknown>>()
  private chain: Promise<void> = Promise.resolve()
  private activeRenders = 0
  maxConcurrentRendersSeen = 0

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key)
    if (existing) return existing as Promise<T>
    const pending = fn().finally(() => {
      this.inflight.delete(key)
    })
    this.inflight.set(key, pending)
    return pending
  }

  async render<T>(fn: () => Promise<T>): Promise<T> {
    let release: () => void = () => {}
    const previous = this.chain
    this.chain = new Promise<void>((resolve) => {
      release = resolve
    })
    await previous
    this.activeRenders += 1
    this.maxConcurrentRendersSeen = Math.max(this.maxConcurrentRendersSeen, this.activeRenders)
    try {
      return await fn()
    } finally {
      this.activeRenders -= 1
      release()
    }
  }
}
