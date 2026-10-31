import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkDefinition, DefinitionService } from '../src/main/workflows/definitions'
import { WorkflowStore } from '../src/main/workflows/store'
import { EXAMPLES, exampleDefinition } from '../src/shared/workflow/examples'
import { errorsOf, validateDefinition } from '../src/shared/workflow/validate'
import { images, subdirectories } from './helpers/workflows'

let dir: string
let store: WorkflowStore
let service: DefinitionService
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-defs-'))
  store = new WorkflowStore(path.join(dir, 'workflows'), () => path.join(dir, 'runs'))
  service = new DefinitionService(store)
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('saved workflows', () => {
  it('saves, lists with the last run, copies and deletes', () => {
    const def = service.save(images('/ev', '/out'))
    const copy = service.duplicate(def.id)!
    expect(copy.name).toBe('Process images (copy)')
    expect(copy.id).not.toBe(def.id)
    const { entries } = service.list([{ id: 'r1', workflowId: def.id, name: def.name, status: 'completed', createdAt: '2026-10-31T10:00:00Z', scanIds: [], outstanding: 0 }])
    expect(entries.map((e) => [e.definition.name, e.lastRun?.id])).toEqual([['Process images', 'r1'], ['Process images (copy)', undefined]])
    service.delete(copy.id)
    expect(service.list([]).entries).toHaveLength(1)
  })

  it('imports an exported workflow as a new one and never keeps a secret value', () => {
    const def = subdirectories('/ev')
    def.parameters.push({ name: 'pw', label: 'pw', type: 'secret', required: true, default: 'should-not-travel' })
    const first = service.import(JSON.stringify(def))
    const second = service.import(JSON.stringify(def))
    expect(first.id).not.toBe(def.id)
    expect(second.name).toBe('Scan subdirectories 2')
    expect(first.parameters.find((p) => p.name === 'pw')!.default).toBeUndefined()
  })

  it('refuses what is not a workflow, or a newer format, with the reason', () => {
    expect(() => service.import('not json')).toThrow(/not JSON/)
    expect(() => checkDefinition({ format: 'something' })).toThrow(/not a THOR UI workflow/)
    expect(() => checkDefinition({ ...subdirectories('/ev'), schema: 2 })).toThrow(/newer version/)
    expect(() => checkDefinition({ ...subdirectories('/ev'), steps: [{ kind: 'command' }] })).toThrow(/incomplete or damaged/)
  })

  it('sets a damaged file aside and says so, instead of losing it', () => {
    fs.mkdirSync(path.join(dir, 'workflows'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'workflows', 'broken.json'), '{ nope')
    const { entries, problems } = service.list([])
    expect(entries).toEqual([])
    expect(problems[0]).toMatch(/broken\.json could not be read.*set aside as broken\.json\.damaged-/)
    expect(fs.readdirSync(path.join(dir, 'workflows'))[0]).toMatch(/^broken\.json\.damaged-/)
  })
})

describe('example workflows', () => {
  for (const platform of ['darwin', 'linux', 'win32']) {
    it(`are valid on ${platform}, apart from the commands that have to be replaced`, () => {
      for (const e of EXAMPLES) {
        const errors = errorsOf(validateDefinition(exampleDefinition(e.key, platform)))
        if (e.key === 'subdirectories') expect(errors).toEqual([])
        else expect(errors.map((i) => i.message)).toEqual([expect.stringMatching(/is an example/), expect.stringMatching(/is an example/)])
      }
    })
  }

  it('use PowerShell on Windows and Bash elsewhere', () => {
    const shellOf = (p: string) => JSON.stringify(exampleDefinition('images', p)).match(/"shell":"(\w+)"/)![1]
    expect(shellOf('win32')).toBe('powershell')
    expect(shellOf('darwin')).toBe('bash')
  })
})
