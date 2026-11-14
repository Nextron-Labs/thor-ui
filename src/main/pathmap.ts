import path from 'node:path'
import type { PathMapping, ScanRoot, TargetOs, ValidationIssue } from '../shared/types'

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

/**
 * Compare paths for boundary purposes: image1 must not contain image10, and a folder named "..archive" beside the parent is not above it.
 * Windows paths, and paths on macOS (whose volumes ignore case unless formatted otherwise), are compared without regard to case, so that
 * a differently spelled path cannot slip past a check; the caller resolves links (real paths) first.
 */
export function isInside(child: string, parent: string, ignoreCase = process.platform === 'darwin'): boolean {
  const win = isWindowsPath(child) || isWindowsPath(parent)
  const impl = win ? path.win32 : path.posix
  let c = impl.resolve(child)
  let p = impl.resolve(parent)
  if (win || ignoreCase) {
    c = c.toLowerCase()
    p = p.toLowerCase()
  }
  const rel = impl.relative(p, c)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + impl.sep) && !impl.isAbsolute(rel))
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
    issues.push({ field: 'sourceHostname', message: 'Enter the host name of the source system, or a label for this evidence' })
  }
  if (opts.roots.length === 0 || opts.roots.some((r) => !r.path.trim())) {
    issues.push({ field: 'roots', message: 'Choose at least one evidence directory to scan' })
  }
  // The same directory twice, also under another spelling or through a link, or one directory inside another that is scanned with its
  // subdirectories: THOR would scan those files twice, with every finding listed twice (audit L-47). Compared by real path. A directory
  // scanned without its subdirectories (:NOWALK) covers only its own files, so a subdirectory of it next to it is not twice.
  const real = (index: number) => path.resolve(opts.realRoots?.[index] || opts.roots[index].path)
  opts.roots.forEach((r, index) => {
    if (!r.path.trim()) return
    for (let j = 0; j < index; j++) {
      const o = opts.roots[j]
      if (!o.path.trim()) continue
      const a = real(j)
      const b = real(index)
      if (a === b && path.resolve(o.path) === path.resolve(r.path) && !!o.withoutSubfolders === !!r.withoutSubfolders) {
        issues.push({ field: 'roots', index, message: `This directory is already in the list: ${r.path}` })
        break
      }
      if (a === b) {
        issues.push({ field: 'roots', index, message: `This is the same directory as ${o.path}, which is already in the list${a !== path.resolve(r.path) || a !== path.resolve(o.path) ? ` (both are ${a})` : ''}. It would be scanned twice.` })
        break
      }
      if (isInside(b, a) && !o.withoutSubfolders) {
        issues.push({ field: 'roots', index, message: `This directory is inside ${o.path}, which is already scanned with its subdirectories. It would be scanned twice.` })
        break
      }
      if (isInside(a, b) && !r.withoutSubfolders) {
        issues.push({ field: 'roots', index, message: `${o.path}, further up the list, is inside this directory, which is scanned with its subdirectories. It would be scanned twice.` })
        break
      }
    }
  })
  const seenOrig = new Map<string, string>()
  opts.mappings.forEach((m, index) => {
    const n = normalizeOriginal(m.original)
    if ('error' in n) {
      issues.push({ field: 'mappings', index, message: n.error })
      return
    }
    if (!m.current.trim()) issues.push({ field: 'mappings', index, message: 'Choose the local evidence directory for this location' })
    const prev = seenOrig.get(n.value)
    if (prev && prev !== m.current) {
      issues.push({ field: 'mappings', index, message: `${n.value === '/' ? 'The root /' : `Drive ${n.value}:`} is already mapped to a different directory` })
    }
    seenOrig.set(n.value, m.current)
  })
  const out = opts.realOutputDir ?? opts.outputDir
  if (!opts.outputDir.trim()) issues.push({ field: 'outputDir', message: 'Choose a results folder' })
  const roots = opts.realRoots ?? opts.roots.map((r) => r.path)
  roots.forEach((r, index) => {
    if (r && out && (isInside(out, r) || isInside(r, out))) {
      issues.push({ field: 'outputDir', index, message: `The results folder overlaps the evidence directory ${r}. Choose a results folder outside the evidence.` })
    }
  })
  return issues
}
