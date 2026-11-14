import { spawn, type ChildProcess } from 'node:child_process'
import type { UtilAction, UtilResult } from '../shared/types'
import { findThorUtil } from './thor'
import { THOR_VERSION } from './update'

/**
 * `update` fetches the signatures only; `upgrade` replaces the program files and the signatures but keeps the configuration.
 * Without a version constraint `upgrade` takes the newest release of the stable channel, which is THOR 10 at the moment: the constraint
 * keeps THOR UI on THOR 11. With a constraint thor-util looks in the stable channel, where THOR 11 is not; `--dev` (hidden) is the
 * development release of the tech preview, as for the first download.
 */
export function utilArgs(action: UtilAction, thorDir: string, development: boolean): string[] {
  return action === 'update'
    ? ['update', '--path', thorDir, '--license-path', thorDir]
    : ['upgrade', '--path', thorDir, '--license-path', thorDir, '--version', THOR_VERSION, ...(development ? ['--dev'] : [])]
}

/**
 * thor-util logs like THOR ("Oct 14 18:19:36 host THOR_UTIL: Info: Downloading ..."; THOR_LITE_UTIL in THOR Lite). The time and host are left out; the level stays.
 * It lists every configuration file it keeps, which is noise here, and names the owner of the license it found, which THOR UI does not show
 * anywhere (the owner can be a person's name or e-mail address).
 */
export function cleanLine(raw: string): string | undefined {
  // eslint-disable-next-line no-control-regex
  const line = raw.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').replace(/^[A-Z][a-z]{2} +\d+ \d\d:\d\d:\d\d \S+ [A-Z_]*UTIL: /, '').trim()
  if (!line || /\bOWNER\b/i.test(line)) return undefined
  return /^Info: skipping file '.*' because config files should not be replaced$/.test(line) ? undefined : line
}

/** What to tell the user when thor-util ended without success. `lines` are cleaned lines. */
export function failureText(code: number | null, signal: NodeJS.Signals | null, lines: string[], development: boolean): string {
  if (signal) return 'thor-util was stopped. Run it again to finish what it started.'
  const last = [...lines].reverse().find((l) => l.startsWith('Error:'))?.replace(/^Error:\s*/, '')
  const noVersion = !development && lines.some((l) => l.includes('No matching version found'))
  return [
    last ?? `thor-util ended with exit code ${code}.`,
    noVersion ? 'The update server has no THOR 11 in this channel. If THOR 11 is not in the tech preview yet, tick “Development release” and try again.' : undefined
  ]
    .filter(Boolean)
    .join('\n')
}

let current: ChildProcess | undefined

export const utilRunning = () => !!current
export const cancelUtil = () => current?.kill()
/** Exit now: thor-util is ended at once, not asked to end. */
export const killUtil = () => current?.kill('SIGKILL')

/** Runs thor-util in the THOR folder. One at a time. Lines are passed on while it works. */
export function runThorUtil(thorDir: string, action: UtilAction, development: boolean, onLine: (line: string) => void): Promise<UtilResult> {
  const bin = thorDir ? findThorUtil(thorDir) : undefined
  if (!bin) return Promise.resolve({ ok: false, output: '', error: 'thor-util was not found in the THOR folder.' })
  if (current) return Promise.resolve({ ok: false, output: '', error: 'thor-util is already running.' })
  return new Promise((resolve) => {
    const lines: string[] = []
    let pending = ''
    const take = (raw: string) => {
      const line = cleanLine(raw)
      if (!line) return
      lines.push(line)
      onLine(line)
    }
    const feed = (chunk: Buffer) => {
      const parts = (pending + chunk.toString('utf8')).split(/\r\n|\n|\r/)
      pending = parts.pop() ?? ''
      parts.forEach(take)
    }
    const c = spawn(bin, utilArgs(action, thorDir, development), { cwd: thorDir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    current = c
    c.stdout.on('data', feed)
    c.stderr.on('data', feed)
    const done = (r: UtilResult) => {
      if (current === c) current = undefined
      resolve(r)
    }
    c.once('error', (e) => done({ ok: false, output: '', error: `thor-util could not be started: ${e.message}` }))
    c.once('close', (code, signal) => {
      take(pending)
      const output = lines.slice(-40).join('\n')
      done(code === 0 ? { ok: true, output } : { ok: false, output, error: failureText(code, signal, lines, development) })
    })
  })
}
