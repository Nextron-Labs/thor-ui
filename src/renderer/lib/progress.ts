import { formatCount } from '../../shared/format'
import type { ProgressInfo } from '../../shared/types'

/** The bar is determinate only while THOR reports a total; otherwise it stays indeterminate. */
export const hasTotal = (p: ProgressInfo) => !!p.total && typeof p.percent === 'number'
export const percentText = (p: ProgressInfo) => `${Math.min(100, Math.floor(p.percent ?? 0))}%`
/** THOR counts files, not bytes. */
export const filesText = (p: ProgressInfo) => `${formatCount(p.completed ?? 0)} of ${formatCount(p.total ?? 0)} files`
export const moduleText = (p: ProgressInfo) => (!p.phase ? undefined : p.moduleCount && p.moduleCount > 1 ? `${p.phase} (module ${p.moduleIndex} of ${p.moduleCount})` : p.phase)
export const secondsSince = (iso: string | undefined, now: number) => (iso ? Math.max(0, Math.round((now - Date.parse(iso)) / 1000)) : undefined)
export const COUNTS_NOTE = 'Counts files, not bytes. A large archive holds the counter while its contents are processed.'
