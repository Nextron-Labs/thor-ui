import type { ThorInfo } from '../../shared/types'
import { ageText, signatureInfo } from './signatures'

const DAY_MS = 86_400_000

const LICENSE_TYPES: Record<string, string> = { lab: 'Forensic Lab', forensiclab: 'Forensic Lab', lite: 'Lite' }

/**
 * THOR's license files are encrypted, but their names say what they are: thor-lab-<id>-<id>-<from>-<until>.lic. That is known at once, while
 * THOR's own verdict takes a probe scan of several seconds. The owner is not in the name, and is never shown. Names that do not fit are ignored.
 */
export function licenseFromFileName(files: string[], now: number): { type: string; until: string } | undefined {
  let best: { type: string; until: string } | undefined
  for (const f of files) {
    const m = /^thor-([a-z]+)(?:-[0-9a-f]+)*-(\d{8})-(\d{8})\.lic$/i.exec(f)
    if (!m) continue
    const day = (v: string) => Date.UTC(+v.slice(0, 4), +v.slice(4, 6) - 1, +v.slice(6, 8))
    if (day(m[2]) > now || day(m[3]) + DAY_MS <= now) continue
    const until = `${m[3].slice(0, 4)}-${m[3].slice(4, 6)}-${m[3].slice(6, 8)}`
    if (!best || until > best.until) best = { type: LICENSE_TYPES[m[1].toLowerCase()] ?? m[1], until }
  }
  return best
}

/** The lines under the logo at the start, from what `thor --version` and the license files say. Lines THOR gave nothing for are left out. */
export function splashLines(scanner: ThorInfo | null, now = Date.now()): string[] {
  if (!scanner?.ok) return []
  const lines: string[] = []
  const vl = scanner.versionLines ?? []
  const name = scanner.lite ? 'THOR Lite' : 'THOR'
  const build = /^Build\s+(\S+)\s+\((\d{4}-\d{2}-\d{2})/.exec(vl.find((l) => l.startsWith('Build')) ?? '')
  if (scanner.version) lines.push(`${name} version: ${scanner.version}${build ? ` built ${build[2]} (${build[1]})` : ''}`)

  const lic = licenseFromFileName(scanner.licenseFiles ?? [], now)
  if (lic) lines.push(`License: ${lic.type}, valid until ${lic.until}`)

  const sig = signatureInfo(scanner, now)
  if (sig) lines.push(`Signature set: ${sig.version}${sig.days === undefined ? '' : ` (${ageText(sig.days)})`}`)
  return lines
}
