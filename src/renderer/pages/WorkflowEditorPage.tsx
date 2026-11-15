import { ArrowDown, ArrowUp, ChevronRight, CircleAlert, Copy, LogIn, LogOut, Plus, Repeat, Save, Settings2, Trash2, Play, TriangleAlert, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { duplicateStep, insertNode, moveIntoLoop, moveNode, moveOutOfLoop, removeNode, renameKey, renameParam, updateStep, type Section } from '../../shared/workflow/edit'
import { allKeys, clone, keyFor, newCleanupStep, newDefinition, newForEach, newId, newStep, placedSteps, STEP_KINDS, STEP_TYPES } from '../../shared/workflow/steps'
import type { CleanupStep, ForEachNode, Step, StepKind, WorkflowDefinition, WorkflowIssue } from '../../shared/workflow/types'
import { errorsOf, validateDefinition } from '../../shared/workflow/validate'
import { cleanError } from '../lib/hooks'
import { hrefFor, leaveTo, navigate, setLeaveGuard } from '../lib/router'
import { useUnsavedWork } from '../lib/unsaved'
import { useLab } from '../lib/store'
import { useShells } from '../lib/workflows'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { ConfirmDialog } from '../ui/Dialog'
import { EmptyState } from '../ui/EmptyState'
import { Ic } from '../ui/Ic'
import { STEP_ICONS } from './workflow/icons'
import { StartDialog } from './workflow/StartDialog'
import { needsReview, NOT_REVIEWED, ReviewDialog } from './workflow/WorkflowCommands'
import { LoopPanel, StepPanel, WorkflowPanel } from './workflow/StepPanel'
import { closeWhenFocusLeaves, menuKeyDown } from '../ui/menuKeys'

type Selected = { kind: 'workflow' } | { kind: 'node'; id: string }

/** The Add step list of a section: the kinds of step it takes, each with what it does. A disclosure of buttons, reachable with Tab. */
function AddStep({ label, kinds, onAdd, extra }: { label: string; kinds: StepKind[]; onAdd: (k: StepKind) => void; extra?: { label: string; summary: string; onPick: () => void } }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    box.current?.querySelector<HTMLButtonElement>('.wf-menu button')?.focus()
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  const pick = (f: () => void) => {
    f()
    setOpen(false)
  }
  return (
    <div
      className="wf-add"
      ref={box}
      onKeyDown={(e) => menuKeyDown(e, open, box, trigger, () => setOpen(false))}
      onBlur={(e) => closeWhenFocusLeaves(e, open, box, () => setOpen(false))}
    >
      <Button ref={trigger} variant="ghost" size="sm" icon={Plus} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {label}
      </Button>
      {open && (
        <div className="wf-menu wf-menu--steps" role="group" aria-label={label}>
          {kinds.map((k) => (
            <button key={k} type="button" className="wf-menu__item wf-menu__item--step" onClick={() => pick(() => onAdd(k))}>
              <Ic as={STEP_ICONS[k]} size={16} />
              <span>
                <span className="wf-menu__title">{STEP_TYPES[k].label}</span>
                <span className="meta">{STEP_TYPES[k].summary}</span>
              </span>
            </button>
          ))}
          {extra && (
            <button type="button" className="wf-menu__item wf-menu__item--step" onClick={() => pick(extra.onPick)}>
              <Ic as={Repeat} size={16} />
              <span>
                <span className="wf-menu__title">{extra.label}</span>
                <span className="meta">{extra.summary}</span>
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function StepRow({
  step,
  marker,
  selected,
  issues,
  first,
  last,
  onSelect,
  onMove,
  onDuplicate,
  onRemove,
  loopMove
}: {
  step: Step | CleanupStep
  marker: string
  selected: boolean
  issues: WorkflowIssue[]
  first: boolean
  last: boolean
  onSelect: () => void
  onMove: (by: -1 | 1) => void
  onDuplicate: () => void
  onRemove: () => void
  /** Into or out of the For each (audit L-61). */
  loopMove?: { into: boolean; run: () => void }
}) {
  const errors = issues.filter((i) => i.severity === 'error').length
  const warnings = issues.length - errors
  return (
    <li className="wf-step" aria-current={selected || undefined}>
      <button type="button" className="wf-step__main" onClick={onSelect} aria-label={`${STEP_TYPES[step.kind].label}: ${step.title}${errors ? `, ${errors} problem${errors === 1 ? '' : 's'}` : ''}`}>
        <Ic as={STEP_ICONS[step.kind]} size={16} className="wf-step__icon" />
        <span className="wf-step__text">
          <span className="wf-type">{STEP_TYPES[step.kind].label}</span>
          <span className="wf-step__title">{step.title || <span className="faint">Untitled</span>}</span>
        </span>
        <span className="wf-step__marker">{marker}</span>
        {errors > 0 && <Ic as={CircleAlert} size={16} className="status--err" />}
        {!errors && warnings > 0 && <Ic as={TriangleAlert} size={16} className="status--warn" />}
      </button>
      <span className="wf-step__tools">
        <Button variant="ghost" size="sm" iconOnly icon={ArrowUp} aria-label={`Move ${step.title} up`} title="Move up" disabled={first} onClick={() => onMove(-1)} />
        <Button variant="ghost" size="sm" iconOnly icon={ArrowDown} aria-label={`Move ${step.title} down`} title="Move down" disabled={last} onClick={() => onMove(1)} />
        {loopMove && (
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon={loopMove.into ? LogIn : LogOut}
            aria-label={`Move ${step.title} ${loopMove.into ? 'into' : 'out of'} the For each`}
            title={loopMove.into ? 'Move into the For each: it then runs for every item' : 'Move out of the For each: it then runs once'}
            onClick={loopMove.run}
          />
        )}
        <Button variant="ghost" size="sm" iconOnly icon={Copy} aria-label={`Duplicate ${step.title}`} title="Duplicate" onClick={onDuplicate} />
        <Button variant="ghost" size="sm" iconOnly icon={Trash2} aria-label={`Remove ${step.title}`} title="Remove" onClick={onRemove} />
      </span>
    </li>
  )
}

export function WorkflowEditorPage({ id }: { id: string }) {
  const { capabilities } = useLab()
  const platform = capabilities.platform.split(' ')[0]
  const { shells, refresh: refreshShells } = useShells()
  const [def, setDef] = useState<WorkflowDefinition>()
  const [saved, setSaved] = useState<string>()
  const [isNew, setIsNew] = useState(false)
  const [loadError, setLoadError] = useState<string>()
  const [selected, setSelected] = useState<Selected>({ kind: 'workflow' })
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string }>()
  const [starting, setStarting] = useState<WorkflowDefinition | null>(null)
  const [leaving, setLeaving] = useState<string>()
  const [undo, setUndo] = useState<{ text: string; def: WorkflowDefinition }>()
  const [reviewing, setReviewing] = useState(false)
  /** Cmd/Ctrl+S: what the Save button does now (audit L-61). */
  const saveKey = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        saveKey.current?.()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    let stale = false
    const load = async (): Promise<{ def?: WorkflowDefinition; isNew: boolean }> => {
      if (id === 'new') return { def: newDefinition(), isNew: true }
      if (id.startsWith('example-')) return { def: await window.lab.workflowFromExample(id.slice('example-'.length)), isNew: true }
      return { def: await window.lab.workflow(id), isNew: false }
    }
    load().then(
      (r) => {
        if (stale) return
        if (!r.def) return setLoadError('This workflow is not available. It may have been deleted.')
        setDef(r.def)
        setIsNew(r.isNew)
        // A new workflow nobody has changed yet has nothing to lose (audit L-61: leaving it asked "Leave without saving?").
        setSaved(JSON.stringify(r.def))
      },
      (e) => !stale && setLoadError(cleanError(e))
    )
    return () => {
      stale = true
    }
  }, [id])

  const issues = useMemo(() => (def ? validateDefinition(def, { shells: shells.length ? shells : undefined }) : []), [def, shells])
  const errors = errorsOf(issues)
  const dirty = !!def && JSON.stringify(def) !== saved
  // Unsaved work holds navigation: the person is asked first.
  useEffect(() => {
    setLeaveGuard(dirty ? (to) => (setLeaving(to), false) : undefined)
    return () => setLeaveGuard(undefined)
  }, [dirty])
  // And closing the window, quitting or reloading ask too (audit M-28).
  useUnsavedWork(dirty ? `The workflow “${def?.name || 'Untitled workflow'}”` : undefined)

  if (loadError) return <div className="page"><EmptyState icon={CircleAlert} title="This workflow cannot be opened" actions={<Button onClick={() => navigate({ name: 'workflows' })}>Back to workflows</Button>}>{loadError}</EmptyState></div>
  if (!def) return null

  const edit = (next: WorkflowDefinition) => {
    setDef(next)
    setMessage(undefined)
    setUndo((u) => (u && u.def !== def ? undefined : u))
  }
  const loopIndex = def.steps.findIndex((n) => n.kind === 'for-each')
  const loop = loopIndex >= 0 ? (def.steps[loopIndex] as ForEachNode) : undefined
  const before = (loop ? def.steps.slice(0, loopIndex) : def.steps) as Step[]
  const after = (loop ? def.steps.slice(loopIndex + 1) : []) as Step[]
  const issuesOf = (stepId: string) => issues.filter((i) => i.stepId === stepId)
  const sel = selected.kind === 'node' ? selected.id : undefined

  const add = (section: Section, kind: StepKind, at?: number) => {
    const step = section.kind === 'cleanup' || section.kind === 'loop-cleanup' ? newCleanupStep(kind as 'command', def, platform) : newStep(kind, def, platform, undefined, section.kind === 'loop' ? 'loop' : 'main')
    if (kind === 'publish-reports') {
      // The scan step it most likely means: the last one before it.
      const scans = placedSteps(def).filter((p) => p.step.kind === 'thor-scan' && (section.kind === 'main' || section.kind === 'cleanup' ? p.section === 'main' : p.loop?.id === (section as { loopId: string }).loopId))
      if (scans.length) (step.config as { scanStep: string }).scanStep = scans[scans.length - 1].step.key
    }
    edit(insertNode(def, section, step, at))
    setSelected({ kind: 'node', id: step.id })
  }

  const addLoop = (at?: number) => {
    const lists = placedSteps(def).filter((p) => p.section === 'main' && ['find-files', 'find-folders', 'input-list'].includes(p.step.kind))
    const last = lists[lists.length - 1]?.step
    const collection = last ? `{{ steps.${last.key}.${last.kind === 'find-files' ? 'files' : last.kind === 'find-folders' ? 'folders' : 'items'} }}` : ''
    const node = newForEach(def, collection)
    edit(insertNode(def, { kind: 'main' }, node, at))
    setSelected({ kind: 'node', id: node.id })
  }

  const rowFor = (step: Step | CleanupStep, list: (Step | CleanupStep | ForEachNode)[], marker: string) => {
    const i = list.findIndex((x) => x.id === step.id)
    const inLoop = !!loop && list === loop.steps
    const onceStep = !!loop && list === def.steps
    return (
      <StepRow
        key={step.id}
        step={step}
        marker={marker}
        selected={sel === step.id}
        issues={issuesOf(step.id)}
        first={i === 0}
        last={i === list.length - 1}
        onSelect={() => setSelected({ kind: 'node', id: step.id })}
        onMove={(by) => edit(moveNode(def, step.id, by))}
        onDuplicate={() => {
          const nid = newId()
          edit(duplicateStep(def, step.id, nid, keyFor(`${step.key} copy`, allKeys(def))))
          setSelected({ kind: 'node', id: nid })
        }}
        onRemove={() => {
          setUndo({ text: `Removed “${step.title || STEP_TYPES[step.kind].label}”.`, def })
          edit(removeNode(def, step.id))
          setSelected({ kind: 'workflow' })
        }}
        loopMove={inLoop ? { into: false, run: () => edit(moveOutOfLoop(def, step.id)) } : onceStep ? { into: true, run: () => edit(moveIntoLoop(def, step.id)) } : undefined}
      />
    )
  }

  const save = async (): Promise<WorkflowDefinition | undefined> => {
    setBusy(true)
    try {
      const r = await window.lab.saveWorkflow(def)
      if (!r.definition) throw new Error(r.error ?? 'The workflow could not be saved.')
      setDef(r.definition)
      setSaved(JSON.stringify(r.definition))
      setMessage({ tone: 'success', text: errorsOf(r.issues ?? []).length ? 'Saved. It cannot start until the problems listed are solved.' : 'Saved.' })
      if (isNew) {
        setIsNew(false)
        // The address names the saved workflow from now on, without opening the page anew.
        window.history.replaceState(null, '', hrefFor({ name: 'workflow', id: r.definition.id }))
      }
      return r.definition
    } catch (e) {
      setMessage({ tone: 'error', text: cleanError(e) })
    } finally {
      setBusy(false)
    }
  }

  const selectedNode = sel ? (def.steps.find((n) => n.id === sel) ?? placedSteps(def).find((p) => p.step.id === sel)?.step) : undefined
  const firstError = errors[0]
  saveKey.current = dirty || isNew ? () => void save() : undefined
  const unreviewed = needsReview(def)
  /** Start, after a review when the workflow came from a file and has not been reviewed (audit M-47). */
  const startNow = async () => {
    const d = dirty || isNew ? await save() : def
    if (!d) return
    if (needsReview(d)) setReviewing(true)
    else setStarting(d)
  }

  return (
    <div className="wfedit">
      <header className="wfedit__head">
        <nav className="crumbs" aria-label="Breadcrumb">
          <a href={hrefFor({ name: 'workflows' })}>Workflows</a>
          <Ic as={ChevronRight} size={14} />
          <span aria-current="page">{def.name || 'Untitled workflow'}</span>
        </nav>
        <div className="runhead__title">
          <h1 className="h1">{def.name || 'Untitled workflow'}</h1>
          {dirty && <span className="badge badge--outline">Unsaved changes</span>}
          {unreviewed && <span className="badge badge--warning">{NOT_REVIEWED}</span>}
          <div className="runhead__actions">
            {errors.length > 0 ? (
              <button type="button" className="linkbtn status--err wf-problems" onClick={() => setSelected(firstError.stepId ? { kind: 'node', id: firstError.stepId } : { kind: 'workflow' })}>
                <Ic as={CircleAlert} size={14} />
                {errors.length === 1 ? '1 problem' : `${errors.length} problems`} before it can start
              </button>
            ) : (
              <span className="meta status--ok">Ready to start</span>
            )}
            <Button icon={Save} loading={busy} onClick={() => void save()} disabled={!dirty && !isNew}>
              Save
            </Button>
            <Button
              variant="primary"
              icon={Play}
              disabled={errors.length > 0 || busy}
              title={errors.length ? 'Solve the problems listed first' : undefined}
              onClick={() => void startNow()}
            >
              {dirty || isNew ? 'Save and start' : unreviewed ? 'Review and start' : 'Start'}
            </Button>
          </div>
        </div>
        {message && <p className={`notice-line ${message.tone === 'error' ? 'status--err' : ''}`} role={message.tone === 'error' ? 'alert' : 'status'}>{message.text}</p>}
        {undo && (
          <p className="notice-line" role="status">
            <span>{undo.text}</span>
            <button
              type="button"
              className="linkbtn"
              onClick={() => {
                setDef(undo.def)
                setUndo(undefined)
              }}
            >
              Undo
            </button>
            <Button variant="ghost" size="sm" iconOnly icon={X} aria-label="Close this message" title="Close" onClick={() => setUndo(undefined)} />
          </p>
        )}
      </header>
      <div className="wfedit__body">
        <div className="wfedit__seq" aria-label="Steps">
          <button type="button" className="wf-step__main wf-settings" aria-current={selected.kind === 'workflow' || undefined} onClick={() => setSelected({ kind: 'workflow' })}>
            <Ic as={Settings2} size={16} />
            <span className="wf-step__text">
              <span className="wf-type">Workflow</span>
              <span className="wf-step__title">Name, description and parameters</span>
            </span>
            <span className="wf-step__marker">{def.parameters.length ? `${def.parameters.length} parameter${def.parameters.length === 1 ? '' : 's'}` : 'No parameters'}</span>
            {issues.some((i) => !i.stepId && i.severity === 'error') && <Ic as={CircleAlert} size={16} className="status--err" />}
          </button>

          <section className="wf-seq-section" aria-labelledby="seq-once">
            <h2 className="wf-seq-section__title" id="seq-once">
              {loop ? 'Runs once, before the items' : 'Steps'}
            </h2>
            {before.length === 0 && !loop && <p className="meta">Add the first step. A For each repeats steps for every item of a list, such as the files a Find files step found.</p>}
            <ol className="wf-steps">{before.map((s) => rowFor(s, def.steps, 'Once'))}</ol>
            <AddStep
              label="Add step"
              kinds={STEP_KINDS}
              onAdd={(k) => add({ kind: 'main' }, k, loop ? loopIndex : undefined)}
              extra={loop ? undefined : { label: 'For each item', summary: 'Repeats the steps inside it for every item of a list. One per workflow.', onPick: () => addLoop() }}
            />
          </section>

          {loop && (
            <section className="wf-loop" aria-labelledby="seq-loop" data-selected={sel === loop.id || undefined}>
              <div className="wf-loop__head">
                <button type="button" className="wf-step__main" aria-current={sel === loop.id || undefined} onClick={() => setSelected({ kind: 'node', id: loop.id })}>
                  <Ic as={Repeat} size={16} />
                  <span className="wf-step__text">
                    <span className="wf-type" id="seq-loop">For each item</span>
                    <span className="wf-step__title">{loop.title || 'For each item'}</span>
                    <span className="meta">
                      {loop.collection ? <span className="mono">{loop.collection}</span> : <span className="status--err">Choose the list of items</span>} · up to {loop.maxActive} at a time{loop.confirmItems ? ' · you choose the items' : ''}
                    </span>
                  </span>
                  {issuesOf(loop.id).some((i) => i.severity === 'error') && <Ic as={CircleAlert} size={16} className="status--err" />}
                </button>
                <span className="wf-step__tools">
                  <Button variant="ghost" size="sm" iconOnly icon={ArrowUp} aria-label="Move the For each up" title="Move up" disabled={loopIndex === 0} onClick={() => edit(moveNode(def, loop.id, -1))} />
                  <Button variant="ghost" size="sm" iconOnly icon={ArrowDown} aria-label="Move the For each down" title="Move down" disabled={loopIndex === def.steps.length - 1} onClick={() => edit(moveNode(def, loop.id, 1))} />
                  <Button variant="ghost" size="sm" iconOnly icon={Trash2} aria-label="Remove the For each and its steps" title="Remove the For each and its steps" onClick={() => {
                    setUndo({ text: `Removed the For each with ${loop.steps.length + loop.cleanup.length === 1 ? 'its step' : `its ${loop.steps.length + loop.cleanup.length} steps`}.`, def })
                    edit(removeNode(def, loop.id))
                    setSelected({ kind: 'workflow' })
                  }} />
                </span>
              </div>
              <ol className="wf-steps">{loop.steps.map((s) => rowFor(s, loop.steps, 'Each item'))}</ol>
              <AddStep label="Add step for each item" kinds={STEP_KINDS} onAdd={(k) => add({ kind: 'loop', loopId: loop.id }, k)} />
              <h3 className="wf-seq-section__title wf-seq-section__title--sub">Cleanup for each item</h3>
              {loop.cleanup.length === 0 && <p className="meta">Undo what the steps above prepared (unmount, disconnect). Runs after each item, also when it failed or was stopped, as you configure.</p>}
              <ol className="wf-steps">{loop.cleanup.map((s) => rowFor(s, loop.cleanup, 'Item cleanup'))}</ol>
              <AddStep label="Add cleanup step" kinds={['command', 'publish-reports']} onAdd={(k) => add({ kind: 'loop-cleanup', loopId: loop.id }, k)} />
            </section>
          )}

          {loop && (
            <section className="wf-seq-section" aria-labelledby="seq-after">
              <h2 className="wf-seq-section__title" id="seq-after">
                Runs once, after the items
              </h2>
              <ol className="wf-steps">{after.map((s) => rowFor(s, def.steps, 'Once'))}</ol>
              <AddStep label="Add step" kinds={STEP_KINDS} onAdd={(k) => add({ kind: 'main' }, k)} />
            </section>
          )}

          <section className="wf-seq-section" aria-labelledby="seq-cleanup">
            <h2 className="wf-seq-section__title" id="seq-cleanup">
              Workflow cleanup
            </h2>
            {def.cleanup.length === 0 && <p className="meta">Runs once at the end, by how the run ended.</p>}
            <ol className="wf-steps">{def.cleanup.map((s) => rowFor(s, def.cleanup, 'Cleanup'))}</ol>
            <AddStep label="Add cleanup step" kinds={['command', 'publish-reports']} onAdd={(k) => add({ kind: 'cleanup' }, k)} />
          </section>
        </div>

        <aside className="wfedit__panel" aria-label="Settings of the selected step">
          {selected.kind === 'workflow' || !selectedNode ? (
            <WorkflowPanel
              def={def}
              issues={issues}
              onChange={(m) => {
                const next = clone(def)
                m(next)
                edit(next)
              }}
              onRenameParam={(a, b) => edit(renameParam(def, a, b))}
            />
          ) : selectedNode.kind === 'for-each' ? (
            <LoopPanel def={def} loop={selectedNode} issues={issuesOf(selectedNode.id)} onChange={(m) => edit(updateStep(def, selectedNode.id, (n) => m(n as ForEachNode)))} onRename={(a, b) => edit(renameKey(def, a, b))} />
          ) : (
            <StepPanel key={selectedNode.id} def={def} step={selectedNode} issues={issuesOf(selectedNode.id)} shells={shells} onCheckShells={() => refreshShells(true)} onChange={(m) => edit(updateStep(def, selectedNode.id, (n) => m(n as Step)))} onRename={(a, b) => edit(renameKey(def, a, b))} />
          )}
        </aside>
      </div>
      {errors.length > 0 && def.steps.length > 0 && (
        <div className="wfedit__foot">
          <Banner tone="warning" title={`${errors.length === 1 ? 'One problem keeps' : `${errors.length} problems keep`} the workflow from starting`}>
            <ul className="wf-issues">
              {errors.slice(0, 6).map((i, n) => {
                const step = i.stepId ? (placedSteps(def).find((p) => p.step.id === i.stepId)?.step ?? def.steps.find((x) => x.id === i.stepId)) : undefined
                return (
                  <li key={n}>
                    <button type="button" className="linkbtn" onClick={() => setSelected(i.stepId ? { kind: 'node', id: i.stepId } : { kind: 'workflow' })}>
                      {step ? step.title : 'Workflow'}
                    </button>
                    : {i.message}
                  </li>
                )
              })}
              {errors.length > 6 && <li>and {errors.length - 6} more</li>}
            </ul>
          </Banner>
        </div>
      )}
      {starting && <StartDialog definition={starting} onClose={() => setStarting(null)} onStarted={(rid) => leaveTo(hrefFor({ name: 'workflow-run', id: rid }))} />}
      {leaving && (
        <ConfirmDialog
          title="Leave with unsaved changes?"
          tone="primary"
          confirmLabel="Save and leave"
          alt={{ label: 'Discard changes', onClick: () => leaveTo(leaving) }}
          cancelLabel="Keep editing"
          onClose={() => setLeaving(undefined)}
          onConfirm={async () => {
            const to = leaving
            setLeaving(undefined)
            if (await save()) leaveTo(to)
          }}
        >
          Save the changes to “{def.name || 'Untitled workflow'}” first, or discard them. A workflow with problems can be saved; it cannot start until they are solved.
        </ConfirmDialog>
      )}
      {reviewing && (
        <ReviewDialog
          def={def}
          thenStart
          onClose={() => setReviewing(false)}
          onReviewed={(d) => {
            setReviewing(false)
            setDef(d)
            setSaved(JSON.stringify(d))
            setStarting(d)
          }}
        />
      )}
    </div>
  )
}
