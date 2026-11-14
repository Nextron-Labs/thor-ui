import type { PathMapping, ScanDraft, ScanRoot, TargetOs } from './types'

/**
 * What the New scan page keeps for the next visit. The fields stay as they are typed (text, not numbers), so a half-typed value comes
 * back as it was. It is the form, not a scan: the page turns it into a ScanDraft when the person starts one.
 */
export interface ScanForm {
  host: string
  roots: string[]
  mappings: PathMapping[]
  targetOs: TargetOs
  threads: string
  sizeLimit: string
  excludes: string
  /** Set only when the person chose differently from the default in Settings; null follows Settings, also when that default changes later. */
  audit: boolean | null
}

/** THOR's suffix for a path whose own files are scanned, without its subdirectories (`--path C:\\Windows\\System32:NOWALK`). */
export const NOWALK = ':NOWALK'

/**
 * An evidence directory as typed or produced by a workflow. A path that ends in :NOWALK is THOR's way of asking for the files directly in it
 * only; the suffix is taken off here, so the source checks see the real directory, and given back to THOR by rootText.
 */
export function parseRoot(text: string): ScanRoot {
  const t = text.trim()
  return t.endsWith(NOWALK) && t.length > NOWALK.length ? { path: t.slice(0, -NOWALK.length), withoutSubfolders: true } : { path: t }
}

/** The evidence directory as THOR is given it. */
export const rootText = (r: ScanRoot) => (r.withoutSubfolders ? r.path + NOWALK : r.path)

/** Said wherever an evidence directory is shown that is scanned without its subdirectories. */
export const WITHOUT_SUBFOLDERS = 'Only the files directly in it, not its subdirectories'

/** The part of Storage this needs, so tests do not need a browser. */
export interface KeyValueStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export const SCAN_FORM_KEY = 'thorlab.newScan'
/** Bump when the stored shape changes in a way parseScanForm cannot read; the old value is then ignored. */
const VERSION = 1
const TARGET_OS: readonly TargetOs[] = ['auto', 'Windows', 'Linux']

export const emptyScanForm = (): ScanForm => ({ host: '', roots: [''], mappings: [], targetOs: 'auto', threads: '', sizeLimit: '', excludes: '', audit: null })

const blank = (s: string) => s.trim() === ''

/** Nothing has been entered: there is nothing to keep and nothing for "Clear form" to clear. */
export const isEmptyForm = (f: ScanForm) =>
  blank(f.host) && f.roots.every(blank) && f.mappings.every((m) => blank(m.current) && blank(m.original)) && f.targetOs === 'auto' && blank(f.threads) && blank(f.sizeLimit) && blank(f.excludes) && f.audit === null

/** Something in the Advanced section differs from the default, so that section must not stay closed over it (exclusions reduce what a scan covers). */
export const hasAdvancedValues = (f: ScanForm) => f.targetOs !== 'auto' || !blank(f.threads) || !blank(f.sizeLimit) || !blank(f.excludes) || f.audit !== null

const text = (x: unknown) => (typeof x === 'string' ? x : '')
const isMapping = (x: unknown): x is PathMapping => !!x && typeof x === 'object' && typeof (x as PathMapping).current === 'string' && typeof (x as PathMapping).original === 'string'

/**
 * Reads what serializeScanForm wrote. A value from another version, damaged or edited by hand never breaks the page: it is dropped
 * field by field, and without anything usable the result is undefined.
 */
export function parseScanForm(raw: string | null | undefined): ScanForm | undefined {
  if (!raw) return undefined
  let v: any
  try {
    v = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (!v || typeof v !== 'object' || v.version !== VERSION) return undefined
  const roots: string[] = Array.isArray(v.roots) ? v.roots.filter((r: unknown): r is string => typeof r === 'string') : []
  const form: ScanForm = {
    host: text(v.host),
    roots: roots.length > 0 ? roots : [''],
    mappings: Array.isArray(v.mappings) ? v.mappings.filter(isMapping).map((m: PathMapping) => ({ current: m.current, original: m.original })) : [],
    targetOs: TARGET_OS.includes(v.targetOs) ? v.targetOs : 'auto',
    threads: text(v.threads),
    sizeLimit: text(v.sizeLimit),
    excludes: text(v.excludes),
    audit: typeof v.audit === 'boolean' ? v.audit : null
  }
  return isEmptyForm(form) ? undefined : form
}

export const serializeScanForm = (f: ScanForm) => JSON.stringify({ version: VERSION, ...f })

/** What was kept last time, or undefined (nothing, nothing usable, or storage that cannot be read). */
export function loadScanForm(store: Pick<KeyValueStore, 'getItem'>): ScanForm | undefined {
  try {
    return parseScanForm(store.getItem(SCAN_FORM_KEY))
  } catch {
    return undefined
  }
}

/** Keeps the form for the next visit; an empty form removes what was kept. A failing write is not worth interrupting anyone for. */
export function saveScanForm(store: KeyValueStore, form: ScanForm): void {
  try {
    if (isEmptyForm(form)) store.removeItem(SCAN_FORM_KEY)
    else store.setItem(SCAN_FORM_KEY, serializeScanForm(form))
  } catch {
    /* optional */
  }
}

/**
 * The scan a form stands for, as the main process takes it. `pathRemap`: the license covers original locations (without it they are not on
 * the form, so kept ones are not sent, where they would be refused without anyone seeing them). `auditDefault`: what an audit setting of
 * null means; undefined leaves it to the main process, which follows Settings. A thread count that is not a whole number from 1 to 256 is
 * left out; the page says what is wrong with it.
 */
/**
 * A path as it was pasted: Windows' "Copy as path" puts it in double quotes, which are not part of it (they made the directory "unavailable",
 * audit L-51). Quotes around the whole of it are taken off; the :NOWALK suffix may follow the closing quote.
 */
export function unquotePath(text: string): string {
  const t = text.trim()
  const m = /^"(.*)"(:NOWALK)?$/i.exec(t) ?? /^'(.*)'(:NOWALK)?$/i.exec(t)
  return m ? `${m[1].trim()}${m[2] ? NOWALK : ''}` : t
}

/**
 * Which row of the form each entry of the draft comes from: empty rows are left out of the draft, so an issue the main process reports
 * for entry 2 can be about row 3 of the form (audit L-51).
 */
export function draftRows(f: ScanForm, opts: { pathRemap: boolean }): { roots: number[]; mappings: number[] } {
  const rows = <T>(list: T[], keep: (x: T) => boolean) => list.flatMap((x, i) => (keep(x) ? [i] : []))
  return {
    roots: rows(f.roots, (r) => !!unquotePath(r)),
    mappings: opts.pathRemap ? rows(f.mappings, (m) => !!(m.current.trim() || m.original.trim())) : []
  }
}

export function scanFormToDraft(f: ScanForm, opts: { pathRemap: boolean; auditDefault?: boolean }): ScanDraft {
  const threads = f.threads
  const threadsOk = /^\d+$/.test(threads) && Number(threads) >= 1 && Number(threads) <= 256
  return {
    sourceHostname: f.host,
    roots: f.roots.map(unquotePath).filter(Boolean),
    mappings: opts.pathRemap ? f.mappings.filter((m) => m.current.trim() || m.original.trim()).map((m) => ({ ...m, current: unquotePath(m.current) })) : [],
    targetOs: f.targetOs,
    threads: threads !== '' && threadsOk ? Number(threads) : undefined,
    fileSizeLimit: f.sizeLimit.trim() || undefined,
    excludePaths: f.excludes.split('\n').map((s) => s.trim()).filter(Boolean),
    auditTrail: f.audit ?? opts.auditDefault
  }
}
