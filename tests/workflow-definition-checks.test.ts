import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkDefinition, DefinitionService } from '../src/main/workflows/definitions'
import { WorkflowEngine } from '../src/main/workflows/engine'
import { detectShells, runScript } from '../src/main/workflows/exec'
import { WorkflowStore } from '../src/main/workflows/store'
import { moveIntoLoop, moveOutOfLoop } from '../src/shared/workflow/edit'
import { EXAMPLES, exampleDefinition } from '../src/shared/workflow/examples'
import { compileGlob, matcher, splitPatterns } from '../src/shared/workflow/glob'
import { isTerminal } from '../src/shared/workflow/status'
import type { ForEachNode, Step, StepExec, WorkflowDefinition } from '../src/shared/workflow/types'
import { errorsOf, validateDefinition } from '../src/shared/workflow/validate'
import { FakeScans } from './helpers/fake-scans'
import { command, definition, loop, step, subdirectories } from './helpers/workflows'

// Audit 2026-11-12, wave 5.3: what a workflow file may hold, and what the checks and the editor make of it (M-47, M-48, M-49, L-37, L-61,
// L-62, L-63). REAL bash commands where a command runs, SIMULATED scans.

let dir: string
let store: WorkflowStore
let service: DefinitionService
let engine: WorkflowEngine
let scans: FakeScans
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-checks-'))
  store = new WorkflowStore(path.join(dir, 'workflows'), () => path.join(dir, 'runs'))
  service = new DefinitionService(store)
  scans = new FakeScans(path.join(dir, 'results'))
  engine = new WorkflowEngine({ store, scans, shells: () => detectShells(), exec: runScript, killGraceMs: 300, minuteMs: 1000 })
})
afterEach(() => {
  engine.killAll()
  engine.dispose()
  scans.stopAll()
  fs.rmSync(dir, { recursive: true, force: true })
})

const files = () => (fs.existsSync(path.join(dir, 'workflows')) ? fs.readdirSync(path.join(dir, 'workflows')) : [])
async function until(pred: () => boolean, ms = 8000, what = 'condition') {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}
/** A copy of a definition with one step changed as a hand-edited file would have it. */
function damaged(change: (step: any) => void): WorkflowDefinition {
  const def = JSON.parse(JSON.stringify(subdirectories('/ev')))
  change(def.steps[0])
  return def
}

describe('a file that only looks like a workflow (M-48)', () => {
  it('is refused by Save before anything is written, with the reason', () => {
    expect(() => service.save(damaged((s) => delete s.title))).toThrow(/incomplete or damaged.*“title” is missing/)
    expect(files()).toEqual([])
  })

  it('is refused by Import, and nothing is saved', () => {
    expect(() => service.import(JSON.stringify(damaged((s) => (s.config.include = '*.img'))))).toThrow(/“include” is not a list/)
    expect(files()).toEqual([])
  })

  it('lying in the workflows folder is set aside and reported, and never reaches the list', () => {
    fs.mkdirSync(path.join(dir, 'workflows'), { recursive: true })
    const bad = damaged((s) => delete s.title)
    fs.writeFileSync(path.join(dir, 'workflows', `${bad.id}.json`), JSON.stringify(bad))
    const good = service.save(subdirectories('/ev2'))
    const { entries, problems } = service.list([])
    expect(entries.map((e) => e.definition.id)).toEqual([good.id])
    expect(problems[0]).toMatch(/could not be read .*“title” is missing.*set aside/)
    // What remains listed can be checked without an exception (the page did this for every row).
    for (const e of entries) expect(() => validateDefinition(e.definition)).not.toThrow()
  })

  it('a damaged run file is set aside and reported; the other runs load', () => {
    const def = service.save(definition([command('one', 'true')]))
    const r = engine.start(def, {}, {})
    if ('issues' in r) throw new Error(r.issues[0].message)
    engine.flush()
    const runFile = (n: string) => path.join(dir, 'runs', n, 'workflow-run.json')
    const folder = fs.readdirSync(path.join(dir, 'runs'))[0]
    const copy = JSON.parse(fs.readFileSync(runFile(folder), 'utf8'))
    delete copy.nodes[0].attempts
    copy.id = 'damaged1'
    fs.mkdirSync(path.join(dir, 'runs', 'damaged'), { recursive: true })
    fs.writeFileSync(runFile('damaged'), JSON.stringify(copy))
    const { runs, problems } = store.loadRuns()
    expect(runs.map((x) => x.id)).toEqual([r.run.id])
    expect(problems[0]).toMatch(/“attempts” is missing/)
  })
})

describe('steps and values this version does not know (M-49)', () => {
  it('a step of an unknown kind, a report kind or a string where a list belongs are refused, with where', () => {
    expect(() => checkDefinition(damaged((s) => (s.kind = 'download-evidence')))).toThrow(/“kind” is “download-evidence”, which this version of THOR UI does not know/)
    const pub = JSON.parse(JSON.stringify(exampleDefinition('images', 'linux')))
    const publish = (pub.steps.find((n: any) => n.kind === 'for-each') as ForEachNode).steps.find((s) => s.kind === 'publish-reports') as any
    publish.config.reports = ['pdf']
    expect(() => checkDefinition(pub)).toThrow(/“reports” has “pdf”/)
  })

  it('the engine does not start such a definition', () => {
    const r = engine.start(damaged((s) => (s.kind = 'download-evidence')), {}, {})
    expect('issues' in r && r.issues[0].message).toMatch(/does not know/)
  })

  it.skipIf(process.platform === 'win32')('a step whose kind is unknown when it runs fails, and the run ends instead of hanging', async () => {
    const def = definition([command('first', 'sleep 0.3'), command('second', 'true')])
    const r = engine.start(def, {}, {})
    if ('issues' in r) throw new Error(r.issues[0].message)
    // The run's own copy changes under it, as a hand-edited run file would after Continue.
    ;(engine.get(r.run.id)!.run.definition.steps[1] as any).kind = 'download-evidence'
    await until(() => isTerminal(engine.get(r.run.id)!.run.status), 5000, 'the run to end')
    const second = engine.get(r.run.id)!.run.nodes[1] as StepExec
    expect(second.status).toBe('failed')
    expect(second.reason).toMatch(/does not know steps of the kind “download-evidence”/)
  })
})

describe('name patterns (L-37)', () => {
  it('a pattern that cannot work is said when the workflow is checked', () => {
    expect(() => compileGlob('[z-a]*', false)).toThrow(/runs backwards/)
    const def = definition([step('find-files', 'find', { directory: '/ev', include: ['[z-a]*'] })])
    expect(errorsOf(validateDefinition(def)).map((i) => i.message)).toContain('Names to include: “[z-a]*”: the range z-a in […] runs backwards. Write a-z.')
  })

  it('{dd,E01} matches either, also when typed in the field with commas', () => {
    expect(splitPatterns('*.{dd,E01}, *.img')).toEqual(['*.{dd,E01}', '*.img'])
    const m = matcher(splitPatterns('*.{dd,E01}'), 'linux')
    expect([m.test('a.dd', 'a.dd'), m.test('a.E01', 'a.E01'), m.test('a.img', 'a.img')]).toEqual([true, true, false])
  })

  it('takes no time on long names, whatever the pattern', () => {
    const name = 'a'.repeat(200)
    const t = Date.now()
    expect(compileGlob('**********b', false).test(name)).toBe(false)
    expect(compileGlob('*a*a*a*a*a*a*a*a*b', false).test(name)).toBe(false)
    expect(compileGlob('**/*a*a*a*a*a*b/**', false).test(`${name}/${name}/x`)).toBe(false)
    expect(Date.now() - t).toBeLessThan(200)
  })

  it('matches as before: classes, case, ** across directories', () => {
    const cases: [string, string, boolean, boolean][] = [
      ['*.E01', 'disk.E01', false, true],
      ['*.E01', 'disk.e01', false, false],
      ['*.E01', 'disk.e01', true, true],
      ['disk?.[0-9]', 'disk1.7', false, true],
      ['[!a]*', 'abc', false, false],
      ['[!a]*', 'xbc', false, true],
      ['[]x]', ']', false, true],
      ['a+b(1).img', 'a+b(1).img', false, true],
      ['*', 'dir/file', false, false],
      ['**', 'dir/file', false, true],
      ['**/x.img', 'x.img', false, true],
      ['**/x.img', 'a/b/x.img', false, true],
      ['a/**/x.img', 'a/x.img', false, true],
      ['a/**/x.img', 'ab/x.img', false, false],
      ['[A-Z]*', 'abc', true, true]
    ]
    for (const [p, text, fold, want] of cases) expect([p, text, compileGlob(p, fold).test(text)]).toEqual([p, text, want])
  })
})

describe('names that collide, and braces in scripts (L-63)', () => {
  it('keys that differ only in letter case are one folder on Windows and macOS: refused', () => {
    const def = definition([command('Prepare', 'true'), command('prepare', 'true')])
    expect(errorsOf(validateDefinition(def)).filter((i) => /used more than once/.test(i.message))).toHaveLength(2)
  })

  it('inputs named like what an interpreter reads when it starts are refused', () => {
    const def = definition([command('run', 'echo "$PYTHONHOME$LD_PRELOAD$IFS"', { inputs: ['PYTHONHOME', 'LD_PRELOAD', 'IFS', 'DYLD_INSERT_LIBRARIES'].map((name) => ({ name, value: 'x' })) })])
    expect(errorsOf(validateDefinition(def)).filter((i) => /this name is reserved/.test(i.message))).toHaveLength(4)
  })

  it('only a reference to a workflow value is refused in a script, not the script’s own braces', () => {
    const errorsFor = (script: string, shell: 'bash' | 'python' = 'bash') => errorsOf(validateDefinition(definition([command('run', script, { shell })]))).map((i) => i.message)
    expect(errorsFor('print(f"{{x}} = {x}")', 'python')).toEqual([])
    expect(errorsFor(`docker inspect -f '{{.State.Running}}' thor`)).toEqual([])
    expect(errorsFor('echo {{ params.target }}')).toEqual(['Workflow values cannot be written into the script. Add the value as an input and use it as an environment variable.'])
  })

  it.skipIf(process.platform === 'win32')('a list input named OUTPUTS reaches the command intact', async () => {
    const mark = path.join(dir, 'mark')
    const def = definition([step('input-list', 'items', { columns: ['value'], rows: [['a'], ['b']] }), command('run', 'cat "$OUTPUTS" > "$MARK"', { inputs: [{ name: 'OUTPUTS', value: '{{ steps.items.items }}' }, { name: 'MARK', value: mark }] })])
    const r = engine.start(def, {}, {})
    if ('issues' in r) throw new Error(r.issues[0].message)
    await until(() => isTerminal(engine.get(r.run.id)!.run.status), 8000, 'the run to end')
    expect(fs.readFileSync(mark, 'utf8')).toBe('a\nb\n')
  })
})

describe('a workflow from a file (M-47)', () => {
  it('does not start before it has been reviewed', () => {
    const def = service.import(JSON.stringify(subdirectories('/ev')), 'colleague.thor-workflow.json')
    expect(def.imported).toEqual({ at: expect.any(String), file: 'colleague.thor-workflow.json' })
    const r = engine.start(def, {}, {})
    expect('issues' in r && r.issues[0].message).toMatch(/was imported and has not been reviewed/)
    const reviewed = service.markReviewed(def.id)!
    expect(reviewed.imported?.reviewedAt).toEqual(expect.any(String))
    expect('run' in engine.start(reviewed, {}, {})).toBe(true)
  })

  it('saving it in the editor does not mark it as reviewed, and an export leaves the record out', () => {
    const def = service.import(JSON.stringify(subdirectories('/ev')))
    const saved = service.save({ ...def, imported: { at: def.imported!.at, reviewedAt: '2026-11-14T00:00:00.000Z' } })
    expect(saved.imported?.reviewedAt).toBeUndefined()
    expect(service.exported(def.id)!.imported).toBeUndefined()
    // A record that comes with a file is not taken over.
    const again = service.import(JSON.stringify({ ...def, imported: { at: '2026-01-01T00:00:00.000Z', reviewedAt: '2026-01-01T00:00:00.000Z' } }))
    expect(again.imported?.reviewedAt).toBeUndefined()
  })
})

describe('the editor (L-61, L-62)', () => {
  const sample = () =>
    definition([command('before', 'true'), step('input-list', 'items', { columns: ['value'], rows: [['a']] }), loop('each', '{{ steps.items.items }}', [command('inside', 'true'), command('second', 'true')]), command('after', 'true')])
  const keysOf = (def: WorkflowDefinition) => def.steps.map((n) => (n.kind === 'for-each' ? `[${n.steps.map((s) => s.key).join(',')}]` : n.key)).join(' ')

  it('moves a step into the For each and out of it again', () => {
    const def = sample()
    const id = (k: string) => [...def.steps, ...(def.steps[2] as ForEachNode).steps].find((s) => s.key === k)!.id
    expect(keysOf(moveIntoLoop(def, id('after')))).toBe('before items [inside,second,after]')
    expect(keysOf(moveIntoLoop(def, id('items')))).toBe('before [items,inside,second] after')
    expect(keysOf(moveOutOfLoop(def, id('inside')))).toBe('before items inside [second] after')
    expect(keysOf(moveOutOfLoop(def, id('second')))).toBe('before items [inside] second after')
  })

  it('an input the script does not use is pointed out (renamed in the list, not in the script)', () => {
    const def = definition([command('run', 'echo "$TARGET"', { inputs: [{ name: 'TARGET_DIR', value: 'x' }] })])
    expect(validateDefinition(def).filter((i) => i.severity === 'warning').map((i) => i.message)).toContain('Input TARGET_DIR: the script does not use it. If it was renamed, change it in the script too ("$TARGET_DIR").')
  })

  it('the examples raise none of the new problems or warnings', () => {
    for (const x of EXAMPLES) {
      for (const platform of ['linux', 'darwin', 'win32']) {
        const issues = validateDefinition(exampleDefinition(x.key, platform)).filter((i) => /does not use it|reserved|letter case|range|braces/.test(i.message))
        expect([x.key, platform, issues]).toEqual([x.key, platform, []])
      }
    }
  })
})

// Steps of every kind round-trip: what the editor saves passes the full check.
it('every step kind the editor makes passes the full check', () => {
  const kinds: Step['kind'][] = ['input-list', 'find-files', 'find-folders', 'command', 'thor-scan', 'publish-reports']
  const def = definition(kinds.map((k) => step(k, k.replace('-', ''), {})))
  expect(() => checkDefinition(def)).not.toThrow()
  for (const x of EXAMPLES) for (const platform of ['linux', 'darwin', 'win32']) expect(() => checkDefinition(exampleDefinition(x.key, platform))).not.toThrow()
})
