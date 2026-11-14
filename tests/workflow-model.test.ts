import { describe, expect, it } from 'vitest'
import { emptyScanForm, scanFormToDraft } from '../src/shared/scanForm'
import { duplicateStep, moveNode, removeNode, renameKey, renameParam } from '../src/shared/workflow/edit'
import { compileGlob as globToRegExp, matcher, splitPatterns } from '../src/shared/workflow/glob'
import { parseTemplate, renameStepRefs, resolveText, resolveValue, soleRef } from '../src/shared/workflow/refs'
import { collectionsFor, itemShape, scopeFor } from '../src/shared/workflow/scope'
import { keyFor, PLACEHOLDER, placedSteps } from '../src/shared/workflow/steps'
import type { ForEachNode, WfValue } from '../src/shared/workflow/types'
import { errorsOf, validateDefinition } from '../src/shared/workflow/validate'
import { cleanup, command, definition, images, loop, remote, scan, step, subdirectories } from './helpers/workflows'

const values: Record<string, WfValue> = {
  'item.path': '/ev/case 1/disk "A".img',
  'item.name': 'disk "A".img',
  'steps.find.files': [{ path: '/a', name: 'a' }],
  'params.empty': ''
}
const lookup = (p: string[]) => values[p.join('.')]

describe('workflow references', () => {
  it('parses references, defaults and plain text', () => {
    const p = parseTemplate('scan {{ item.path }} as {{steps.mount.device ?? "none"}}!')
    expect(p.errors).toEqual([])
    expect(p.refs.map((r) => [r.path.join('.'), r.fallback])).toEqual([['item.path', undefined], ['steps.mount.device', 'none']])
    expect(p.parts.filter((x) => 'text' in x).map((x) => ('text' in x ? x.text : ''))).toEqual(['scan ', ' as ', '!'])
  })

  it('reports braces that are not a reference instead of passing them on', () => {
    expect(parseTemplate('{{ item path }}').errors).toHaveLength(1)
    expect(parseTemplate('C:\\{{').errors[0].message).toMatch(/not closed/)
    expect(parseTemplate('{{ 1abc }}').errors).toHaveLength(1)
  })

  it('keeps spaces, quotes and other special characters of a value exactly', () => {
    expect(resolveText('{{ item.path }}', lookup).value).toBe('/ev/case 1/disk "A".img')
    expect(resolveText('x-{{ params.empty }}-y', lookup).value).toBe('x--y')
  })

  it('never turns a missing value into an empty text unless a default says so', () => {
    const r = resolveText('{{ steps.mount.dir }}/x', lookup)
    expect(r.value).toBeUndefined()
    expect(r.missing.map((m) => m.raw)).toEqual(['{{ steps.mount.dir }}'])
    expect(resolveText("{{ steps.mount.dir ?? '' }}/x", lookup).value).toBe('/x')
  })

  it('lets a sole reference stand for a list, but not a list inside a text', () => {
    expect(resolveValue(' {{ steps.find.files }} ', lookup).value).toEqual([{ path: '/a', name: 'a' }])
    expect(resolveText('files: {{ steps.find.files }}', lookup).problems[0]).toMatch(/is a list/)
    expect(soleRef('a {{ item }}')).toBeUndefined()
  })

  it('rewrites references to a renamed step and nothing else', () => {
    expect(renameStepRefs('{{ steps.mount.dir }} {{ steps.mounted.dir }} {{ steps.mount.dir ?? "x" }}', 'mount', 'attach')).toBe(
      '{{ steps.attach.dir }} {{ steps.mounted.dir }} {{ steps.attach.dir ?? "x" }}'
    )
  })
})

describe('workflow scope', () => {
  it('shows a step inside the For each the item, the earlier item steps and the top-level steps before the loop', () => {
    const def = images('/ev', '/out')
    const each = def.steps[1] as ForEachNode
    const publish = each.steps[2]
    const paths = scopeFor(def, publish.id).map((v) => v.path)
    expect(paths).toEqual(expect.arrayContaining(['item.path', 'item.stem', 'steps.images.files', 'steps.prepare.dir', 'steps.scan.scanId', 'run.id']))
    // The step itself and later steps are not visible.
    expect(paths.some((p) => p.startsWith('steps.publish.'))).toBe(false)
    const prepare = each.steps[0]
    expect(scopeFor(def, prepare.id).some((v) => v.path.startsWith('steps.scan.'))).toBe(false)
  })

  it('gives item cleanup every step of the item, and record fields as the item', () => {
    const def = remote('/shares')
    const each = def.steps[1] as ForEachNode
    const paths = scopeFor(def, each.cleanup[0].id).map((v) => v.path)
    expect(paths).toEqual(expect.arrayContaining(['item.host', 'item.share', 'steps.connect.mount', 'steps.scan.resultsFolder']))
    expect(itemShape(def, each)).toEqual({ kind: 'record', fields: ['host', 'share'] })
    expect(collectionsFor(def, each).map((v) => v.path)).toEqual(['params.hosts', 'steps.hosts.items'])
  })

  it('hides per-item values from steps after the loop, which see its counts', () => {
    const def = subdirectories('/ev')
    const after = command('after', 'echo done')
    def.steps.push(after)
    const paths = scopeFor(def, after.id).map((v) => v.path)
    expect(paths).toContain('steps.each.completed')
    expect(paths.some((p) => p.startsWith('steps.scan.') || p.startsWith('item'))).toBe(false)
  })
})

describe('workflow validation', () => {
  it('accepts the three scenarios', () => {
    expect(errorsOf(validateDefinition(subdirectories('/ev')))).toEqual([])
    expect(errorsOf(validateDefinition(images('/ev', '/out')))).toEqual([])
    expect(errorsOf(validateDefinition(remote('/shares')))).toEqual([])
  })

  it('rejects references to outputs that do not exist, later steps and items outside the loop', () => {
    const def = images('/ev', '/out')
    const each = def.steps[1] as ForEachNode
    ;(each.steps[1].config as any).scan.roots = ['{{ steps.prepare.directory }}']
    ;(each.steps[0].config as any).inputs.push({ name: 'LATER', value: '{{ steps.scan.scanId }}' })
    def.steps.push(command('after', 'true', { inputs: [{ name: 'X', value: '{{ item.path }}' }] }))
    const msgs = errorsOf(validateDefinition(def)).map((i) => i.message)
    expect(msgs.some((m) => /steps\.prepare\.directory.*output “directory”/.test(m))).toBe(true)
    expect(msgs.some((m) => /steps\.scan\.scanId.*“scan” runs after this step\. Move this step below it/.test(m))).toBe(true)
    expect(msgs.some((m) => /item\.path \}\} is a value of the items: it exists only in the steps of the For each/.test(m))).toBe(true)
  })

  it('refuses references in the script text: values reach commands as inputs only', () => {
    const def = definition([command('c', 'echo {{ params.x }}')], { parameters: [{ name: 'x', label: 'x', type: 'text', required: false }] })
    expect(errorsOf(validateDefinition(def))[0].message).toMatch(/cannot be written into the script/)
  })

  it('allows secrets only as command inputs', () => {
    const params = [{ name: 'pw', label: 'Password', type: 'secret' as const, required: true }]
    const ok = definition([command('c', 'echo "$PW" | true', { inputs: [{ name: 'PW', value: '{{ params.pw }}' }] })], { parameters: params })
    expect(errorsOf(validateDefinition(ok))).toEqual([])
    const bad = definition([command('c', 'true', { workingDir: '/x/{{ params.pw }}' }), scan('s', '{{ params.pw }}', '/ev')], { parameters: params })
    expect(errorsOf(validateDefinition(bad)).filter((i) => /is a secret/.test(i.message))).toHaveLength(2)
  })

  it('warns about credentials typed into a workflow and %VAR% in cmd', () => {
    const def = definition([command('c', 'net use x: %SHARE% /user:a !PASSWORD!', { shell: 'cmd', inputs: [{ name: 'PASSWORD', value: 'hunter22' }, { name: 'SHARE', value: '\\\\h\\s' }] })])
    const warnings = validateDefinition(def).filter((i) => i.severity === 'warning').map((i) => i.message)
    expect(warnings.some((m) => /looks like a credential/.test(m))).toBe(true)
    expect(warnings.some((m) => /write !SHARE!/.test(m))).toBe(true)
  })

  it('refuses reserved and duplicate input names, skip-item outside a loop and an unchanged example', () => {
    const def = definition([
      command('c', `echo ${PLACEHOLDER}`, { inputs: [{ name: 'PATH', value: 'x' }, { name: 'a', value: '1' }, { name: 'A', value: '2' }] }, { onFailure: 'skip-item' })
    ])
    const msgs = errorsOf(validateDefinition(def)).map((i) => i.message)
    expect(msgs).toEqual(expect.arrayContaining([expect.stringMatching(/PATH: this name is reserved/), expect.stringMatching(/two inputs named A/), expect.stringMatching(/Skip the item/), expect.stringMatching(/is an example/)]))
  })

  it('checks the For each collection, one loop only and unique keys', () => {
    const def = definition([command('c', 'true', { outputs: [{ name: 'dir', kind: 'text', required: true }] }), loop('each', '{{ steps.c.dir }}', [command('c', 'true')]), loop('each2', '{{ steps.c.dir }}', [command('d', 'true')])])
    const msgs = errorsOf(validateDefinition(def)).map((i) => i.message)
    expect(msgs).toEqual(expect.arrayContaining([expect.stringMatching(/one For each/), expect.stringMatching(/is a text, not a list/), expect.stringMatching(/“c” is used more than once/)]))
  })

  it('needs file.name or file.ext in the publish file name when several reports go out, and a scan step before', () => {
    const def = images('/ev', '/out')
    const publish = (def.steps[1] as ForEachNode).steps[2]
    Object.assign(publish.config, { reports: ['html', 'jsonl'], fileName: '{{ scan.hostname }}.out' })
    expect(errorsOf(validateDefinition(def)).map((i) => i.message)).toEqual([expect.stringMatching(/every report gets a name of its own/)])
    Object.assign(publish.config, { fileName: '{{ file.name }}', scanStep: 'nope' })
    expect(errorsOf(validateDefinition(def)).map((i) => i.message)).toEqual([expect.stringMatching(/no THOR scan step “nope”/)])
  })

  it('keeps cleanup steps to commands and publishing, and their "undoes" to steps of their scope', () => {
    const def = subdirectories('/ev')
    def.cleanup.push(cleanup(step('find-files', 'again', { directory: '/x' }), ['scan']))
    const msgs = errorsOf(validateDefinition(def)).map((i) => i.message)
    expect(msgs).toEqual(expect.arrayContaining([expect.stringMatching(/cannot be a cleanup step/), expect.stringMatching(/“scan” that is not a step that runs once/)]))
  })

  it('reports a shell this computer does not have', () => {
    const def = definition([command('c', 'Get-Date', { shell: 'pwsh' })])
    const msgs = validateDefinition(def, { shells: [{ kind: 'pwsh', available: false, note: 'pwsh was not found on PATH' }] }).map((i) => i.message)
    expect(msgs).toEqual([expect.stringMatching(/PowerShell 7 \(pwsh\) is not available on this computer: pwsh was not found/)])
  })
})

describe('editing a workflow', () => {
  it('renames a key everywhere it is referenced', () => {
    const def = images('/ev', '/out')
    const next = renameKey(renameKey(def, 'prepare', 'mount'), 'scan', 'thor')
    const each = next.steps[1] as ForEachNode
    expect(each.steps.map((s) => s.key)).toEqual(['mount', 'thor', 'publish'])
    expect((each.steps[1].config as any).scan.roots).toEqual(['{{ steps.mount.dir }}'])
    expect((each.steps[2].config as any).scanStep).toBe('thor')
    expect(each.cleanup[0].undoes).toEqual(['mount'])
    expect((each.cleanup[0].config as any).inputs[0].value).toBe('{{ steps.mount.dir }}')
    expect(errorsOf(validateDefinition(next))).toEqual([])
    // The original is left as it was.
    expect((def.steps[1] as ForEachNode).steps[0].key).toBe('prepare')
    const renamedLoop = renameKey(renameKey(def, 'images', 'found'), 'each', 'every')
    expect((renamedLoop.steps[1] as ForEachNode).collection).toBe('{{ steps.found.files }}')
  })

  it('renames a parameter everywhere it is referenced', () => {
    const def = remote('/shares')
    ;(def.steps[1] as ForEachNode).steps[0].config = { ...(def.steps[1] as ForEachNode).steps[0].config, inputs: [{ name: 'H', value: '{{ params.hosts }}' }, { name: 'X', value: '{{ params.hostsx ?? "" }}' }] } as never
    const next = renameParam(def, 'hosts', 'targets')
    expect(next.parameters[0].name).toBe('targets')
    expect((next.steps[0] as any).config.parameter).toBe('targets')
    expect(((next.steps[1] as ForEachNode).steps[0].config as any).inputs.map((i: any) => i.value)).toEqual(['{{ params.targets }}', '{{ params.hostsx ?? "" }}'])
  })

  it('moves, duplicates and removes steps within their section', () => {
    const def = images('/ev', '/out')
    const each = def.steps[1] as ForEachNode
    const moved = moveNode(def, each.steps[2].id, -1)
    expect((moved.steps[1] as ForEachNode).steps.map((s) => s.key)).toEqual(['prepare', 'publish', 'scan'])
    expect(moveNode(def, each.steps[0].id, -1)).toEqual(def)
    const dup = duplicateStep(def, each.steps[0].id, 'newid', 'prepare-2')
    expect((dup.steps[1] as ForEachNode).steps.map((s) => s.key)).toEqual(['prepare', 'prepare-2', 'scan', 'publish'])
    expect(placedSteps(removeNode(def, each.cleanup[0].id)).some((p) => p.section === 'loop-cleanup')).toBe(false)
    // A cleanup step that undid a removed step no longer names it: the editor could not show it to untick.
    expect((removeNode(def, each.steps[0].id).steps[1] as ForEachNode).cleanup[0].undoes).toEqual([])
  })

  it('warns when a cleanup step needs a value that a failed step leaves missing, and refuses the key of the work folder', () => {
    const def = images('/ev', '/out')
    const issues = validateDefinition(def)
    expect(issues.find((i) => i.severity === 'warning' && i.field === 'inputs.0')?.message).toMatch(/if “prepare” fails or does not report it, \{\{ steps\.prepare\.dir \}\} has no value and this cleanup step does not run\. Write \{\{ steps\.prepare\.dir \?\? "" \}\}/)
    const each = def.steps[1] as ForEachNode
    ;(each.cleanup[0].config as any).inputs[0].value = '{{ steps.prepare.dir ?? "" }}'
    expect(validateDefinition(def).some((i) => i.severity === 'warning' && /does not run/.test(i.message))).toBe(false)
    each.steps[2].key = 'work'
    expect(errorsOf(validateDefinition(def)).map((i) => i.message)).toContain('The key “work” is the name of each item\'s work folder. Choose another.')
  })

  it('derives keys from titles', () => {
    expect(keyFor('Mount image read-only', [])).toBe('mount-image-read-only')
    expect(keyFor('Mount image read-only', ['mount-image-read-only'])).toBe('mount-image-read-only-2')
    // “work” is the work folder of each item.
    expect(keyFor('Work', [])).toBe('work-2')
    expect(keyFor('1. Copy', [])).toBe('step-1-copy')
    expect(keyFor('—', [])).toBe('step')
  })
})

describe('name patterns', () => {
  it('matches names and paths like a shell does', () => {
    expect(globToRegExp('*.E01', false).test('disk.E01')).toBe(true)
    expect(globToRegExp('*.E01', false).test('disk.e01')).toBe(false)
    expect(globToRegExp('*.E01', true).test('disk.e01')).toBe(true)
    expect(globToRegExp('disk?.[0-9]', false).test('disk1.7')).toBe(true)
    expect(globToRegExp('[!a]*', false).test('abc')).toBe(false)
    expect(globToRegExp('a+b(1).img', false).test('a+b(1).img')).toBe(true)
    const m = matcher(['**/evidence/*.img', '*.vmdk'], 'linux')
    expect(m.test('case/evidence/x.img', 'x.img')).toBe(true)
    expect(m.test('evidence/x.img', 'x.img')).toBe(true)
    expect(m.test('case/x.img', 'x.img')).toBe(false)
    expect(m.test('deep/down/y.vmdk', 'y.vmdk')).toBe(true)
    expect(splitPatterns('*.E01, *.vmdk;\n*.img\n')).toEqual(['*.E01', '*.vmdk', '*.img'])
  })
})

describe('the scan a form stands for', () => {
  it('is what the New scan page sent before', () => {
    const form = { ...emptyScanForm(), host: 'WKS1', roots: [' /ev ', ''], mappings: [{ current: '/ev', original: 'C:\\' }, { current: ' ', original: '' }], threads: '4', sizeLimit: ' 200MB ', excludes: 'a\n\n b ' }
    expect(scanFormToDraft(form, { pathRemap: true, auditDefault: false })).toEqual({
      sourceHostname: 'WKS1',
      roots: ['/ev'],
      mappings: [{ current: '/ev', original: 'C:\\' }],
      targetOs: 'auto',
      threads: 4,
      fileSizeLimit: '200MB',
      excludePaths: ['a', 'b'],
      auditTrail: false
    })
    expect(scanFormToDraft({ ...form, threads: '0' }, { pathRemap: false }).threads).toBeUndefined()
    expect(scanFormToDraft({ ...form, audit: true }, { pathRemap: false }).mappings).toEqual([])
    expect(scanFormToDraft({ ...form, audit: true }, { pathRemap: false }).auditTrail).toBe(true)
    expect(scanFormToDraft(form, { pathRemap: false }).auditTrail).toBeUndefined()
  })
})
