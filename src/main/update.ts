import fs from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { SetupError } from './portal'

export const UPDATE_URL = 'https://update1.nextron-systems.com'

export interface ProductChoice {
  /** The update server's product name, e.g. thor-macos. */
  product: string
  /** The signatures that go with it. */
  signatures: string
}

/**
 * The THOR editions this computer can run, in the order they are tried: the license decides which one the update server hands out,
 * and a license can be checked without a THOR (or thor-util) only by asking for a download with its hash.
 */
export function thorProducts(platform: NodeJS.Platform, arch: string): ProductChoice[] {
  const arm = arch === 'arm64'
  const os = platform === 'win32' ? (arm ? 'windows-arm' : 'windows') : platform === 'darwin' ? 'macos' : platform === 'linux' ? (arm ? 'linux-arm' : 'linux') : undefined
  if (!os) throw new SetupError(`There is no THOR download for ${platform}.`)
  return [
    { product: `thor-${os}`, signatures: 'signatures-thor' },
    { product: `thor-lite-${os}`, signatures: 'signatures-thor-lite' }
  ]
}

/**
 * The Forensic Lab needs THOR 11. Tech preview comes first (THOR, then THOR Lite). While THOR 11 is only in development, that
 * channel is the last resort; THOR Lite has no tech preview channel, so its first attempt is expected to be refused.
 */
export const CHANNELS = [
  { channel: 'techpreview', version: '^11.0.0-0' },
  { channel: 'development', version: '^11.0.0-0' }
]

export interface DownloadedProgram {
  product: string
  /** The server's display name, e.g. "THOR Lite for MacOS". */
  name?: string
  version?: string
  channel: string
}

export interface DownloadOptions {
  base: string
  /** MD5 hash of the license file. */
  lic: string
  products: ProductChoice[]
  dest: string
  channels?: { channel: string; version: string }[]
  onProgress?: (done: number, total?: number) => void
  signal?: AbortSignal
}

/** What the update server answers when it does not hand out this download for this license: the next one is tried. */
const REFUSED = new Set([401, 403, 404])

/**
 * Downloads the first product that the license is accepted for (all THOR editions on the tech preview channel, then on
 * development) as a ZIP with the current signatures included, to `dest`.
 */
export async function downloadProgram(o: DownloadOptions): Promise<DownloadedProgram> {
  const refused: string[] = []
  for (const { channel, version } of o.channels ?? CHANNELS) {
    for (const p of o.products) {
      const url = new URL('/api/v2/products/download', o.base)
      url.search = new URLSearchParams({ product: p.product, channel, version, with: p.signatures, lic: o.lic }).toString()
      let r: Response
      try {
        r = await fetch(url, { signal: o.signal })
      } catch (e) {
        if (o.signal?.aborted) throw e
        throw new SetupError(`The update server could not be reached (${(e as Error).message}).`)
      }
      if (!r.ok) {
        const body = (await r.json().catch(() => undefined)) as { message?: string; detailed?: string } | undefined
        const why = [body?.message, body?.detailed].filter(Boolean).join(': ') || String(r.status)
        if (!REFUSED.has(r.status)) throw new SetupError(`The update server answered ${r.status}${why !== String(r.status) ? `: ${why}` : ''}.`)
        refused.push(`${p.product} (${channel}): ${why}`)
        continue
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
      return { product: p.product, name: r.headers.get('x-pretty-name') ?? undefined, version: r.headers.get('x-version') ?? undefined, channel }
    }
  }
  throw new SetupError(`The update server has no THOR 11 for this license. It answered:\n${refused.map((s) => `• ${s}`).join('\n')}`)
}
