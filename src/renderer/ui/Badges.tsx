import { Ban, CircleAlert, CircleCheck, CircleHelp, CircleX, Clock, Info, LoaderCircle, ShieldAlert, TriangleAlert, Unplug, type LucideIcon } from 'lucide-react'
import type { RunState, Severity } from '../../shared/types'
import { formatCount } from '../../shared/format'
import { Ic } from './Ic'

export const SEVERITY: Record<Severity, { tone: string; icon: LucideIcon; plural: string }> = {
  Alert: { tone: 'alert', icon: ShieldAlert, plural: 'Alerts' },
  Warning: { tone: 'warning', icon: TriangleAlert, plural: 'Warnings' },
  Notice: { tone: 'notice', icon: Info, plural: 'Notices' }
}

/** Threat severity: shape (icon), colour and word together. */
export function SeverityBadge({ severity }: { severity: Severity }) {
  const s = SEVERITY[severity]
  return (
    <span className={`badge badge--${s.tone}`}>
      <Ic as={s.icon} size={14} />
      {severity}
    </span>
  )
}

export function SevCount({ severity, count }: { severity: Severity; count: number }) {
  const s = SEVERITY[severity]
  const label = `${formatCount(count)} ${count === 1 ? severity : s.plural}`
  return (
    <span className={`sevcount sevcount--${count === 0 ? 'zero' : s.tone}`} title={label} aria-label={label}>
      <Ic as={s.icon} size={14} />
      <span aria-hidden="true">{formatCount(count)}</span>
    </span>
  )
}

const STATE: Record<RunState, { tone: string; icon: LucideIcon; spin?: boolean }> = {
  Queued: { tone: '', icon: Clock },
  Starting: { tone: 'accent', icon: LoaderCircle, spin: true },
  Running: { tone: 'accent', icon: LoaderCircle, spin: true },
  Finalizing: { tone: 'accent', icon: LoaderCircle, spin: true },
  Cancelling: { tone: 'accent', icon: LoaderCircle, spin: true },
  Completed: { tone: 'success', icon: CircleCheck },
  'Completed with issues': { tone: 'warning', icon: CircleAlert },
  Failed: { tone: 'alert', icon: CircleX },
  Cancelled: { tone: '', icon: Ban },
  Interrupted: { tone: 'warning', icon: Unplug }
}

/** Execution state of a scan (separate from findings and from scan issues): its icon in the state's colour and its name, without a box. */
export function StateBadge({ state }: { state: RunState }) {
  // A state this version does not know (a record of a newer version) is shown as it is, not as a crash of the whole page.
  const s = STATE[state] ?? { tone: '', icon: CircleHelp }
  return (
    <span className={`label ${s.tone ? `label--${s.tone}` : 'label--quiet'}`}>
      <Ic as={s.icon} size={14} className={s.spin ? 'spinner' : ''} />
      {state}
    </span>
  )
}

export function PartialBadge() {
  return <span className="badge badge--outline">Partial results</span>
}

export function ArchivedBadge() {
  return <span className="badge badge--outline">Archived</span>
}

/** An element that has been in progress for 15 minutes or more: THOR may be stuck on it. A question, not a verdict. */
export function HangingBadge({ title }: { title?: string }) {
  return (
    <span className="badge badge--warning" title={title ?? 'This element has been in progress for 15 minutes or more. THOR may be stuck on it. You can skip it; the rest of the scan continues.'}>
      <Ic as={TriangleAlert} size={14} />
      Hanging?
    </span>
  )
}

/** What "Beta" means for workflows, said the same in the navigation's tooltip and on the Workflows page. */
export const WORKFLOWS_BETA = 'Workflows are in beta: their steps and options, and the format of saved and exported workflows, may still change in a later version of THOR UI.'

/** A feature that may still change after its first release. */
export function BetaBadge({ title }: { title?: string }) {
  return (
    <span className="badge badge--accent badge--outline badge--sm" title={title}>
      Beta
    </span>
  )
}
