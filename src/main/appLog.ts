import fs from 'node:fs'
import path from 'node:path'

/**
 * The application's own log: what it did that matters when something goes wrong in the field (start, the scans it found, scan states,
 * errors, crashes of its own processes). It is the file to send to support. It never holds an API key, the content of evidence, or
 * THOR's own output (that is with each scan). One file of up to 2 MB plus two older ones (app.log, app.1.log, app.2.log).
 */
export const LOG_MAX_BYTES = 2 * 1024 * 1024
const KEEP = 2

let file: string | undefined

export function initLog(dir: string) {
  try {
    fs.mkdirSync(dir, { recursive: true })
    file = path.join(dir, 'app.log')
  } catch {
    file = undefined // no log rather than no application
  }
}

export const logFile = () => file

function rotate(f: string) {
  try {
    if (fs.statSync(f).size < LOG_MAX_BYTES) return
  } catch {
    return
  }
  const name = (i: number) => (i === 0 ? f : f.replace(/\.log$/, `.${i}.log`))
  for (let i = KEEP; i >= 1; i--) {
    try {
      fs.renameSync(name(i - 1), name(i))
    } catch {
      /* not there yet */
    }
  }
}

/** Writes one line: time, level, message, and the detail (a stack, a reason) indented below it. Never throws. */
export function log(level: 'info' | 'warn' | 'error', message: string, detail?: unknown) {
  if (!file) return
  const extra = detail === undefined ? '' : detail instanceof Error ? detail.stack ?? detail.message : typeof detail === 'string' ? detail : JSON.stringify(detail)
  const text = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${message}${extra ? `\n    ${String(extra).slice(0, 8000).replace(/\n/g, '\n    ')}` : ''}\n`
  try {
    rotate(file)
    fs.appendFileSync(file, text)
  } catch {
    /* a full or read-only disk: the application goes on without its log */
  }
}

/** The end of the log, for "Copy diagnostics". */
export function logTail(lines = 200): string {
  if (!file) return ''
  try {
    const fd = fs.openSync(file, 'r')
    try {
      const size = fs.fstatSync(fd).size
      const length = Math.min(size, 256 * 1024)
      const buf = Buffer.alloc(length)
      fs.readSync(fd, buf, 0, length, size - length)
      return buf.toString('utf8').split('\n').slice(-lines - 1).join('\n')
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return ''
  }
}
