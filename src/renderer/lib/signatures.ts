import type { ThorInfo, UtilAction } from '../../shared/types'

const DAY_MS = 86_400_000

/** Signature Database "1.261012.161123" is version 1, then the date (yymmdd) and time of the set. */
export function signatureDate(version: string): Date | undefined {
  const m = /^\d+\.(\d{2})(\d{2})(\d{2})\./.exec(version)
  if (!m) return undefined
  const d = new Date(Date.UTC(2000 + Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return Number.isNaN(d.getTime()) ? undefined : d
}

export const ageText = (days: number) => `${days} ${days === 1 ? 'day' : 'days'} old`

/** The signature set THOR reports in `--version`, and how many days old it is. */
export function signatureInfo(scanner: ThorInfo | null, now = Date.now()): { version: string; days?: number } | undefined {
  const version = /^Signature Database\s+(\S+)/.exec((scanner?.versionLines ?? []).find((l) => l.startsWith('Signature Database')) ?? '')?.[1]
  if (!version) return undefined
  const date = signatureDate(version)
  return { version, days: date ? Math.max(0, Math.floor((now - date.getTime()) / DAY_MS)) : undefined }
}

/** What was installed before and after thor-util ran. */
export interface ThorState {
  version?: string
  signatures?: string
}

export const thorState = (scanner: ThorInfo | null): ThorState => ({ version: scanner?.ok ? scanner.version : undefined, signatures: scanner?.ok ? signatureInfo(scanner)?.version : undefined })

/** One or two sentences on what an update or upgrade changed. Without an earlier value (THOR did not start before) it says what is there now. */
export function utilSummary(action: UtilAction, before: ThorState, after: ThorState): string {
  const signatures = !after.signatures
    ? ''
    : after.signatures === before.signatures
      ? `The signatures were already up to date (${after.signatures}).`
      : before.signatures
        ? `Signatures: ${before.signatures} → ${after.signatures}.`
        : `The signatures are now ${after.signatures}.`
  if (action === 'update') return signatures || 'The signatures were updated.'
  const program = !after.version ? '' : after.version === before.version ? `THOR was already on ${after.version}.` : before.version ? `THOR: ${before.version} → ${after.version}.` : `THOR is now ${after.version}.`
  return [program, signatures].filter(Boolean).join(' ') || 'THOR and the signatures were upgraded.'
}
