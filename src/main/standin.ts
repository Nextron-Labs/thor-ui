import { spawn } from 'node:child_process'
import fs from 'node:fs'
import type { ThorLauncher } from './thor'

/**
 * Stand-ins for THOR in tests (never used by a packaged build). A stand-in is a Node script; on macOS and Linux the tests put a shell
 * wrapper under THOR's program name, which the application starts like THOR. Windows cannot start a script file as a program, so there
 * the program file holds this marker with the script's path, and standInLauncher starts the script with the runtime this application
 * runs on (node in the unit tests, Electron as node in the end-to-end scripts).
 */
export const STANDIN_MARK = 'thor-ui-test-stand-in'

export interface StandIn {
  script: string
  env: Record<string, string>
}

/** The text of a program file that stands for `script` (`text`: more content; the command channel version is read from the program file). */
export const standInFile = (s: StandIn, text = '') => `${STANDIN_MARK}\n${JSON.stringify(s)}\n${text}\n`

export function readStandIn(bin: string): StandIn | undefined {
  try {
    const text = fs.readFileSync(bin, 'utf8')
    if (!text.startsWith(STANDIN_MARK)) return undefined
    return JSON.parse(text.split('\n')[1])
  } catch {
    return undefined
  }
}

/** Starts a stand-in's script in place of the program file; anything else is started as it is. */
export const standInLauncher: ThorLauncher = (bin, args, options) => {
  const s = readStandIn(bin)
  if (!s) return spawn(bin, args, options)
  return spawn(process.execPath, [s.script, ...args], { ...options, env: { ...(options.env ?? process.env), ELECTRON_RUN_AS_NODE: '1', ...s.env } })
}
