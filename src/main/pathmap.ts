import path from 'node:path'
import type { PathMapping, ScanRoot, TargetOs } from '../shared/types'

/** Normalise an original location to the form THOR accepts: "C" or an absolute unix path. */
export function normalizeOriginal(original: string): { value: string; os: TargetOs } | { error: string } {
  const o = original.trim()
  if (!o) return { error: 'Original location is empty' }
  const drive = /^([A-Za-z]):?[\\/]?$/.exec(o)
  if (drive) return { value: drive[1].toUpperCase(), os: 'Windows' }
  if (o.includes(':')) {
    return { error: 'Original location must not contain a colon (use a drive letter such as C: or a unix path)' }
  }
  if (o.startsWith('/')) return { value: o.length > 1 ? o.replace(/\/+$/, '') : '/', os: 'Linux' }
  if (o.includes('\\')) return { error: 'Windows original paths must be a drive letter (e.g. C:\\)' }
  return { error: 'Original location must be a drive letter or an absolute unix path' }
}

/** THOR splits current:original at the last colon; current may itself contain a drive colon. */
export function serializeMapping(m: PathMapping): string {
  const orig = normalizeOriginal(m.original)
  if ('error' in orig) throw new Error(orig.error)
  const current = m.current.trim()
  if (!current) throw new Error('Accessible path is empty')
  return `${current}:${orig.value}`
}

export function inferTargetOs(mappings: PathMapping[]): TargetOs {
  const oses = new Set<TargetOs>()
  for (const m of mappings) {
    const n = normalizeOriginal(m.original)
    if (!('error' in n)) oses.add(n.os)
  }
  return oses.size === 1 ? [...oses][0] : 'auto'
}

function isWindowsPath(p: string) {
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\')
}

/** Compare paths for boundary purposes: image1 must not contain image10. */
export function isInside(child: string, parent: string): boolean {
  const win = isWindowsPath(child) || isWindowsPath(parent)
  const impl = win ? path.win32 : path.posix
  let c = impl.resolve(child)
  let p = impl.resolve(parent)
  if (win) {
    c = c.toLowerCase()
    p = p.toLowerCase()
  }
  const rel = impl.relative(p, c)
  return rel === '' || (!rel.startsWith('..') && !impl.isAbsolute(rel))
}

export interface ValidationIssue {
  field: 'roots' | 'mappings' | 'outputDir' | 'sourceHostname'
  message: string
}

/** Pure validation; filesystem checks (existence, realpath) are done by the caller and passed in. */
export function validateScope(opts: {
  roots: ScanRoot[]
  mappings: PathMapping[]
  outputDir: string
  sourceHostname: string
  /** Resolved real paths (symlinks followed), index-aligned with roots. */
  realRoots?: string[]
  realOutputDir?: string
}): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  if (!opts.sourceHostname.trim()) {
    issues.push({ field: 'sourceHostname', message: 'Enter the original host name or an evidence label' })
  }
  if (opts.roots.length === 0 || opts.roots.some((r) => !r.path.trim())) {
    issues.push({ field: 'roots', message: 'Choose at least one evidence directory' })
  }
  const seenRoots = new Set<string>()
  for (const r of opts.roots) {
    const k = path.resolve(r.path)
    if (seenRoots.has(k)) issues.push({ field: 'roots', message: `Duplicate evidence directory: ${r.path}` })
    seenRoots.add(k)
  }
  const seenOrig = new Map<string, string>()
  for (const m of opts.mappings) {
    const n = normalizeOriginal(m.original)
    if ('error' in n) {
      issues.push({ field: 'mappings', message: n.error })
      continue
    }
    if (!m.current.trim()) issues.push({ field: 'mappings', message: 'Mapping has no accessible path' })
    const prev = seenOrig.get(n.value)
    if (prev && prev !== m.current) {
      issues.push({ field: 'mappings', message: `Original location ${n.value} is mapped to two different paths` })
    }
    seenOrig.set(n.value, m.current)
  }
  const out = opts.realOutputDir ?? opts.outputDir
  if (!opts.outputDir.trim()) issues.push({ field: 'outputDir', message: 'Choose a results folder' })
  const roots = opts.realRoots ?? opts.roots.map((r) => r.path)
  for (const r of roots) {
    if (r && out && (isInside(out, r) || isInside(r, out))) {
      issues.push({ field: 'outputDir', message: `Results folder overlaps evidence directory ${r}` })
    }
  }
  return issues
}
