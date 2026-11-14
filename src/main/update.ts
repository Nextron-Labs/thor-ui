import fs from 'node:fs'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { formatBytes } from '../shared/format'
import { freeBytes, httpFetch, withTimeout } from './http'
import { reason, SetupError } from './portal'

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

/** THOR UI needs THOR 11. Which pre-releases count is up to the channel (the development channel has them). */
export const THOR_VERSION = '^11.0.0-0'

/**
 * thor-util's `--techpreview` (the default) asks for channel=techpreview; its hidden `--dev` asks for channel=development,
 * the development version of the tech preview. While THOR 11 is not in the tech preview itself, only the development release has it.
 * The channel is the user's choice: nothing falls back from one to the other.
 */
export const channelFor = (development: boolean) => ({ channel: development ? 'development' : 'techpreview', version: THOR_VERSION })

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
  /** The development release of the tech preview (channel development) instead of the tech preview channel. */
  development?: boolean
  onProgress?: (done: number, total?: number) => void
  signal?: AbortSignal
}

/**
 * Before a license is issued on a contract: whether the update server can be reached at all. A license is spent the moment it is
 * issued, and the download that needs it comes afterwards (audit M-20); a proxy or a firewall that keeps the update server away is the
 * likely failure and can be found out first. Any HTTP answer counts: only a connection that fails does not.
 */
export async function checkUpdateServer(base: string, signal?: AbortSignal, timeoutMs = 20_000): Promise<void> {
  const t = withTimeout(signal, timeoutMs)
  try {
    const r = await httpFetch(new URL('/', base), { method: 'HEAD', signal: t.signal })
    await r.arrayBuffer().catch(() => undefined)
  } catch (e) {
    if (signal?.aborted) throw e
    const why = t.timedOut() ? `no answer within ${Math.round(timeoutMs / 1000)} seconds` : reason(e)
    throw new SetupError(`The update server ${new URL(base).host} cannot be reached (${why}), so THOR could not be downloaded. No license was issued.`)
  }
}

/** What the update server answers when it does not hand out this download for this license: the next one is tried. */
const REFUSED = new Set([401, 403, 404])

/**
 * Downloads the first product that the license is accepted for (THOR, then THOR Lite) from the chosen channel as a ZIP with the
 * current signatures included, to `dest`.
 */
export async function downloadProgram(o: DownloadOptions): Promise<DownloadedProgram> {
  const refused: string[] = []
  {
    const { channel, version } = channelFor(!!o.development)
    for (const p of o.products) {
      const url = new URL('/api/v2/products/download', o.base)
      url.search = new URLSearchParams({ product: p.product, channel, version, with: p.signatures, lic: o.lic }).toString()
      let r: Response
      try {
        r = await httpFetch(url, { signal: o.signal })
      } catch (e) {
        if (o.signal?.aborted) throw e
        throw new SetupError(`The update server could not be reached (${reason(e)}).`)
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
      // The package is unpacked next to it afterwards: room for both, roughly.
      const free = freeBytes(path.dirname(o.dest))
      if (total && free !== undefined && free < total * 4) {
        await r.body.cancel().catch(() => undefined)
        throw new SetupError(`There is not enough free disk space for THOR: the download is ${formatBytes(total)} and needs about ${formatBytes(total * 4)} with its unpacked files; ${formatBytes(free)} are free on that drive.`)
      }
      let done = 0
      const count = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          done += chunk.length
          o.onProgress?.(done, total)
          cb(null, chunk)
        }
      })
      try {
        await pipeline(Readable.fromWeb(r.body as never), count, fs.createWriteStream(o.dest), { signal: o.signal })
      } catch (e) {
        if (o.signal?.aborted) throw e
        // Node says "terminated" for a connection that broke off (audit L-67).
        throw new SetupError(`The download from the update server stopped before it was complete (${reason(e)}${total ? `, after ${formatBytes(done)} of ${formatBytes(total)}` : ''}). Try again.`)
      }
      if (total && done < total) throw new SetupError(`The download from the update server stopped before it was complete (${formatBytes(done)} of ${formatBytes(total)}). Try again.`)
      return { product: p.product, name: r.headers.get('x-pretty-name') ?? undefined, version: r.headers.get('x-version') ?? undefined, channel }
    }
  }
  throw new SetupError(
    `The update server has no THOR 11 for this license in the ${o.development ? 'development release' : 'tech preview'}. It answered:\n${refused.map((s) => `• ${s}`).join('\n')}` +
      (o.development ? '' : '\nIf THOR 11 is not in the tech preview yet, tick “Development release” and try again.')
  )
}
