import fs from 'node:fs'
import path from 'node:path'

/**
 * Requests to the Customer Portal and the update server. The application uses Electron's `net.fetch` (set in index.ts), which goes
 * through the system's proxy and trusts the system's certificate store, as a browser does; Node's own `fetch` does neither, so behind a
 * company proxy the first download failed with a bare "fetch failed" (audit L-30). Tests run without Electron and keep Node's.
 */
let impl: typeof fetch = (input, init) => fetch(input, init)
export const httpFetch: typeof fetch = (input, init) => impl(input, init)
export function setHttpFetch(f: typeof fetch) {
  impl = f
}

/** A signal that ends with `signal` or after `ms`, whichever comes first, and which of the two it was. */
export function withTimeout(signal: AbortSignal | undefined, ms: number): { signal: AbortSignal; timedOut: () => boolean } {
  const timer = AbortSignal.timeout(ms)
  return { signal: signal ? AbortSignal.any([signal, timer]) : timer, timedOut: () => timer.aborted && !signal?.aborted }
}

/** Free bytes on the drive that holds `dir` (the nearest folder of it that exists), or undefined when the system does not say. */
export function freeBytes(dir: string): number | undefined {
  for (let d = dir; ; ) {
    try {
      const s = fs.statfsSync(d)
      return Number(s.bavail) * Number(s.bsize)
    } catch {
      const up = path.dirname(d)
      if (up === d) return undefined
      d = up
    }
  }
}
