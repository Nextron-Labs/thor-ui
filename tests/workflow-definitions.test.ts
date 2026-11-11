import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkDefinition, DefinitionService } from '../src/main/workflows/definitions'
import { WorkflowStore } from '../src/main/workflows/store'
import { EXAMPLES, exampleDefinition, SUBDIRECTORY_LIMIT } from '../src/shared/workflow/examples'
import type { ForEachNode, Step } from '../src/shared/workflow/types'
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

  it('scan every subdirectory without a list to tick, for up to 10,000 folders', () => {
    // A case directory can hold thousands of system folders: neither a tick per folder nor the old limit of 1,000 suits it.
    const def = exampleDefinition('subdirectories', 'linux')
    const find = def.steps[0] as Step
    const each = def.steps[1] as ForEachNode
    expect(find.kind).toBe('find-folders')
    expect((find.config as { limit: number }).limit).toBe(SUBDIRECTORY_LIMIT)
    // Split: a higher depth never scans a file twice or leaves one out, and the items are told apart by their path below the directory.
    expect((find.config as { split?: boolean }).split).toBe(true)
    expect(each.labelField).toBe('label')
    expect((each.steps[0] as Step & { kind: 'thor-scan' }).config.scan.roots).toEqual(['{{ item.evidence }}'])
    expect(each.confirmItems).toBe(false)
    expect(each.maxItems).toBe(SUBDIRECTORY_LIMIT)
    expect(SUBDIRECTORY_LIMIT).toBe(10000)
    // The disk images example still asks: a folder of images is short, and which to process is worth a look.
    expect((exampleDefinition('images', 'linux').steps[1] as ForEachNode).confirmItems).toBe(true)
  })

  it('use PowerShell on Windows and Bash elsewhere', () => {
    const shellOf = (p: string) => JSON.stringify(exampleDefinition('images', p)).match(/"shell":"(\w+)"/)![1]
    expect(shellOf('win32')).toBe('powershell')
    expect(shellOf('darwin')).toBe('bash')
  })
})
