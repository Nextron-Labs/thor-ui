import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Finding THOR again after THOR UI was closed. THOR keeps scanning when the application is killed or crashes; at the next start the
 * scan must not be called interrupted (and its folder must not be deleted) while THOR still writes into it.
 */

/** Whether a process with this id exists. EPERM: it exists and belongs to another user. */
export function processExists(pid: number | undefined): boolean {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e: any) {
    return e?.code === 'EPERM'
  }
}

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 15_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout)))
  })
}

/** The command line of a process, or undefined when it cannot be read (the process is gone, or the system does not say). */
export async function commandLine(pid: number, platform: NodeJS.Platform = process.platform): Promise<string | undefined> {
  if (platform === 'linux') {
    try {
      return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ').trim() || undefined
    } catch {
      /* ps below */
    }
  }
  if (platform === 'win32') {
    const root = process.env.SystemRoot ?? 'C:\\Windows'
    const exe = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const script = `$ErrorActionPreference='SilentlyContinue'; (Get-CimInstance Win32_Process -Filter 'ProcessId=${Math.floor(pid)}').CommandLine`
    return run(fs.existsSync(exe) ? exe : 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]).then((s) => s.trim() || undefined, () => undefined)
  }
  return run('ps', ['-ww', '-o', 'command=', '-p', String(pid)]).then((s) => s.trim() || undefined, () => undefined)
}

/**
 * Whether THOR still scans for this scan: the process exists and its command line names the log it was told to write. A process id can
 * be taken by an unrelated program once THOR has ended; no other program has this scan's log on its command line.
 */
export async function thorStillRuns(pid: number | undefined, logArg: string | undefined): Promise<boolean> {
  if (!logArg || !processExists(pid)) return false
  const cmd = await commandLine(pid!)
  return !!cmd && cmd.includes(logArg)
}

/** The log THOR was told to write, as it was given on its command line. */
export function logArgOf(args: string[] | undefined): string | undefined {
  const i = args?.indexOf('--json') ?? -1
  return i >= 0 ? args![i + 1] : undefined
}
