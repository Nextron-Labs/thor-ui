import { checkDefinitionShape } from '../../shared/workflow/schema'
import { clone, newId } from '../../shared/workflow/steps'
import type { RunListEntry, WorkflowDefinition, WorkflowListEntry } from '../../shared/workflow/types'
import type { WorkflowStore } from './store'

/**
 * Saved workflow definitions: listing them with their last run, saving, copying and deleting them, and reading one from a file someone
 * exported. A definition never holds a secret (secret parameters have no saved value), so exporting one hands out no credentials.
 */

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * Throws, with the reason, when this is not a definition THOR UI can open in full (schema.ts); otherwise a cleaned copy (secret defaults
 * removed). It is checked before anything is written: a file that only looked like a workflow used to be saved and then broke the Workflows
 * page (audit M-48).
 */
export function checkDefinition(raw: unknown): WorkflowDefinition {
  const def = clone(raw) as any
  // What a hand-written file may leave out without harm.
  if (isObject(def)) {
    const now = new Date().toISOString()
    if (def.description === undefined) def.description = ''
    if (def.createdAt === undefined) def.createdAt = now
    if (def.updatedAt === undefined) def.updatedAt = now
  }
  checkDefinitionShape(def)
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
    // Whether it came from a file and was reviewed is the application's to say, not the page's: saving in the editor does not change it.
    const stored = this.get(def.id)
    if (stored?.imported) def.imported = stored.imported
    else delete def.imported
    this.store.saveDefinition(def)
    return def
  }

  /** The person has looked at what an imported workflow runs (audit M-47): it can start from now on. */
  markReviewed(id: string): WorkflowDefinition | undefined {
    const def = this.get(id)
    if (!def?.imported) return def
    def.imported = { ...def.imported, reviewedAt: new Date().toISOString() }
    this.store.saveDefinition(def)
    return def
  }

  /** What an export writes: the definition without this computer's record of where it came from. */
  exported(id: string): WorkflowDefinition | undefined {
    const def = this.get(id)
    if (!def) return
    const copy = clone(def)
    delete copy.imported
    return copy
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

  /**
   * A definition from an exported file, saved as a new workflow of this computer. It does not start until the person has reviewed what it
   * runs (audit M-47: a colleague's file could be started at once, without its commands being shown).
   */
  import(text: string, file?: string): WorkflowDefinition {
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      throw new Error('This file is not a THOR UI workflow (it is not JSON).')
    }
    const def = checkDefinition(raw)
    const now = new Date().toISOString()
    const imported: WorkflowDefinition = { ...def, id: newId(), name: this.freeName(def.name), createdAt: now, updatedAt: now, imported: { at: now, ...(file ? { file } : {}) } }
    this.store.saveDefinition(imported)
    return imported
  }

  private freeName(name: string): string {
    const taken = new Set(this.store.listDefinitions().map((f) => f.definition?.name))
    if (!taken.has(name)) return name
    for (let n = 2; ; n++) if (!taken.has(`${name} ${n}`)) return `${name} ${n}`
  }
}
