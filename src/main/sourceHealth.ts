import { spawn } from 'node:child_process'
import type { SourceHealth } from '../shared/types'

// All evidence I/O stays in a disposable process: even stat/opendir can block indefinitely on a dead network mount.
// Read just one directory entry. Never walk the source, read file contents, or write to evidence.
import { inspectSource } from './sourceProbeWorker'
const PROBE = `process.stdout.write(JSON.stringify((${inspectSource.toString()})(process.argv[1])))`

interface ProbeProcess {
  stdout: NodeJS.ReadableStream | null
  once(event: string, listener: (...args: any[]) => void): unknown
  kill(signal?: NodeJS.Signals): unknown
  unref?(): void
}

/** UtilityProcess emits exit before its stdout necessarily finishes. Match ChildProcess's close semantics. */
export function utilityProbeProcess(child: ProbeProcess): ProbeProcess {
  return {
    stdout: child.stdout,
    kill: () => child.kill(),
    once(event, listener) {
      if (event !== 'close') return child.once(event, listener)
      let exited = false, drained = !child.stdout, called = false
      const finish = () => { if (exited && drained && !called) { called = true; listener() } }
      const drain = () => { drained = true; finish() }
      child.stdout?.once('end', drain)
      child.stdout?.once('close', drain)
      return child.once('exit', () => { exited = true; finish() })
    }
  }
}

export const sourceAvailable = (s: SourceHealth) => s.status === 'available' || s.status === 'empty'

const REASONS: Record<string, string> = {
  ENOENT: 'The directory does not exist or is no longer mounted',
  ENOTDIR: 'This is not a directory',
  EACCES: 'THOR UI is not allowed to read this directory',
  EPERM: 'THOR UI is not allowed to read this directory',
  EIO: 'The directory could not be read (input/output error)',
  ESTALE: 'The network location no longer recognises this directory',
  ENOTCONN: 'The network location is not connected',
  ETIMEDOUT: 'The network location did not respond',
  EHOSTDOWN: 'The network location is not reachable',
  EHOSTUNREACH: 'The network location is not reachable',
  ENETDOWN: 'The network location is not reachable',
  ENETUNREACH: 'The network location is not reachable'
}

/** What a system error code from the probe means for the reader; the code stays in brackets for support. */
export const explainSourceError = (code: string): string => (REASONS[code] ? `${REASONS[code]} (${code}).` : /^E[A-Z0-9]+$/.test(code) ? `The directory could not be read (${code}).` : `${code.replace(/\.$/, '')}.`)

export function compareSource(current: SourceHealth, baseline?: SourceHealth): SourceHealth {
  if (!sourceAvailable(current) || !baseline?.identity || !current.identity) return current
  const a = baseline.identity, b = current.identity
  if (a.realPath !== b.realPath || a.device !== b.device || a.inode !== b.inode) {
    return { ...current, status: 'changed', detail: 'The directory or filesystem at this path is not the one the scan was created for. This also happens when the same disk was disconnected and connected again.' }
  }
  return current
}

export class SourceProbe {
  private active = new Map<string, { promise: Promise<SourceHealth>; child: ProbeProcess }>()

  private launcher?: (path: string) => ProbeProcess
  setLauncher(launch: (path: string) => ProbeProcess) { this.launcher = launch }

  constructor(private executable = process.execPath, private timeoutMs = 5000, private script = PROBE) {}

  private release(path: string) {
    this.active.delete(path)
    if (this.active.size < 32) this.waiting.shift()?.()
  }

  /** Checks waiting for one of the 32 slots (a scan with more evidence directories than that, or several scans at once). */
  private waiting: (() => void)[] = []

  check(path: string): Promise<SourceHealth> {
    const existing = this.active.get(path)
    if (existing) return existing.promise
    // Keep timed-out, unkillable probes in this limit until they really exit. Never accumulate blocked mount accesses: a check waits for a
    // free slot, and says it could not be made only when none frees up within 30 s (probes stuck on a dead mount).
    return this.active.size >= 32 ? this.whenFree(path) : this.start(path)
  }

  private async whenFree(path: string): Promise<SourceHealth> {
    {
      const freed = await new Promise<boolean>((resolve) => {
        const go = () => {
          clearTimeout(t)
          resolve(true)
        }
        const t = setTimeout(() => {
          this.waiting = this.waiting.filter((w) => w !== go)
          resolve(false)
        }, 30_000)
        this.waiting.push(go)
      })
      if (!freed) return { path, status: 'timeout', detail: 'Source checks are busy: earlier checks of unresponsive sources have not ended. Try again shortly.', checkedAt: new Date().toISOString() }
    }
    return this.check(path)
  }

  private start(path: string): Promise<SourceHealth> {
    const result = (status: SourceHealth['status'], detail: string): SourceHealth => ({ path, status, detail, checkedAt: new Date().toISOString() })
    const child: ProbeProcess = this.launcher ? this.launcher(path) : spawn(this.executable, ['-e', this.script, '--', path], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '' },
      stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true
    })
    const promise = new Promise<SourceHealth>((resolve) => {
      let output = '', settled = false
      const done = (value: SourceHealth) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      }
      const timer = setTimeout(() => {
        done(result('timeout', 'The source did not respond within 5 seconds.'))
        child.kill('SIGKILL')
        child.unref?.()
      }, this.timeoutMs)
      child.stdout?.on('data', (chunk: Buffer) => {
        output += chunk.toString('utf8')
        if (output.length > 16384) {
          done(result('unavailable', 'Source check returned an invalid response.'))
          child.kill('SIGKILL')
        }
      })
      child.once('error', (e) => {
        this.release(path)
        done(result('unavailable', e?.message ?? String(e)))
      })
      child.once('close', () => {
        this.release(path)
        try {
          const data = JSON.parse(output)
          if (!['empty', 'available', 'unavailable'].includes(data.status)) throw new Error('Invalid response')
          done({ ...data, path, ...(data.detail ? { detail: explainSourceError(String(data.detail)) } : {}), checkedAt: new Date().toISOString() })
        } catch { done(result('unavailable', 'The source check could not complete.')) }
      })
    })
    this.active.set(path, { promise, child })
    return promise
  }

  close() {
    for (const { child } of this.active.values()) child.kill('SIGKILL')
  }
}

export const sourceProbe = new SourceProbe()
