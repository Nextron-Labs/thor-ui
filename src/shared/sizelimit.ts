/** The file size limit of deep mode, which lab mode implies. File scan mode has to ask for it: THOR Lite's own default is 30 MB. */
export const DEEP_FILE_SIZE_LIMIT = '200MB'

const UNITS: Record<string, number> = { b: 1, k: 1024, kb: 1024, m: 1024 ** 2, mb: 1024 ** 2, g: 1024 ** 3, gb: 1024 ** 3, t: 1024 ** 4, tb: 1024 ** 4 }

/** Bytes for a size as THOR reads it (`200MB`, `1 GB`, `500000`), or undefined when this application cannot tell what it means. */
export function parseSize(text: string): number | undefined {
  const m = /^(\d+(?:\.\d+)?)\s*([a-z]{0,2})$/i.exec(text.trim())
  if (!m) return undefined
  const unit = m[2] === '' ? 1 : UNITS[m[2].toLowerCase()]
  return unit === undefined ? undefined : Number(m[1]) * unit
}

export interface SizeLimitInfo {
  /** The value to show. */
  label: string
  /** Where it comes from; `none` means THOR reads files of any size (`--file-size-limit 0`). */
  source: 'default' | 'chosen' | 'none'
  /** Whether the limit is lower than the one of the deep scan, so that THOR looks at less than it would by default. */
  reduces: boolean
}

/** What the scan's configured `--file-size-limit` means. Nothing configured is the deep scan default. */
export function describeSizeLimit(configured: string | undefined): SizeLimitInfo {
  const value = configured?.trim()
  if (!value) return { label: DEEP_FILE_SIZE_LIMIT, source: 'default', reduces: false }
  const bytes = parseSize(value)
  if (bytes === 0) return { label: 'No limit', source: 'none', reduces: false }
  return { label: value, source: 'chosen', reduces: bytes !== undefined && bytes < parseSize(DEEP_FILE_SIZE_LIMIT)! }
}

/**
 * What the file size limit does and does not apply to, as THOR 11 behaves. It is not one rule: it decides which files get their content read, but
 * THOR checks names and paths whatever the size, parses several kinds of system files at any size, and lets rules force a scan.
 * Source: THOR's file scan (enforceMaxFileSize, checkDeepScan), checked with test files above a 1 MB limit; the THOR manual's "File Size Limit" says the same.
 */
export const SIZE_LIMIT_COVERAGE = {
  skipped: {
    title: 'Above the limit, THOR skips',
    items: [
      'the content of ordinary files: YARA rules and hash IOCs',
      'archives: one above the limit is not opened, and files above the limit inside an archive are skipped',
      'documents, e-mail parts, packed executables, decoded scripts and browser history',
    ],
  },
  checked: {
    title: 'Above the limit, THOR still checks',
    items: ['file names and paths, and the first 64 KB of each file (the rules that choose what THOR parses)'],
  },
  anySize: {
    title: 'THOR reads at any size',
    items: [
      'log files, up to 1,000,000 lines each',
      'event logs, registry hives and memory dumps, where THOR parses them',
      'files that a THOR rule marks to be scanned whatever their size',
    ],
  },
} as const

/** The one-line version, for the help text of the New Scan form. */
export const SIZE_LIMIT_HELP =
  'THOR does not scan the content of larger files, but still checks their names and paths. Log files, event logs, registry hives and memory dumps are read at any size. Enter 0 for no limit, which can use a lot of memory. The limit is recorded with the scan.'
