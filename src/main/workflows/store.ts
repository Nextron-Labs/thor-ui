import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { checkDefinitionShape, checkRunShape } from '../../shared/workflow/schema'
import type { WorkflowDefinition, WorkflowRun } from '../../shared/workflow/types'

/**
 * Where workflows are kept. Definitions are settings of this computer, in the application's data folder, one file each. Runs belong with the
 * scans they started, in the results folder (workflow-runs/<run>/workflow-run.json, with the commands' scripts and output beside it), so they
 * travel with the results. Every file is written in full under another name and then put in place, so a crash never leaves half a file.
 */

export function writeJsonAtomic(file: string, data: unknown, sync = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`
  const fd = fs.openSync(tmp, 'w', 0o600)
  try {
    fs.writeSync(fd, JSON.stringify(data, null, 2))
    // Before a command or a scan starts, what is written must be on disk: after a crash it tells whether it may have started.
    if (sync) fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  try {
    fs.renameSync(tmp, file)
  } catch (e) {
    fs.rmSync(tmp, { force: true })
    throw e
  }
}

/** Sets a file aside that cannot be read, instead of dropping it: its content may still matter to someone. Returns the new name. */
function setAside(file: string): string {
  const aside = `${file}.damaged-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}`
  try {
    fs.renameSync(file, aside)
  } catch {
    return file
  }
  return aside
}

export interface DefinitionFile {
  definition?: WorkflowDefinition
  file: string
  problem?: string
}

export const RUN_FILE = 'workflow-run.json'

export class WorkflowStore {
  /** Run id → its folder (the folder name holds the start time and the workflow's name, so it is found by id here). */
  private folders = new Map<string, string>()
  /**
   * Definition files set aside in this session. They are reported with every listing, not only with the one that found them: a lookup by id
   * (Save, Duplicate) lists the folder too, and its report used to be lost.
   */
  private setAsideNotes: DefinitionFile[] = []

  constructor(
    private definitionsDir: string,
    private runsDir: () => string
  ) {}

  private definitionFile(id: string) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error('That is not a workflow.')
    return path.join(this.definitionsDir, `${id}.json`)
  }

  listDefinitions(): DefinitionFile[] {
    let names: string[] = []
    try {
      names = fs.readdirSync(this.definitionsDir).filter((n) => n.endsWith('.json'))
    } catch {
      return []
    }
    const out: DefinitionFile[] = []
    for (const n of names) {
      const file = path.join(this.definitionsDir, n)
      try {
        const def = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (def?.format !== 'thor-ui-workflow' || typeof def.id !== 'string') throw new Error('not a workflow')
        if (def.schema !== 1) {
          out.push({ file, problem: `${n} was saved by a newer version of THOR UI (format ${def.schema}). It is left as it is.` })
          continue
        }
        // The full shape: a file that only looks like a workflow broke the page that lists them (audit M-48).
        checkDefinitionShape(def)
        out.push({ definition: def, file })
      } catch (e: any) {
        const aside = setAside(file)
        this.setAsideNotes.push({ file: aside, problem: `${n} could not be read (${e?.message ?? e}). It was set aside as ${path.basename(aside)}.` })
      }
    }
    return [...out, ...this.setAsideNotes]
  }

  saveDefinition(def: WorkflowDefinition) {
    writeJsonAtomic(this.definitionFile(def.id), def)
  }

  deleteDefinition(id: string) {
    fs.rmSync(this.definitionFile(id), { force: true })
  }

  runFolder(run: Pick<WorkflowRun, 'id' | 'createdAt' | 'definition'>): string {
    const known = this.folders.get(run.id)
    if (known) return known
    const stamp = run.createdAt.replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
    const name = run.definition.name.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'workflow'
    const folder = path.join(this.runsDir(), `${stamp}_${name}_${run.id}`)
    this.folders.set(run.id, folder)
    return folder
  }

  saveRun(run: WorkflowRun, sync = false) {
    writeJsonAtomic(path.join(this.runFolder(run), RUN_FILE), run, sync)
  }

  /** Runs in the results folder. A run file that cannot be read is set aside and reported. */
  loadRuns(): { runs: WorkflowRun[]; problems: string[] } {
    const runs: WorkflowRun[] = []
    const problems: string[] = []
    let names: string[] = []
    try {
      names = fs.readdirSync(this.runsDir())
    } catch {
      return { runs, problems }
    }
    for (const n of names) {
      const folder = path.join(this.runsDir(), n)
      const file = path.join(folder, RUN_FILE)
      if (!fs.existsSync(file)) continue
      try {
        const run: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
        // Every record the run view and the engine read (audit M-48: one damaged run file broke the list of runs).
        checkRunShape(run)
        this.folders.set(run.id, folder)
        runs.push(run)
      } catch (e: any) {
        const aside = setAside(file)
        problems.push(`The workflow run in ${folder} could not be read (${e?.message ?? e}). Its file was set aside as ${path.basename(aside)}.`)
      }
    }
    return { runs, problems }
  }

  /** Forget the folders (the results folder changed). */
  reset() {
    this.folders.clear()
  }
}
