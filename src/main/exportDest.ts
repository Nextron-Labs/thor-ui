import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { RunConfig } from '../shared/types'
import { isInside } from './pathmap'

/**
 * The path as the volume has it: links followed, and its own spelling of the names (native: also the case the volume uses and, on
 * Windows, the long names of short 8.3 ones such as RUNNER~1). A part that is not there yet is added to the real path of the deepest
 * folder that is, so that a new folder behind a link, or under a short name, is still compared as the place it will be.
 */
export const realPath = (p: string): string => {
  const missing: string[] = []
  let at = p
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(at), ...missing)
    } catch {
      const up = path.dirname(at)
      if (up === at) return p
      missing.unshift(path.basename(at))
      at = up
    }
  }
}

/**
 * Why a file that THOR UI exports (a handover, a filter set) may not be written where the save dialog says, or undefined when it may.
 *  - Never into an evidence directory of one of the scans: also not when the place is reached through a link or spelled in another case.
 *  - In a scan's results folder only under a name that `ownName` accepts, so that a scan log, the manifest, run.json, the decisions or
 *    the notes are never replaced.
 * Real paths on both sides, compared the way the volume compares them (see isInside).
 */
export function exportDestinationProblem(dest: string, scans: RunConfig[], opts: { ownName: RegExp; inResults: string; inEvidence?: string }): string | undefined {
  const resolved = path.resolve(dest)
  const actual = path.join(realPath(path.dirname(resolved)), path.basename(resolved))
  const under = (root: string) => isInside(actual, realPath(root))
  for (const c of scans) {
    const inEvidence = c.roots.some((r) => under(path.resolve(r.path)) || under(c.sourceBaseline?.find((s) => s.path === r.path)?.identity?.realPath ?? path.resolve(r.path)))
    if (inEvidence) return opts.inEvidence ?? 'Choose an export destination outside the evidence directories.'
  }
  if (scans.some((c) => under(c.outputDir)) && !opts.ownName.test(path.basename(resolved))) return opts.inResults
  return undefined
}

/** Writes a file whole under a new name and moves it into place: a crash or a full disk never leaves half a file under the name chosen. */
export async function writeWhole(dest: string, body: string) {
  const tmp = `${dest}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await fs.promises.writeFile(tmp, body, { flag: 'wx' })
    await fs.promises.rename(tmp, dest)
  } finally {
    await fs.promises.rm(tmp, { force: true }).catch(() => undefined)
  }
}
