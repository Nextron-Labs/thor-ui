import fs from 'node:fs'
import path from 'node:path'
import { standInFile, standInLauncher } from '../../src/main/standin'
import { setThorLauncher } from '../../src/main/thor'

/**
 * A THOR folder whose "THOR" is a Node script, on every platform the tests run on.
 *
 * macOS and Linux: the program names of THOR are shell wrappers that exec node with the script, so the application starts them exactly as
 * it starts THOR. Windows cannot start a script file as a program: there the program name (thor64.exe) holds a marker with the script's
 * path (src/main/standin.ts), and the launcher installed below starts node with that script instead (see startThor in src/main/thor.ts).
 */
export const win = process.platform === 'win32'

/** The names findBinary looks for first on this platform. */
export const STANDIN_NAMES = win ? ['thor64.exe'] : ['thor-macosx', 'thor-linux-64']

export interface StandInOptions {
  /** Other program names to write (THOR Lite: thor-lite-macosx / thor-lite64.exe). */
  names?: string[]
  /** Variables the stand-in gets in addition to those of the application. */
  env?: Record<string, string>
  /** More text in the program file: the version of THOR's command channel is read from the program file (see command/protocol.ts). */
  text?: string
  /** File mode on POSIX (0o644: a program that is not executable). */
  mode?: number
}

if (win) setThorLauncher(standInLauncher)

/** Writes THOR's program file(s) into `dir`, running `script` with node. Returns `dir`. */
export function standInThor(dir: string, script: string, opts: StandInOptions = {}): string {
  fs.mkdirSync(dir, { recursive: true })
  const env = opts.env ?? {}
  for (const name of opts.names ?? STANDIN_NAMES) {
    const file = path.join(dir, name)
    if (win) {
      fs.writeFileSync(file, standInFile({ script, env }, opts.text))
    } else {
      const exports = Object.entries(env).map(([k, v]) => `export ${k}=${JSON.stringify(v)}\n`).join('')
      const comment = opts.text ? `# ${opts.text.replace(/\n/g, ' ')}\n` : ''
      fs.writeFileSync(file, `#!/bin/sh\n${comment}${exports}exec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`, { mode: opts.mode ?? 0o755 })
    }
  }
  return dir
}

/** Writes a stand-in script of its own (source as text) next to the program and makes it THOR. */
export function standInThorFromSource(dir: string, source: string, opts: StandInOptions = {}): string {
  fs.mkdirSync(dir, { recursive: true })
  const script = path.join(dir, 'standin-thor.cjs')
  fs.writeFileSync(script, source)
  return standInThor(dir, script, opts)
}
