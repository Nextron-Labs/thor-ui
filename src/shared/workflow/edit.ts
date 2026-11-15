import { parseTemplate, renameStepRefs } from './refs'
import { clone, findStep, isCleanup, placedSteps, templateFields } from './steps'
import type { CleanupStep, ForEachNode, Step, WorkflowDefinition } from './types'

/**
 * Changes to a definition, as the editor makes them. Each returns a new definition and leaves the one it was given as it was, so the page
 * can keep the previous state and compare.
 */

/** Gives a step (or the For each) a new key and rewrites every reference to it, the cleanup "undoes" lists and the publish steps' scan. */
export function renameKey(def: WorkflowDefinition, from: string, to: string): WorkflowDefinition {
  const next = clone(def)
  if (from === to) return next
  for (const p of placedSteps(next)) {
    const s = p.step
    if (s.key === from) s.key = to
    for (const f of templateFields(s)) if (f.value.includes(from)) f.set(s, renameStepRefs(f.value, from, to))
    if (s.kind === 'publish-reports' && s.config.scanStep === from) s.config.scanStep = to
    if (isCleanup(s)) s.undoes = s.undoes.map((k) => (k === from ? to : k))
  }
  for (const n of next.steps) {
    if (n.kind !== 'for-each') continue
    if (n.key === from) n.key = to
    n.collection = renameStepRefs(n.collection, from, to)
  }
  return next
}

/** Gives a parameter a new name and rewrites every reference to it ({{ params.<name> }}) and the input lists that take their rows from it. */
export function renameParam(def: WorkflowDefinition, from: string, to: string): WorkflowDefinition {
  const next = clone(def)
  if (from === to) return next
  const rewrite = (t: string) => {
    if (!t.includes(from)) return t
    let out = ''
    let pos = 0
    for (const r of parseTemplate(t).refs) {
      if (r.path[0] !== 'params' || r.path[1] !== from) continue
      out += t.slice(pos, r.start) + r.raw.replace(new RegExp(`params\\.${from}(?=[.\\s}?])`), `params.${to}`)
      pos = r.end
    }
    return out + t.slice(pos)
  }
  for (const p of next.parameters) if (p.name === from) p.name = to
  for (const p of placedSteps(next)) {
    for (const f of templateFields(p.step)) f.set(p.step, rewrite(f.value))
    if (p.step.kind === 'input-list' && p.step.config.parameter === from) p.step.config.parameter = to
  }
  for (const n of next.steps) if (n.kind === 'for-each') n.collection = rewrite(n.collection)
  return next
}

/** Where a step sits: the list that holds it, so that it can be moved or removed there. */
function holder(def: WorkflowDefinition, id: string): (Step | CleanupStep | ForEachNode)[] | undefined {
  if (def.steps.some((n) => n.id === id)) return def.steps
  if (def.cleanup.some((s) => s.id === id)) return def.cleanup
  for (const n of def.steps) {
    if (n.kind !== 'for-each') continue
    if (n.steps.some((s) => s.id === id)) return n.steps
    if (n.cleanup.some((s) => s.id === id)) return n.cleanup
  }
}

export function moveNode(def: WorkflowDefinition, id: string, by: -1 | 1): WorkflowDefinition {
  const next = clone(def)
  const list = holder(next, id)
  if (!list) return next
  const i = list.findIndex((x) => x.id === id)
  const j = i + by
  if (j < 0 || j >= list.length) return next
  ;[list[i], list[j]] = [list[j], list[i]]
  return next
}

/**
 * Moves a step that runs once into the For each: a step before the For each becomes its first step, one after it its last (audit L-61: a
 * step could only be removed and built again). References that no longer fit (a value the For each step needs from a step that now runs for
 * every item) are said by the checks of the workflow.
 */
export function moveIntoLoop(def: WorkflowDefinition, id: string): WorkflowDefinition {
  const next = clone(def)
  const at = next.steps.findIndex((n) => n.id === id)
  const loopAt = next.steps.findIndex((n) => n.kind === 'for-each')
  if (at < 0 || loopAt < 0 || next.steps[at].kind === 'for-each') return next
  const loop = next.steps[loopAt] as ForEachNode
  const [step] = next.steps.splice(at, 1) as Step[]
  if (at < loopAt) loop.steps.unshift(step)
  else loop.steps.push(step)
  return next
}

/** Moves a step of the For each out of it: the first step goes just before the For each, any other just after it. */
export function moveOutOfLoop(def: WorkflowDefinition, id: string): WorkflowDefinition {
  const next = clone(def)
  const loopAt = next.steps.findIndex((n) => n.kind === 'for-each')
  const loop = next.steps[loopAt] as ForEachNode | undefined
  const at = loop ? loop.steps.findIndex((s) => s.id === id) : -1
  if (!loop || at < 0) return next
  const [step] = loop.steps.splice(at, 1)
  // There is no item to skip outside the For each.
  if (step.onFailure === 'skip-item') step.onFailure = 'stop'
  next.steps.splice(at === 0 ? loopAt : loopAt + 1, 0, step)
  return next
}

export function removeNode(def: WorkflowDefinition, id: string): WorkflowDefinition {
  const next = clone(def)
  const list = holder(next, id)
  if (!list) return next
  const [gone] = list.splice(list.findIndex((x) => x.id === id), 1)
  // A cleanup step that undid the removed step would name a step that is no longer there, which the editor cannot show to untick.
  const keys = new Set([gone.key, ...(gone.kind === 'for-each' ? [...gone.steps, ...gone.cleanup].map((s) => s.key) : [])])
  for (const c of [...next.cleanup, ...next.steps.flatMap((n) => (n.kind === 'for-each' ? n.cleanup : []))]) c.undoes = c.undoes.filter((k) => !keys.has(k))
  return next
}

export function updateStep(def: WorkflowDefinition, id: string, change: (s: Step | CleanupStep | ForEachNode) => void): WorkflowDefinition {
  const next = clone(def)
  const list = holder(next, id)
  const node = list?.find((x) => x.id === id)
  if (node) change(node)
  return next
}

export type Section = { kind: 'main' } | { kind: 'cleanup' } | { kind: 'loop'; loopId: string } | { kind: 'loop-cleanup'; loopId: string }

export function insertNode(def: WorkflowDefinition, section: Section, node: Step | CleanupStep | ForEachNode, at?: number): WorkflowDefinition {
  const next = clone(def)
  const loop = 'loopId' in section ? (next.steps.find((n) => n.id === section.loopId) as ForEachNode | undefined) : undefined
  const list: (Step | CleanupStep | ForEachNode)[] | undefined =
    section.kind === 'main' ? next.steps : section.kind === 'cleanup' ? next.cleanup : section.kind === 'loop' ? loop?.steps : loop?.cleanup
  if (!list) return next
  list.splice(at ?? list.length, 0, node)
  return next
}

/** A copy of a step with a new id and key, placed after it. */
export function duplicateStep(def: WorkflowDefinition, id: string, newId: string, newKey: string): WorkflowDefinition {
  const found = findStep(def, id)
  if (!found) return clone(def)
  const copy = { ...clone(found.step), id: newId, key: newKey, title: `${found.step.title} (copy)` }
  const next = clone(def)
  const list = holder(next, id)!
  list.splice(list.findIndex((x) => x.id === id) + 1, 0, copy)
  return next
}
