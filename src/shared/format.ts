/** "1m 49s", "12s", "1h 2m 5s". Sub-second durations read as "0s". */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}h ${m}m ${s}s`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}

export function formatCount(n: number): string {
  return n.toLocaleString()
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 10 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`
}

/** Memory given in MiB, e.g. "412 MB" or "2.1 GB". */
export const formatMiB = (mib: number) => formatBytes(Math.max(0, mib) * 1024 * 1024)

/** Threads or cores with one decimal when they are not whole, e.g. "10" or "5.1". */
export const formatThreads = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1))

/** Date and time with the time zone, e.g. "Oct 12, 2026, 13:48:51 GMT+2". */
export function formatDateTimeZone(iso: string | undefined): string {
  if (!iso) return '–'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'long' }).format(d)
}

/** Compact date and time for tables, e.g. "Oct 12, 13:48". */
export function formatShortDateTime(iso: string | undefined): string {
  if (!iso) return '–'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d)
}

export const plural = (n: number, one: string, many = `${one}s`) => `${formatCount(n)} ${n === 1 ? one : many}`

/**
 * Shorten a path to at most `max` characters by replacing its middle with an ellipsis.
 * The tail (file or last folders) is kept and starts at a separator when possible, so it stays readable;
 * the head keeps the beginning, which for archive objects is the archive name.
 */
export function truncateMiddle(s: string, max: number): string {
  if (!Number.isFinite(max) || s.length <= max) return s
  if (max <= 1) return '…'
  const room = max - 1
  const tailBudget = Math.max(1, Math.floor(room * 0.62))
  let tailStart = s.length - tailBudget
  const sep = s.slice(tailStart).search(/[\\/]/)
  if (sep > 0 && sep < tailBudget - 4) tailStart += sep
  let tail = s.slice(tailStart)
  let head = s.slice(0, Math.max(0, room - tail.length))
  if (head.length < 6) {
    // Too narrow for both ends: favour the tail, which carries the identity of the object.
    tail = s.slice(s.length - room)
    head = ''
  }
  return head + '…' + tail
}
