import { clone, newId } from '../../shared/workflow/steps'
import type { RunListEntry, WorkflowDefinition, WorkflowListEntry } from '../../shared/workflow/types'
import type { WorkflowStore } from './store'

/**
 * Saved workflow definitions: listing them with their last run, saving, copying and deleting them, and reading one from a file someone
 * exported. A definition never holds a secret (secret parameters have no saved value), so exporting one hands out no credentials.
 */

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Throws, with the reason, when this is not a definition THOR UI can open; otherwise a cleaned copy (secret defaults removed). */
export function checkDefinition(raw: unknown): WorkflowDefinition {
  if (!isObject(raw) || raw.format !== 'thor-ui-workflow') throw new Error('This is not a THOR UI workflow.')
  if (raw.schema !== 1) throw new Error(`This workflow was saved by a newer version of THOR UI (format ${raw.schema}). Update THOR UI to open it.`)
  if (typeof raw.name !== 'string' || !Array.isArray(raw.steps) || !Array.isArray(raw.parameters) || !Array.isArray(raw.cleanup)) throw new Error('This workflow file is incomplete or damaged.')
  const steps = [...raw.steps, ...raw.cleanup, ...raw.steps.filter((n: any) => n?.kind === 'for-each').flatMap((n: any) => [...(Array.isArray(n.steps) ? n.steps : [null]), ...(Array.isArray(n.cleanup) ? n.cleanup : [null])])]
  for (const s of steps) {
    if (!isObject(s) || typeof s.id !== 'string' || typeof s.key !== 'string' || typeof s.kind !== 'string') throw new Error('A step of this workflow is incomplete or damaged.')
    if (s.kind !== 'for-each' && (!isObject(s.config) || !isObject(s.retry))) throw new Error(`The step “${s.title ?? s.key}” is incomplete or damaged.`)
  }
  const def = clone(raw) as WorkflowDefinition
  def.description = typeof def.description === 'string' ? def.description : ''
  for (const p of def.parameters) if (p.type === 'secret') delete p.default
  return def
}

export class DefinitionService {
  private problems: string[] = []

  constructor(private store: WorkflowStore) {}

  list(runs: RunListEntry[]): { entries: WorkflowListEntry[]; problems: string[] } {
    const entries: WorkflowListEntry[] = []
    this.problems = []
    for (const f of this.store.listDefinitions()) {
      if (!f.definition) {
        this.problems.push(f.problem!)
        continue
      }
      const last = runs.filter((r) => r.workflowId === f.definition!.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
      entries.push({ definition: f.definition, ...(last ? { lastRun: { id: last.id, status: last.status, createdAt: last.createdAt, ...(last.choosing ? { choosing: true } : {}) } } : {}) })
    }
    entries.sort((a, b) => a.definition.name.localeCompare(b.definition.name))
    return { entries, problems: this.problems }
  }

  /** A definition sent by the page, checked like an imported one (for validation before it is saved). */
  check(raw: unknown): WorkflowDefinition {
    return checkDefinition(raw)
  }

  get(id: string): WorkflowDefinition | undefined {
    return this.store.listDefinitions().find((f) => f.definition?.id === id)?.definition
  }

  save(raw: unknown): WorkflowDefinition {
    const def = checkDefinition(raw)
    def.updatedAt = new Date().toISOString()
    this.store.saveDefinition(def)
    return def
  }

  delete(id: string) {
    this.store.deleteDefinition(id)
  }

  /** A copy under a new name; runs of the original stay with the original. */
  duplicate(id: string): WorkflowDefinition | undefined {
    const def = this.get(id)
    if (!def) return
    const now = new Date().toISOString()
    const copy = { ...clone(def), id: newId(), name: this.freeName(`${def.name} (copy)`), createdAt: now, updatedAt: now }
    this.store.saveDefinition(copy)
    return copy
  }

  /** A definition from an exported file, saved as a new workflow of this computer. */
  import(text: string): WorkflowDefinition {
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      throw new Error('This file is not a THOR UI workflow (it is not JSON).')
    }
    const def = checkDefinition(raw)
    const now = new Date().toISOString()
    const imported = { ...def, id: newId(), name: this.freeName(def.name), createdAt: now, updatedAt: now }
    this.store.saveDefinition(imported)
    return imported
  }

  private freeName(name: string): string {
    const taken = new Set(this.store.listDefinitions().map((f) => f.definition?.name))
    if (!taken.has(name)) return name
    for (let n = 2; ; n++) if (!taken.has(`${name} ${n}`)) return `${name} ${n}`
  }
}
