import type { WfRecord, WfValue } from './types'

/**
 * The names the items of a For each are shown by. Each item is named by one value: a text item by itself, a record by the field chosen for it,
 * or its name, host or path. When two items would get the same name (26 images all called disk.E01 in different folders, two shares of one
 * host), they are told apart (audit L-60):
 * - items found on disk (they have a path) by their path below the folder they were all found in, every item alike so that the list reads
 *   evenly;
 * - rows of a list by their other values ("srv1 · C$");
 * - what is still the same by its position.
 */

const isRecord = (v: WfValue | undefined): v is WfRecord => !!v && typeof v === 'object' && !Array.isArray(v)

export function labelOf(v: WfValue, field?: string): string {
  if (typeof v === 'string') return v
  if (isRecord(v)) return String((field && v[field]) || v.name || v.host || v.path || Object.values(v)[0] || '(empty)')
  return JSON.stringify(v)
}

const repeated = (labels: string[]) => {
  const seen = new Map<string, number>()
  for (const l of labels) seen.set(l, (seen.get(l) ?? 0) + 1)
  return new Set([...seen].filter(([, n]) => n > 1).map(([l]) => l))
}

/** The folder all these paths are in ("/" separators), or "" when they have none in common. */
function commonFolder(paths: string[]): string {
  const parts = paths.map((p) => p.replace(/\\/g, '/').split('/').slice(0, -1))
  const first = parts[0] ?? []
  let n = 0
  while (n < first.length && parts.every((p) => p[n] === first[n])) n++
  return first.slice(0, n).join('/')
}

export function itemLabels(values: WfValue[], field?: string): string[] {
  let labels = values.map((v) => labelOf(v, field))
  if (!repeated(labels).size) return labels
  // Found on disk, and not named by a field the person chose: the path below the common folder, for every item.
  const paths = values.map((v) => (isRecord(v) && typeof v.path === 'string' ? v.path : undefined))
  if (!field && paths.every((p): p is string => !!p)) {
    const base = commonFolder(paths)
    labels = paths.map((p) => {
      const rel = p.replace(/\\/g, '/')
      return base && rel.startsWith(`${base}/`) ? rel.slice(base.length + 1) : rel
    })
  } else {
    // Rows of a list: the ones that share their name show all their values.
    const same = repeated(labels)
    labels = values.map((v, i) => (same.has(labels[i]) && isRecord(v) ? Object.values(v).map(String).filter(Boolean).join(' · ') : labels[i]))
  }
  const still = repeated(labels)
  if (!still.size) return labels
  const count = new Map<string, number>()
  return labels.map((l) => {
    if (!still.has(l)) return l
    const n = (count.get(l) ?? 0) + 1
    count.set(l, n)
    return `${l} (${n})`
  })
}
