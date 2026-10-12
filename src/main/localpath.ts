import type { PathMapping } from '../shared/types'
import { normalizeOriginal } from './pathmap'

const isWindowsStyle = (p: string) => /^[A-Za-z]:/.test(p) || p.includes('\\')

/**
 * Derive where a finding's (original-location) path lives on this workstation from the run's mappings.
 * THOR only reports the original path; this reverses the mapping so the file can be located.
 * Returns undefined when no mapping applies.
 */
export function localPathFor(originalPath: string, mappings: PathMapping[]): string | undefined {
  let best: { rest: string[]; current: string; weight: number } | undefined
  for (const m of mappings) {
    const o = normalizeOriginal(m.original)
    if ('error' in o || !m.current.trim()) continue
    let rest: string[] | undefined
    if (o.os === 'Windows') {
      const mt = /^([A-Za-z]):[\\/]?(.*)$/.exec(originalPath)
      if (mt && mt[1].toUpperCase() === o.value) rest = mt[2].split(/[\\/]+/).filter(Boolean)
    } else if (o.value === '/' ? originalPath.startsWith('/') : originalPath === o.value || originalPath.startsWith(o.value + '/')) {
      rest = originalPath.slice(o.value === '/' ? 1 : o.value.length).split('/').filter(Boolean)
    }
    if (rest && (!best || o.value.length > best.weight)) best = { rest, current: m.current, weight: o.value.length }
  }
  if (!best) return undefined
  const sep = isWindowsStyle(best.current) ? '\\' : '/'
  const base = best.current.replace(/[\\/]+$/, '')
  return [base, ...best.rest].join(sep)
}
