import fs from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { SetupError } from './portal'

export const UPDATE_URL = 'https://update1.nextron-systems.com'

/** The update server's product name for THOR on this computer. */
export function thorProduct(platform: NodeJS.Platform, arch: string): string {
  const arm = arch === 'arm64'
  if (platform === 'win32') return arm ? 'thor-windows-arm' : 'thor-windows'
  if (platform === 'darwin') return 'thor-macos'
  if (platform === 'linux') return arm ? 'thor-linux-arm' : 'thor-linux'
  throw new SetupError(`There is no THOR download for ${platform}.`)
}

/**
 * The Forensic Lab needs THOR 11. While it is not released, it is only on the development channel (stable is still 10.x), so the
 * stable channel is asked first and the development channel is the fallback.
 */
export const THOR11_SOURCES = [
  { channel: 'stable', version: '^11.0.0' },
  { channel: 'development', version: '^11.0.0-0' }
]

export interface DownloadOptions {
  base: string
  /** MD5 hash of the license file. */
  lic: string
  product: string
  dest: string
  sources?: { channel: string; version: string }[]
  onProgress?: (done: number, total?: number) => void
  signal?: AbortSignal
}

/** Downloads the product as a ZIP, with the current signatures included, to `dest`. */
export async function downloadProgram(o: DownloadOptions): Promise<{ version?: string; channel: string }> {
  for (const src of o.sources ?? THOR11_SOURCES) {
    const url = new URL('/api/v2/products/download', o.base)
    url.search = new URLSearchParams({ product: o.product, channel: src.channel, version: src.version, with: 'signatures-thor', lic: o.lic }).toString()
    let r: Response
    try {
      r = await fetch(url, { signal: o.signal })
    } catch (e) {
      if (o.signal?.aborted) throw e
      throw new SetupError(`The update server could not be reached (${(e as Error).message}).`)
    }
    if (r.status === 404) {
      await r.body?.cancel()
      continue
    }
    if (!r.ok) {
      const body = (await r.json().catch(() => undefined)) as { message?: string; detailed?: string } | undefined
      const why = [body?.message, body?.detailed].filter(Boolean).join(': ')
      if (r.status === 401) throw new SetupError(`The update server did not accept the license${why ? ` (${why})` : ''}.`)
      throw new SetupError(`The update server answered ${r.status}${why ? `: ${why}` : ''}.`)
    }
    if (!r.body) throw new SetupError('The update server sent no data.')
    const total = Number(r.headers.get('content-length')) || undefined
    let done = 0
    const count = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        done += chunk.length
        o.onProgress?.(done, total)
        cb(null, chunk)
      }
    })
    await pipeline(Readable.fromWeb(r.body as never), count, fs.createWriteStream(o.dest), { signal: o.signal })
    return { version: r.headers.get('x-version') ?? undefined, channel: src.channel }
  }
  throw new SetupError(`The update server has no THOR 11 for ${o.product}.`)
}
