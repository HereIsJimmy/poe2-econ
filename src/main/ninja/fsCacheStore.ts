import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isCacheEntryFor, type CacheEntry, type CacheStore } from '@shared/ninja/client'

/** One JSON file per URL in `dir`, named after the SHA-1 of the URL. Writes are atomic (tmp + rename). */
export class FsCacheStore implements CacheStore {
  constructor(private readonly dir: string) {}

  private pathFor(url: string): string {
    return join(this.dir, `${createHash('sha1').update(url).digest('hex')}.json`)
  }

  async read(url: string): Promise<CacheEntry | null> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.pathFor(url), 'utf8'))
      if (isCacheEntryFor(parsed, url)) return parsed
    } catch {
      /* no usable disk cache */
    }
    return null
  }

  async write(entry: CacheEntry): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    const file = this.pathFor(entry.url)
    const tmp = `${file}.tmp`
    await writeFile(tmp, JSON.stringify(entry))
    await rename(tmp, file)
  }

  /** The disk layout has one file per URL, so a touch is a read-modify-write of that file. */
  async touch(url: string, fetchedAt: number): Promise<void> {
    const current = await this.read(url)
    if (current) await this.write({ ...current, fetchedAt })
  }
}
