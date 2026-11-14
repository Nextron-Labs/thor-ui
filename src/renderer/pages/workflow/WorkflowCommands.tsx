import { useEffect, useRef, type ReactNode } from 'react'
import { formatShortDateTime, plural } from '../../../shared/format'
import { placedSteps, SHELLS, type Placed } from '../../../shared/workflow/steps'
import type { CommandConfig, PublishConfig, WorkflowDefinition } from '../../../shared/workflow/types'
import { Button } from '../../ui/Button'

/**
 * What a workflow runs on this computer: every command with its shell and script, and every place it publishes reports to. Shown before an
 * imported workflow first starts, in the start dialog, and before an interrupted run is continued (audit M-47: a workflow from a file could
 * be started without its commands being seen, often on a workstation where they run as an administrator).
 */

const WHERE: Record<Placed['section'], string> = { main: 'Runs once', loop: 'For each item', 'loop-cleanup': 'Cleanup of each item', cleanup: 'Workflow cleanup' }

export function commandsOf(def: WorkflowDefinition) {
  const placed = placedSteps(def)
  return { commands: placed.filter((p) => p.step.kind === 'command'), publish: placed.filter((p) => p.step.kind === 'publish-reports') }
}

/** "2 commands, publishes to 1 place", for a summary line. */
export function commandsSummary(def: WorkflowDefinition): string {
  const { commands, publish } = commandsOf(def)
  if (!commands.length && !publish.length) return 'It runs no commands of its own and publishes nothing.'
  return [commands.length ? `It runs ${plural(commands.length, 'command')}` : 'It runs no commands of its own', publish.length ? `publishes reports to ${plural(publish.length, 'place')}` : ''].filter(Boolean).join(' and ') + '.'
}

/** "2 commands, publishes to 1 place", for a heading. */
export function commandsShort(def: WorkflowDefinition): string {
  const { commands, publish } = commandsOf(def)
  return [commands.length ? plural(commands.length, 'command') : 'no commands of its own', publish.length ? `publishes to ${plural(publish.length, 'place')}` : ''].filter(Boolean).join(', ')
}

export function WorkflowCommands({ def }: { def: WorkflowDefinition }) {
  const { commands, publish } = commandsOf(def)
  return (
    <div className="wf-review">
      {commands.length === 0 && <p className="muted">It runs no commands of its own.</p>}
      {commands.map((p) => {
        const c = p.step.config as CommandConfig
        return (
          <section key={p.step.id} className="wf-review__cmd" aria-label={`Command ${p.step.title}`}>
            <div className="wf-review__head">
              <span className="wf-review__title">{p.step.title}</span>
              <span className="meta">
                {WHERE[p.section]} · {SHELLS[c.shell]?.label ?? c.shell}
              </span>
            </div>
            <pre className="wf-review__script">{c.script}</pre>
            {c.inputs.length > 0 && (
              <dl className="wf-review__kv">
                {c.inputs.map((i) => (
                  <div key={i.name}>
                    <dt className="mono">{i.name}</dt>
                    <dd className="mono">{i.value}</dd>
                  </div>
                ))}
              </dl>
            )}
            {c.workingDir && <p className="meta">Working directory: <span className="mono">{c.workingDir}</span></p>}
            {c.checks.verifyScript?.trim() && (
              <>
                <p className="meta">Verification command:</p>
                <pre className="wf-review__script">{c.checks.verifyScript}</pre>
              </>
            )}
          </section>
        )
      })}
      {publish.length > 0 && (
        <section className="wf-review__cmd" aria-label="Where it publishes">
          <div className="wf-review__head">
            <span className="wf-review__title">Publishes reports to</span>
          </div>
          <ul className="wf-review__list">
            {publish.map((p) => (
              <li key={p.step.id}>
                {p.step.title}: <span className="mono">{(p.step.config as PublishConfig).destination || '(no folder yet)'}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

/** A dialog that shows what a workflow runs and asks one question about it. */
export function CommandsDialog({
  title,
  lead,
  def,
  confirmLabel,
  cancelLabel = 'Close',
  onConfirm,
  onClose,
  extra,
  busy
}: {
  title: string
  lead: ReactNode
  def: WorkflowDefinition
  confirmLabel: string
  cancelLabel?: string
  onConfirm: () => void
  onClose: () => void
  extra?: ReactNode
  busy?: boolean
}) {
  const safe = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    safe.current?.focus()
    return () => opener?.focus?.()
  }, [])
  return (
    <>
      <div className="scrim scrim--dialog" onClick={onClose} />
      <div
        className="dialog dialog--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-review-title"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            onClose()
          }
          if (e.key === 'Tab') {
            const f = e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), a[href]')
            const first = f[0]
            const last = f[f.length - 1]
            if (e.shiftKey && document.activeElement === first) {
              e.preventDefault()
              last.focus()
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault()
              first.focus()
            }
          }
        }}
      >
        <h2 className="dialog__title" id="wf-review-title">
          {title}
        </h2>
        <div className="wf-start">
          <div className="muted wf-review__lead">{lead}</div>
          <WorkflowCommands def={def} />
        </div>
        <div className="dialog__actions">
          <button ref={safe} type="button" className="btn" onClick={onClose}>
            {cancelLabel}
          </button>
          {extra}
          <Button variant="primary" loading={busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </>
  )
}

/** Before the first start of an imported workflow. */
export function ReviewDialog({ def, onClose, onReviewed, thenStart }: { def: WorkflowDefinition; onClose: () => void; onReviewed: (def: WorkflowDefinition) => void; thenStart?: boolean }) {
  const from = def.imported
  return (
    <CommandsDialog
      title={`Review “${def.name}”`}
      def={def}
      lead={
        <>
          <p>
            Imported{from?.file ? <> from <span className="mono">{from.file}</span></> : ''}
            {from ? ` on ${formatShortDateTime(from.at)}` : ''}. It runs these commands on this computer with your rights (an administrator's when THOR UI runs as one), and publishes where it says. Read them before
            it first starts: it cannot start until you have marked it as reviewed.
          </p>
          <p>{commandsSummary(def)}</p>
        </>
      }
      confirmLabel={thenStart ? 'Mark as reviewed and start' : 'Mark as reviewed'}
      onConfirm={async () => {
        const updated = await window.lab.markWorkflowReviewed(def.id)
        if (updated) onReviewed(updated)
      }}
      onClose={onClose}
    />
  )
}

/** Shown for a workflow that came from a file and has not been reviewed. */
export const NOT_REVIEWED = 'Imported, not reviewed'

export const needsReview = (def: WorkflowDefinition) => !!def.imported && !def.imported.reviewedAt
