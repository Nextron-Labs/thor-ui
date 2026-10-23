import { spawn, type ChildProcess } from 'node:child_process'
import type { SourceHealth } from '../shared/types'

// All evidence I/O stays in a disposable process: even stat/opendir can block indefinitely on a dead network mount.
// Read just one directory entry. Never walk the source, read file contents, or write to evidence.
const PROBE = `
const fs = require('node:fs');
const p = process.argv[1];
try {
  const realPath = fs.realpathSync(p);
  const s = fs.statSync(p, { bigint: true });
  if (!s.isDirectory()) throw new Error('Not a directory');
  fs.accessSync(p, fs.constants.R_OK);
  const d = fs.opendirSync(p);
  let empty;
  try { empty = d.readSync() === null; } finally { d.closeSync(); }
  process.stdout.write(JSON.stringify({ status: empty ? 'empty' : 'available', identity: { realPath, device: String(s.dev), inode: String(s.ino) } }));
} catch (e) { process.stdout.write(JSON.stringify({ status: 'unavailable', detail: e.code || e.message })); }
`

export const sourceAvailable = (s: SourceHealth) => s.status === 'available' || s.status === 'empty'

export function compareSource(current: SourceHealth, baseline?: SourceHealth): SourceHealth {
  if (!sourceAvailable(current) || !baseline?.identity || !current.identity) return current
  const a = baseline.identity, b = current.identity
  if (a.realPath !== b.realPath || a.device !== b.device || a.inode !== b.inode) {
    return { ...current, status: 'changed', detail: 'The directory or filesystem at this path changed since the scan was created.' }
  }
  return current
}

export class SourceProbe {
  private active = new Map<string, { promise: Promise<SourceHealth>; child: ChildProcess }>()

  constructor(private executable = process.execPath, private timeoutMs = 5000, private script = PROBE) {}

  check(path: string): Promise<SourceHealth> {
    const existing = this.active.get(path)
    if (existing) return existing.promise
    const result = (status: SourceHealth['status'], detail: string): SourceHealth => ({ path, status, detail, checkedAt: new Date().toISOString() })
    // Keep timed-out, unkillable probes in this limit until they really exit. Never accumulate blocked mount accesses.
    if (this.active.size >= 32) return Promise.resolve(result('timeout', 'Source checks are busy. Try again shortly.'))
    const child = spawn(this.executable, ['-e', this.script, '--', path], {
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
        child.unref()
      }, this.timeoutMs)
      child.stdout?.on('data', (chunk: Buffer) => {
        output += chunk.toString('utf8')
        if (output.length > 16384) {
          done(result('unavailable', 'Source check returned an invalid response.'))
          child.kill('SIGKILL')
        }
      })
      child.once('error', (e) => {
        this.active.delete(path)
        done(result('unavailable', e.message))
      })
      child.once('close', () => {
        this.active.delete(path)
        try {
          const data = JSON.parse(output)
          if (!['empty', 'available', 'unavailable'].includes(data.status)) throw new Error('Invalid response')
          done({ ...data, path, checkedAt: new Date().toISOString() })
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
