import { useMemo } from 'react'
import { checkFlagsText, thorSaid } from '../../shared/customFlags'
import type { FlagCheck, ValidationIssue } from '../../shared/types'
import { useLab } from './store'
import { useFlagCheck } from './useFlagCheck'

/** The sentence for flags THOR refused: what it reported, and this application's advice for the usual cause. */
export const refusedByThor = (check: FlagCheck, flags = 'these flags') => `THOR does not accept ${flags}. ${thorSaid(check.message ?? '')}${check.hint ? ` ${check.hint}` : ''}`

/**
 * The custom flags of Settings → Advanced as a scan will get them, for the pages that start one: the arguments, and what is wrong with them.
 * What THOR UI refuses is known at once; THOR is asked about the rest (one question, a few milliseconds); what the last attempt to start a
 * scan answered (`issues`) comes first, because that is what the main process will refuse again.
 */
export function useCustomFlags(text: string, issues: ValidationIssue[] = []): { args: string[]; problems: string[] } {
  const { scanner } = useLab()
  const { args, problems: own } = useMemo(() => checkFlagsText(text), [text])
  const readable = args.length > 0 && own.length === 0
  const view = useFlagCheck(text, readable && !!scanner?.ok, `${scanner?.binary}|${scanner?.version}`, 0)
  const refused = issues.filter((i) => i.field === 'customFlags').map((i) => i.message)
  const fromThor = view.check?.status === 'rejected' ? [refusedByThor(view.check, 'them')] : []
  return { args, problems: refused.length > 0 ? refused : own.length > 0 ? own : fromThor }
}
