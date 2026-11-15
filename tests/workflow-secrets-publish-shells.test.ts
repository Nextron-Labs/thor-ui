import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkflowEngine } from '../src/main/workflows/engine'
import { detectShells, invocation, runScript, scriptContent, type ExecRequest } from '../src/main/workflows/exec'
import { parseOutputs } from '../src/main/workflows/outputs'
import { publishReports, safeFileName, type PublishRequest } from '../src/main/workflows/publish'
import { CONCEALED, redact, StreamRedactor } from '../src/main/workflows/redact'
import { WorkflowStore } from '../src/main/workflows/store'
import { isTerminal, loopOf } from '../src/shared/workflow/status'
import { validateDefinition } from '../src/shared/workflow/validate'
import type { ShellInfo, ShellKind, StepExec, WorkflowDefinition, WorkflowParameter } from '../src/shared/workflow/types'
import { FakeScans } from './helpers/fake-scans'
import { command, definition, loop, scan, step } from './helpers/workflows'

// Audit 2026-11-12, wave 5.6: secrets, publishing and shells (L-09, L-10, L-11, L-12, L-13, L-15, L-38, L-64, L-65). REAL bash and python
// where this computer has them; scans are simulated (FakeScans), publishing copies real files.

const win = process.platform === 'win32'
const shells = detectShells()
const has = (k: ShellKind) => shells.find((s) => s.kind === k)?.available ?? false
const SHELL_START_MS = 30000

let base: string
let results: string
let scans: FakeScans
let store: WorkflowStore
let engine: WorkflowEngine
const engines: WorkflowEngine[] = []

function newEngine() {
  const e = new WorkflowEngine({ store, scans, shells: () => shells, waitRecheckMs: 30, killGraceMs: 300, minuteMs: 1000 } as ConstructorParameters<typeof WorkflowEngine>[0])
  engines.push(e)
  return e
}

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-secrets-'))
  results = path.join(base, 'results')
  fs.mkdirSync(results)
  scans = new FakeScans(results)
  store = new WorkflowStore(path.join(base, 'defs'), () => path.join(results, 'workflow-runs'))
  engine = newEngine()
})

afterEach(() => {
  vi.restoreAllMocks()
  for (const e of engines.splice(0)) {
    e.killAll()
    e.dispose()
  }
  scans.stopAll()
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

async function until(pred: () => boolean, ms = 8000, what = 'condition') {
  const end = Date.now() + ms
  while (!pred()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}
const runOf = (id: string, e = engine) => e.get(id)!.run
const settle = (id: string, e = engine) => until(() => isTerminal(runOf(id, e).status), 10000, `run ${id} to end (now ${runOf(id, e).status})`)
function start(def: WorkflowDefinition, secrets: Record<string, string> = {}, params: Record<string, string> = {}, e = engine) {
  const r = e.start(def, params, secrets)
  if ('issues' in r) throw new Error(r.issues.map((i) => i.message).join('\n'))
  return r.run.id
}
const topExec = (id: string, n: number, e = engine) => runOf(id, e).nodes[n] as StepExec
const runFileOf = (id: string, e = engine) => fs.readFileSync(path.join(store.runFolder(runOf(id, e)), 'workflow-run.json'), 'utf8')
function restart() {
  engine.flush()
  const next = newEngine()
  next.restore()
  return next
}

const secretParam: WorkflowParameter = { name: 'pw', label: 'Password', type: 'secret', required: true }

describe('L-09: secrets are concealed in their common encodings too', () => {
  const S = 'Tr0ub4dor&3xyz'
  const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64')

  it('base64, wherever the secret starts in what was encoded (as in a Basic authorization header)', () => {
    for (const before of ['', 'u', 'us', 'user:', 'administrator:']) {
      const text = `Authorization: Basic ${b64(`${before}${S}`)}`
      const out = redact(text, [S])
      expect(out, before).toContain(CONCEALED)
      // What is left of the encoded text can no longer be decoded to the secret.
      expect(Buffer.from(out.replace(CONCEALED, ''), 'base64').toString('latin1')).not.toContain(S.slice(2, -2))
    }
  })

  it('URL-encoded: encodeURIComponent, every reserved character, lower-case hex, + for a space', () => {
    const P = "p@ss:w/rd!x'(y) z"
    const forms = [
      encodeURIComponent(P),
      encodeURIComponent(P).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`),
      encodeURIComponent(P).replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()),
      encodeURIComponent(P).replace(/%20/g, '+')
    ]
    for (const f of forms) expect(redact(`//admin:${f}@host/share`, [P]), f).toBe(`//admin:${CONCEALED}@host/share`)
  })

  it('JSON-escaped, also with \\u escapes for non-ASCII characters', () => {
    const P = 'a"b\\cÄöß-long'
    expect(redact(JSON.stringify({ password: P }), [P])).toBe(`{"password":"${CONCEALED}"}`)
    const ascii = JSON.stringify(P).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
    expect(redact(`{"password":${ascii}}`, [P])).toBe(`{"password":"${CONCEALED}"}`)
  })

  it("as bash's set -x quotes it, and as UTF-16 output read as UTF-8", () => {
    const P = "it's-a-secret"
    expect(redact(`+ curl -u 'admin:it'\\''s-a-secret' https://x`, [P])).not.toContain('s-a-secret')
    const utf16 = Buffer.from(`token=${S}\r\n`, 'utf16le').toString('utf8')
    expect(redact(utf16, [S])).not.toContain([...S.slice(0, 6)].join('\u0000'))
  })

  it('in pieces of a stream too', () => {
    const r = new StreamRedactor([S])
    const text = `Basic ${b64(`admin:${S}`)} done`
    const out = [...text].map((c) => r.push(c)).join('') + r.end()
    expect(out).toContain(CONCEALED)
    expect(out).not.toContain(b64(`admin:${S}`).slice(8, 16))
  })

  it.runIf(has('bash') && has('python') && !win)('REAL bash: set -x, base64 and URL encoding never reach the log', async () => {
    const P = "it's-a-p@ss:word"
    const log = path.join(base, 'attempt-1.log')
    const out = path.join(base, 'out.txt')
    fs.writeFileSync(out, '')
    const script = [
      'set -x',
      'X="$PW"',
      'printf "%s" "admin:$PW" | base64',
      `python3 -c 'import os, urllib.parse; print(urllib.parse.quote(os.environ["PW"], safe=""))'`
    ].join('\n')
    const r = await runScript({ shell: 'bash', interpreter: shells.find((s) => s.kind === 'bash')!.path!, script, scriptBase: path.join(base, 'attempt-1'), logFile: log, env: { PW: P, THOR_UI_OUTPUT: out }, secrets: [P] })
    expect(r.exitCode).toBe(0)
    const text = fs.readFileSync(log, 'utf8')
    expect(text).not.toContain("'\\''s-a-p@ss")
    expect(text).not.toContain(Buffer.from(`admin:${P}`).toString('base64').slice(8, 20))
    expect(text).not.toContain('it%27s-a-p%40ss%3Aword')
    expect(text.split(CONCEALED).length).toBeGreaterThanOrEqual(4)
  }, SHELL_START_MS)
})

describe.skipIf(win || !has('bash'))('L-10: later steps get the real value of an output in which a secret appears', () => {
  // The secret "work" appears in every work folder (…/items/0001/work): concealed in what the next step received, its path did not exist.
  const PW = 'work'
  const report = 'mkdir -p "$THOR_UI_WORK_DIR/mnt" && echo "dir=$THOR_UI_WORK_DIR/mnt" >> "$THOR_UI_OUTPUT"'
  const useDir = (extra = '') => command('use', `${extra}test -d "$DIR"`, { inputs: [{ name: 'DIR', value: '{{ steps.mount.dir }}' }] })

  it('the next step gets the real path; it is concealed where it is stored or shown', async () => {
    const def = definition([command('mount', report, { outputs: [{ name: 'dir', kind: 'path', required: true }] }), useDir()], { parameters: [secretParam] })
    const id = start(def, { pw: PW })
    await settle(id)
    expect(runOf(id).status).toBe('completed')
    expect(topExec(id, 0).outputs?.dir).toContain(`/${CONCEALED}/mnt`)
    expect(topExec(id, 1).attempts[0].preview?.inputs[0].value).toContain(`/${CONCEALED}/mnt`)
    expect(runFileOf(id)).not.toContain('/work/mnt')
  })

  it('also after a restart, once the secret is entered again', async () => {
    const def = definition([command('mount', report, { outputs: [{ name: 'dir', kind: 'path', required: true }] }), { ...useDir('test -f "$THOR_UI_RUN_FOLDER/go" && '), onFailure: 'pause' }], { parameters: [secretParam] })
    const id = start(def, { pw: PW })
    await until(() => runOf(id).status === 'needs-attention')
    const next = restart()
    fs.writeFileSync(path.join(store.runFolder(runOf(id, next)), 'go'), '')
    expect(next.retry(id, { stepId: def.steps[1].id }, { pw: PW })).toEqual({ ok: true })
    await settle(id, next)
    expect(runOf(id, next).status).toBe('completed')
  })

  it('items made from a list output that holds the secret: real in commands, concealed in the run and their names', async () => {
    const def = definition(
      [
        command('find', 'for n in a b; do mkdir -p "$THOR_UI_WORK_DIR/$n"; echo "dirs=$THOR_UI_WORK_DIR/$n" >> "$THOR_UI_OUTPUT"; done', { outputs: [{ name: 'dirs', kind: 'list', required: true }] }),
        loop('each', '{{ steps.find.dirs }}', [command('check', 'test -d "$P"', { inputs: [{ name: 'P', value: '{{ item }}' }] })])
      ],
      { parameters: [secretParam] }
    )
    const id = start(def, { pw: PW })
    await settle(id)
    expect(runOf(id).status).toBe('completed')
    const items = loopOf(runOf(id))!.items
    expect(items.map((i) => i.status)).toEqual(['completed', 'completed'])
    expect(items.every((i) => String(i.value).includes(CONCEALED) && i.label.includes(CONCEALED))).toBe(true)
    expect(runFileOf(id)).not.toMatch(/\/work\/[ab]"/)
  })

  it('a list input that holds the secret: the command and its verification read the real file, which is removed afterwards', async () => {
    const def = definition(
      [
        command('find', 'for n in a b; do mkdir -p "$THOR_UI_WORK_DIR/$n"; echo "dirs=$THOR_UI_WORK_DIR/$n" >> "$THOR_UI_OUTPUT"; done', { outputs: [{ name: 'dirs', kind: 'list', required: true }] }),
        command('check', 'while read -r d; do test -d "$d" || exit 1; done < "$L"', { inputs: [{ name: 'L', value: '{{ steps.find.dirs }}' }], checks: { exitCodes: [0], verifyScript: 'test "$(wc -l < "$L")" -eq 2 && grep -q /work/ "$L"' } })
      ],
      { parameters: [secretParam] }
    )
    const id = start(def, { pw: PW })
    await settle(id)
    expect(runOf(id).status).toBe('completed')
    const attempt = topExec(id, 1).attempts[0]
    expect(attempt.checks.find((c) => c.label === 'Verification command')?.ok).toBe(true)
    expect(attempt.preview?.inputs[0].value).toMatch(/holds a secret/)
    expect(fs.readdirSync(path.dirname(path.join(store.runFolder(runOf(id)), attempt.logFile!))).filter((f) => f.includes('.input-'))).toEqual([])
  })
})

describe('publishing reports (L-11, L-13, L-64)', () => {
  let res: string
  let dest: string
  const req = (extra: Partial<PublishRequest> = {}): PublishRequest => ({ resultsFolder: res, reports: ['html'], destination: dest, nameFor: (f) => `WKS1_${f.name}`, onCollision: 'fail', previous: [], ...extra })
  const hash = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')
  const REPORT = '<html>the report</html>'
  const copyFile = fs.promises.copyFile.bind(fs.promises)

  beforeEach(() => {
    res = path.join(base, 'scan')
    dest = path.join(base, 'share')
    fs.mkdirSync(res)
    fs.writeFileSync(path.join(res, 'thor.html'), REPORT)
  })

  /** The copy goes wrong on its way (a flaky share): what lands is `bad`. */
  const spoilCopies = (bad: string, times = Infinity) => {
    let n = 0
    return vi.spyOn(fs.promises, 'copyFile').mockImplementation(async (src, to, mode) => {
      if (String(src).endsWith('thor.html') && n++ < times) return fs.promises.writeFile(String(to), bad, { flag: mode ? 'wx' : 'w' })
      return copyFile(src, to, mode)
    })
  }

  it('L-11: a copy that differs from the report (same size) is not given the name; the hash recorded is that of the copy', async () => {
    spoilCopies(REPORT.replace('the', 'THE'))
    const r = await publishReports(req())
    expect(r.files).toEqual([])
    expect(r.errors.join(' ')).toMatch(/differs/)
    expect(fs.existsSync(path.join(dest, 'WKS1_thor.html'))).toBe(false)
    expect(fs.readdirSync(dest).filter((f) => f.endsWith('.part'))).toEqual([])
  })

  it('L-11: a copy of the wrong size does not stay under the name, so the next attempt is not refused as “exists already”', async () => {
    spoilCopies('<html>cut', 1)
    const first = await publishReports(req())
    expect(first.files).toEqual([])
    const second = await publishReports(req())
    expect(second.errors).toEqual([])
    expect(second.files).toHaveLength(1)
    expect(second.files[0].sha256).toBe(hash(path.join(dest, 'WKS1_thor.html')))
    expect(fs.readFileSync(path.join(dest, 'WKS1_thor.html'), 'utf8')).toBe(REPORT)
  })

  it('L-13: without hard links, a file that appears under the name while the copy is put there is not overwritten', async () => {
    const final = path.join(dest, 'WKS1_thor.html')
    vi.spyOn(fs.promises, 'link').mockRejectedValue(Object.assign(new Error('operation not permitted'), { code: 'EPERM' }))
    const plant = () => fs.existsSync(final) || fs.writeFileSync(final, 'another program wrote this')
    const rename = fs.promises.rename.bind(fs.promises)
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (a, b) => {
      if (String(b) === final) plant()
      return rename(a, b)
    })
    vi.spyOn(fs.promises, 'copyFile').mockImplementation(async (a, b, mode) => {
      if (String(b) === final) plant()
      return copyFile(a, b, mode)
    })
    const r = await publishReports(req())
    expect(fs.readFileSync(final, 'utf8')).toBe('another program wrote this')
    expect(r.files).toEqual([])
    expect(r.errors.join(' ')).toMatch(/exists already/)
  })

  it('L-13: without hard links a report is still published', async () => {
    vi.spyOn(fs.promises, 'link').mockRejectedValue(Object.assign(new Error('operation not permitted'), { code: 'EPERM' }))
    const r = await publishReports(req())
    expect(r.errors).toEqual([])
    expect(fs.readFileSync(path.join(dest, 'WKS1_thor.html'), 'utf8')).toBe(REPORT)
    expect(fs.readdirSync(dest)).toEqual(['WKS1_thor.html'])
  })

  it('L-64: a long name is shortened before its extension, so reports keep theirs and do not collide', () => {
    const long = 'host-'.repeat(60)
    for (const ext of ['.html', '.jsonl', '.jsonl.gz', '.csv']) {
      const n = safeFileName(`${long}${ext}`)
      expect(n.endsWith(ext), n).toBe(true)
      expect(Buffer.byteLength(n)).toBeLessThanOrEqual(200)
    }
    const cjk = safeFileName(`${'报告'.repeat(100)}_thor.html`)
    expect(cjk.endsWith('.html')).toBe(true)
    expect(Buffer.byteLength(cjk)).toBeLessThanOrEqual(200)
    expect(cjk).not.toContain('\ufffd')
    expect(safeFileName(`${long}thor.html`)).not.toBe(safeFileName(`${long}thor.jsonl`))
  })
})

describe('L-12: the publish destination', () => {
  const pub = (destination: string) =>
    definition([scan('scan', 'WKS1', base), step('publish-reports', 'publish', { scanStep: 'scan', destination })], { parameters: [{ name: 'sub', label: 'Sub', type: 'text', required: false }] })
  const destIssues = (d: string) => validateDefinition(pub(d)).filter((i) => i.field === 'destination' && i.severity === 'error')

  it('a relative path or ~ is refused in the editor; a full path, a share and a value are taken', () => {
    expect(destIssues('reports/out')).toHaveLength(1)
    expect(destIssues('~/reports')).toHaveLength(1)
    expect(destIssues('/srv/reports')).toEqual([])
    expect(destIssues('C:\\Reports')).toEqual([])
    expect(destIssues('\\\\server\\reports')).toEqual([])
    expect(destIssues('{{ params.sub }}')).toEqual([])
  })

  it('a value that makes it relative, or climbs out with .., fails the step before anything is copied', async () => {
    const out = path.join(base, 'out')
    const rel = `wf-relative-${crypto.randomBytes(4).toString('hex')}`
    try {
      const a = start(pub(`${out}/{{ params.sub }}`), {}, { sub: '../../escaped' })
      await settle(a)
      expect(topExec(a, 1).status).toBe('failed')
      expect(topExec(a, 1).reason ?? topExec(a, 1).attempts.at(-1)?.error).toMatch(/\.\./)
      expect(fs.existsSync(path.join(base, '..', 'escaped'))).toBe(false)
      const b = start(pub('{{ params.sub }}'), {}, { sub: rel })
      await settle(b)
      expect(topExec(b, 1).status).toBe('failed')
      expect(topExec(b, 1).reason ?? topExec(b, 1).attempts.at(-1)?.error).toMatch(/full path/)
      expect(fs.existsSync(path.resolve(rel))).toBe(false)
    } finally {
      fs.rmSync(path.resolve(rel), { recursive: true, force: true })
      fs.rmSync(path.join(base, '..', 'escaped'), { recursive: true, force: true })
    }
  })
})

describe('L-64: the outputs file', () => {
  const decl = [
    { name: 'dir', kind: 'path' as const, required: true },
    { name: 'note', kind: 'text' as const, required: false }
  ]

  it('a value on one line is trimmed (cmd writes the space before >>); a value over several lines is kept as written', () => {
    const p = parseOutputs(Buffer.from('dir=C:\\mnt \r\nnote<<END\n  two\n  lines \nEND\n'), decl)
    expect(p.values).toEqual({ dir: 'C:\\mnt', note: '  two\n  lines ' })
  })

  it('lines in UTF-8 and in UTF-16 (Windows PowerShell >>) in one file are all read', () => {
    const buf = Buffer.concat([Buffer.from('dir=C:\\mnt\r\n', 'utf8'), Buffer.from([0xff, 0xfe]), Buffer.from('note=Ünïcode\r\n', 'utf16le')])
    expect(parseOutputs(buf, decl).values).toEqual({ dir: 'C:\\mnt', note: 'Ünïcode' })
  })

  it.skipIf(win || !has('bash'))('a command that removed the file: a required output is reported as missing with the reason, otherwise a warning', async () => {
    const def = definition([command('a', 'rm "$THOR_UI_OUTPUT"', { outputs: [{ name: 'dir', kind: 'path', required: false }] }), command('b', 'rm "$THOR_UI_OUTPUT"', { outputs: [{ name: 'dir', kind: 'path', required: true }] })])
    const id = start(def)
    await settle(id)
    const a = topExec(id, 0)
    expect(a.status).toBe('succeeded')
    expect(a.attempts[0].warnings?.join(' ')).toMatch(/THOR_UI_OUTPUT.*removed|removed.*THOR_UI_OUTPUT/)
    const b = topExec(id, 1)
    expect(b.status).toBe('failed')
    const why = `${b.reason} ${b.attempts[0].checks.map((c) => c.detail).join(' ')}`
    expect(why).toMatch(/removed/)
    expect(why).not.toMatch(/ENOENT/)
  })
})

describe.skipIf(win || !has('bash'))('L-38: a process a command leaves running keeps its output', () => {
  it('it is not cut off when the command ends, and the step does not wait 3 s for it', async () => {
    const mark = path.join(base, 'still-alive')
    const out = path.join(base, 'out.txt')
    fs.writeFileSync(out, '')
    const started = Date.now()
    const r = await runScript({
      shell: 'bash',
      interpreter: shells.find((s) => s.kind === 'bash')!.path!,
      script: '(sleep 4; echo late; echo later >&2; touch "$MARK") &\necho started',
      scriptBase: path.join(base, 'attempt-1'),
      logFile: path.join(base, 'attempt-1.log'),
      env: { MARK: mark, THOR_UI_OUTPUT: out },
      secrets: []
    })
    expect(r.exitCode).toBe(0)
    expect(Date.now() - started).toBeLessThan(2000)
    await until(() => fs.existsSync(mark), 9000, 'the background process to finish')
    await until(() => fs.readFileSync(path.join(base, 'attempt-1.log'), 'utf8').includes('later'), 3000, 'its output in the log')
  }, 15000)
})

describe('L-65: shells', () => {
  it('cmd: delayed expansion is switched on inside the script, not on the command line that names it', () => {
    expect(invocation('cmd', 'C:\\x\\attempt-1.cmd').args).toContain('/v:off')
    expect(String(scriptContent('cmd', 'echo !V!'))).toMatch(/^@echo off\r\nsetlocal EnableDelayedExpansion\r\n/)
  })

  it.runIf(win)('cmd: a results folder with ! and %…% in its path still runs the script', async () => {
    const dir = path.join(base, 'a!b%PATH%c')
    fs.mkdirSync(dir)
    const out = path.join(dir, 'out.txt')
    fs.writeFileSync(out, '')
    const r = await runScript({ shell: 'cmd', interpreter: shells.find((s) => s.kind === 'cmd')!.path!, script: 'echo v=!V!>> "!THOR_UI_OUTPUT!"', scriptBase: path.join(dir, 'attempt-1'), logFile: path.join(dir, 'attempt-1.log'), env: { V: 'a&b', THOR_UI_OUTPUT: out }, secrets: [] } as ExecRequest)
    expect(r.error).toBeUndefined()
    expect(r.exitCode).toBe(0)
    expect(parseOutputs(fs.readFileSync(out), [{ name: 'v', kind: 'text', required: true }]).values.v).toBe('a&b')
  }, SHELL_START_MS)

  it.runIf(win)('Windows: cmd and Windows PowerShell pass the check the way a step runs them', async () => {
    const { checkShells } = (await import('../src/main/workflows/exec')) as unknown as { checkShells: () => Promise<ShellInfo[]> }
    const found = await checkShells()
    for (const kind of ['cmd', 'powershell'] as const) expect(found.find((s) => s.kind === kind), kind).toMatchObject({ available: true })
  }, 60000)

  it.skipIf(win)('each interpreter found is tried on a script first: one that cannot run it is passed over or reported', async () => {
    const exec = (await import('../src/main/workflows/exec')) as Record<string, unknown>
    const checkShells = exec.checkShells as ((env: NodeJS.ProcessEnv, platform?: string) => Promise<ShellInfo[]>) | undefined
    expect(typeof checkShells).toBe('function')
    // The interpreter itself, not a launcher that goes by its own name (macOS's /usr/bin/python3 is one).
    const realPython = fs.realpathSync(execFileSync('python3', ['-c', 'import sys; print(sys.executable)']).toString().trim())
    const stubs = path.join(base, 'stubs')
    const good = path.join(base, 'good')
    fs.mkdirSync(stubs)
    fs.mkdirSync(good)
    // A python3 that is not one (the Store stub of Windows does this), a working python further on, and a bash that cannot run a script.
    for (const name of ['python3', 'bash']) fs.writeFileSync(path.join(stubs, name), '#!/bin/sh\necho "not here" >&2\nexit 9009\n', { mode: 0o755 })
    fs.symlinkSync(realPython, path.join(good, 'python'))
    const found = await checkShells!({ PATH: `${stubs}:${good}` }, process.platform)
    const python = found.find((s) => s.kind === 'python')!
    expect(python).toMatchObject({ available: true, path: path.join(good, 'python') })
    const bash = found.find((s) => s.kind === 'bash')!
    expect(bash.available).toBe(false)
    expect(bash.note).toMatch(/could not run a script/)
    expect(bash.note).toContain(path.join(stubs, 'bash'))
  }, SHELL_START_MS)
})
