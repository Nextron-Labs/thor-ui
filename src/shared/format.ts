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
 * Where a sequence of `n` pieces (characters) is cut to keep at most `max` of them with a "…" in the middle: how many pieces the head
 * keeps and where the tail starts. The tail gets most of the room and starts at a path separator when one is near, because the end of a
 * path names the object. Null when everything fits.
 */
export function middleCut(n: number, max: number, isSeparator: (i: number) => boolean): { head: number; tailStart: number } | null {
  if (!Number.isFinite(max) || n <= max) return null
  if (max <= 1) return { head: 0, tailStart: n }
  const room = max - 1
  const tailBudget = Math.max(1, Math.floor(room * 0.62))
  let tailStart = n - tailBudget
  let sep = -1
  for (let k = 0; k < tailBudget; k++) {
    if (isSeparator(tailStart + k)) {
      sep = k
      break
    }
  }
  if (sep > 0 && sep < tailBudget - 4) tailStart += sep
  const head = Math.max(0, room - (n - tailStart))
  // Too narrow for both ends: favour the tail, which carries the identity of the object.
  if (head < 6) return { head: 0, tailStart: n - room }
  return { head, tailStart }
}

/**
 * Shorten a path to at most `max` characters by replacing its middle with an ellipsis.
 * The tail (file or last folders) is kept and starts at a separator when possible, so it stays readable;
 * the head keeps the beginning, which for archive objects is the archive name.
 */
export function truncateMiddle(s: string, max: number): string {
  const cut = middleCut(s.length, max, (i) => s[i] === '/' || s[i] === '\\')
  return cut ? s.slice(0, cut.head) + '…' + s.slice(cut.tailStart) : s
}
