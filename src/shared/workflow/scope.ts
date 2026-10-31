import { soleRef } from './refs'
import { LOOP_OUTPUTS, placedSteps, stepOutputs, type Placed } from './steps'
import type { ForEachNode, ValueKind, WorkflowDefinition, WorkflowParameter } from './types'

/**
 * Which values a step can reference, decided by where it is:
 *  - every step: the parameters and the run (run.id, run.started);
 *  - a step that runs once: the steps before it at the top level (and, after the For each, its counts);
 *  - a step inside the For each: also the current item and the steps before it in the item;
 *  - an item cleanup step: the item and every step of the item;
 *  - a workflow cleanup step: every top-level step.
 * A value of a later step, or of a step inside the For each referenced from outside, is not visible: it does not exist yet, or it
 * exists once per item.
 */
export interface ScopeValue {
  /** The reference, e.g. "steps.mount.dir". */
  path: string
  kind: ValueKind
  fields?: string[]
  /** What it is, in words. */
  label: string
  /** Where it comes from: a step's title, "Parameter", "Current item", "Run". */
  from: string
  sensitive?: boolean
  /** Key of the step that produces it. */
  stepKey?: string
}

const paramKind = (p: WorkflowParameter): { kind: ValueKind; fields?: string[] } =>
  p.type === 'list' ? { kind: 'list' } : p.type === 'table' ? { kind: 'records', fields: p.columns ?? [] } : { kind: 'text' }

function base(def: WorkflowDefinition): ScopeValue[] {
  const out: ScopeValue[] = def.parameters.map((p) => ({ path: `params.${p.name}`, ...paramKind(p), label: p.label || p.name, from: 'Parameter', ...(p.type === 'secret' ? { sensitive: true } : {}) }))
  out.push({ path: 'run.id', kind: 'text', label: 'ID of this run', from: 'Run' })
  out.push({ path: 'run.started', kind: 'text', label: 'Start of this run (YYYYMMDD-HHMMSS)', from: 'Run' })
  return out
}

function outputsOf(p: Placed, def: WorkflowDefinition): ScopeValue[] {
  return stepOutputs(p.step, def.parameters).map((o) => ({ path: `steps.${p.step.key}.${o.name}`, kind: o.kind, fields: o.fields, label: o.label, from: p.step.title, stepKey: p.step.key }))
}

/** What one item of a For each is: a text, or a record with fields. Undefined while its collection does not name a list. */
export function itemShape(def: WorkflowDefinition, loop: ForEachNode): { kind: 'text' | 'record'; fields?: string[] } | undefined {
  const ref = soleRef(loop.collection)
  if (!ref) return undefined
  const loopIndex = def.steps.indexOf(loop)
  const visible = [...base(def), ...topLevelBefore(def, loopIndex)]
  const v = visible.find((x) => x.path === ref.path.join('.'))
  if (!v || v.kind === 'text') return undefined
  return v.kind === 'records' ? { kind: 'record', fields: v.fields ?? [] } : { kind: 'text' }
}

function itemValues(def: WorkflowDefinition, loop: ForEachNode): ScopeValue[] {
  const shape = itemShape(def, loop)
  if (!shape) return [{ path: 'item', kind: 'text', label: 'The current item', from: 'Current item' }]
  if (shape.kind === 'text') return [{ path: 'item', kind: 'text', label: 'The current item', from: 'Current item' }]
  return (shape.fields ?? []).map((f) => ({ path: `item.${f}`, kind: 'text' as const, label: `Field “${f}” of the current item`, from: 'Current item' }))
}

function topLevelBefore(def: WorkflowDefinition, nodeIndex: number): ScopeValue[] {
  const out: ScopeValue[] = []
  const placed = placedSteps(def)
  def.steps.slice(0, nodeIndex).forEach((n, i) => {
    if (n.kind === 'for-each') out.push(...LOOP_OUTPUTS.map((o) => ({ path: `steps.${n.key}.${o.name}`, kind: o.kind, label: o.label, from: n.title, stepKey: n.key })))
    else {
      const p = placed.find((x) => x.section === 'main' && x.index === i)
      if (p) out.push(...outputsOf(p, def))
    }
  })
  return out
}

export function scopeFor(def: WorkflowDefinition, stepId: string): ScopeValue[] {
  const placed = placedSteps(def)
  const me = placed.find((p) => p.step.id === stepId)
  if (!me) return base(def)
  switch (me.section) {
    case 'main':
      return [...base(def), ...topLevelBefore(def, me.nodeIndex!)]
    case 'loop':
    case 'loop-cleanup': {
      const loop = me.loop!
      const inItem = placed.filter((p) => p.section === 'loop' && p.loop === loop && (me.section === 'loop-cleanup' || p.index < me.index))
      return [...base(def), ...topLevelBefore(def, me.nodeIndex!), ...itemValues(def, loop), ...inItem.flatMap((p) => outputsOf(p, def))]
    }
    case 'cleanup':
      return [...base(def), ...topLevelBefore(def, def.steps.length)]
  }
}

/** The values a For each can iterate over: lists visible at its place. */
export function collectionsFor(def: WorkflowDefinition, loop: ForEachNode): ScopeValue[] {
  return [...base(def), ...topLevelBefore(def, def.steps.indexOf(loop))].filter((v) => v.kind !== 'text')
}

/** Where a For each's items come from, for its own validation: what is visible at its place. */
export const scopeAtNode = (def: WorkflowDefinition, nodeIndex: number) => [...base(def), ...topLevelBefore(def, nodeIndex)]
