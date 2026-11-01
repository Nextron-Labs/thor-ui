import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { detectShells, findExecutable, mergedEnv, runScript, type ExecRequest } from '../src/main/workflows/exec'
import { parseOutputs } from '../src/main/workflows/outputs'
import { StreamRedactor } from '../src/main/workflows/redact'
import type { ShellKind } from '../src/shared/workflow/types'

// REAL shells and processes: the scripts below run in bash, sh, PowerShell, cmd and Python where this computer has them. The Windows
// runner of CI runs the cmd and Windows PowerShell cases.

const HOSTILE = `a b&c|d"e'f$(x)\`g%PATH%!x!^h;i<j>k ä€😀 \\\\server\\share`
const win = process.platform === 'win32'
const shells = detectShells()
const has = (k: ShellKind) => shells.find((s) => s.kind === k)?.available ?? false
const interp = (k: ShellKind) => shells.find((s) => s.kind === k)!.path!
// Starting Windows PowerShell on a CI runner alone can take more than vitest's 5 s (5.1 s on 2026-11-01).
const SHELL_START_MS = 30000

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-exec-'))
})
afterEach(() => {
  // On Windows a process that has just ended can hold its folder for a moment.
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

function request(shell: ShellKind, script: string, extra: Partial<ExecRequest> = {}): ExecRequest & { outputFile: string } {
  const outputFile = path.join(dir, `out-${Math.random().toString(36).slice(2)}.txt`)
  fs.writeFileSync(outputFile, '')
  const { env, ...rest } = extra
  return { shell, interpreter: interp(shell), script, scriptBase: path.join(dir, 'attempt-1'), logFile: path.join(dir, 'attempt-1.log'), secrets: [], outputFile, ...rest, env: { THOR_UI_OUTPUT: outputFile, ...env } }
}

const outputsOf = (r: { outputFile: string }) => parseOutputs(fs.readFileSync(r.outputFile), [{ name: 'v', kind: 'text', required: true }]).values.v

/** One script per shell that writes the input V to the output v unchanged. */
const ECHO: Partial<Record<ShellKind, string>> = {
  bash: `printf 'v=%s\\n' "$V" >> "$THOR_UI_OUTPUT"`,
  sh: `printf 'v=%s\\n' "$V" >> "$THOR_UI_OUTPUT"`,
  pwsh: `"v=$($env:V)" | Out-File -Append -Encoding utf8 $env:THOR_UI_OUTPUT`,
  powershell: `"v=$($env:V)" | Out-File -Append -Encoding utf8 $env:THOR_UI_OUTPUT`,
  cmd: `echo v=!V!>> "!THOR_UI_OUTPUT!"`,
  python: `import os\nopen(os.environ["THOR_UI_OUTPUT"], "a", encoding="utf-8").write("v=" + os.environ["V"] + "\\n")`
}

describe('values reach scripts unchanged', () => {
  for (const shell of Object.keys(ECHO) as ShellKind[]) {
    it.runIf(has(shell))(`${shell}: spaces, quotes, $, %, !, &, | and Unicode`, async () => {
      const req = request(shell, ECHO[shell]!, { env: { V: HOSTILE } })
      const r = await runScript(req)
      expect(r.error).toBeUndefined()
      expect(r.exitCode).toBe(0)
      expect(outputsOf(req)).toBe(HOSTILE)
    }, SHELL_START_MS)
  }

  it.runIf(has('powershell'))('Windows PowerShell: >> writes UTF-16, which is read as well', async () => {
    const req = request('powershell', `"v=$($env:V)" >> $env:THOR_UI_OUTPUT`, { env: { V: 'C:\\Images\\disk 1.vhdx' } })
    await runScript(req)
    expect(outputsOf(req)).toBe('C:\\Images\\disk 1.vhdx')
  }, SHELL_START_MS)
})

describe.skipIf(win)('running a command (POSIX)', () => {
  it('records the exit code and output, and stderr alone is no failure', async () => {
    const r = await runScript(request('bash', 'echo to-stdout; echo to-stderr >&2; exit 3'))
    expect(r.exitCode).toBe(3)
    expect(r.outputTail).toContain('to-stdout')
    expect(r.outputTail).toContain('to-stderr')
    const ok = await runScript(request('bash', 'echo warning >&2'))
    expect(ok.exitCode).toBe(0)
    expect(fs.readFileSync(path.join(dir, 'attempt-1.log'), 'utf8')).toContain('warning')
  })

  it('ends a command at its time limit with everything it started', async () => {
    const req = request('bash', 'sleep 30 & echo "v=$!" >> "$THOR_UI_OUTPUT"; sleep 30; wait', { timeoutMs: 700, graceMs: 500 })
    const r = await runScript(req)
    expect(r.timedOut).toBe(true)
    expect(r.terminationUnconfirmed).toBe(false)
    const pid = Number(outputsOf(req))
    expect(pid).toBeGreaterThan(0)
    expect(() => process.kill(pid, 0)).toThrow()
  })

  it('kills a command that ignores the request to end', async () => {
    const started = Date.now()
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 300)
    const r = await runScript(request('bash', "trap '' TERM; while true; do sleep 0.1; done", { signal: controller.signal, graceMs: 400 }))
    expect(r.cancelled).toBe(true)
    expect(r.terminationUnconfirmed).toBe(false)
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('conceals secrets in the log and the output tail, also when split between writes', async () => {
    const r = await runScript(request('bash', 'printf "pw is %s" "${PW:0:3}"; sleep 0.05; printf "%s\\n" "${PW:3}"; echo "again $PW"', { env: { PW: 'hunter2-secret' }, secrets: ['hunter2-secret'] }))
    const log = fs.readFileSync(path.join(dir, 'attempt-1.log'), 'utf8')
    expect(log).not.toContain('hunter2')
    expect(log).toContain('pw is «secret»')
    expect(r.outputTail).toContain('again «secret»')
  })

  it('finds an expected text, whatever the pieces the output arrives in', async () => {
    const r = await runScript(request('bash', 'printf "Mounted at /Vol"; sleep 0.05; printf "umes/x\\n"', { expectText: 'at /Volumes/x' }))
    expect(r.sawText).toBe(true)
    const no = await runScript(request('bash', 'echo nothing', { expectText: 'Mounted' }))
    expect(no.sawText).toBe(false)
  })

  it('refuses a working directory that is not there, and a shell that cannot start', async () => {
    const r = await runScript(request('bash', 'true', { cwd: path.join(dir, 'missing') }))
    expect(r.error).toMatch(/working directory is not available/)
    const bad = await runScript({ ...request('bash', 'true'), interpreter: path.join(dir, 'no-such-shell') })
    expect(bad.error).toMatch(/could not be started/)
  })

  it('finds executables on PATH and reports the shells', () => {
    expect(findExecutable('sh')).toMatch(/sh$/)
    expect(findExecutable('no-such-program-xyz')).toBeUndefined()
    const sh = shells.find((s) => s.kind === 'sh')!
    expect(sh.available).toBe(true)
    expect(shells.find((s) => s.kind === 'cmd')).toMatchObject({ available: false, note: expect.stringMatching(/only on Windows/) })
  })
})

describe.runIf(win)('running a command (Windows)', () => {
  it('ends a command and what it started at its time limit', async () => {
    const started = Date.now()
    const r = await runScript(request('cmd', 'start "" /b ping -n 60 127.0.0.1 >nul\r\nping -n 60 127.0.0.1 >nul', { timeoutMs: 1500, graceMs: 1000 }))
    expect(r.timedOut).toBe(true)
    expect(r.terminationUnconfirmed).toBe(false)
    expect(Date.now() - started).toBeLessThan(30000)
  }, SHELL_START_MS)
})

describe('the environment of a command', () => {
  it('replaces a variable of another letter case on Windows only', () => {
    expect(mergedEnv({ Path: 'a', X: '1' }, { PATH: 'b' }, 'win32')).toEqual({ PATH: 'b', X: '1' })
    expect(mergedEnv({ Path: 'a' }, { PATH: 'b' }, 'linux')).toEqual({ Path: 'a', PATH: 'b' })
  })
})

describe('concealing secrets in a stream', () => {
  it('holds back only what could still be a secret', () => {
    const r = new StreamRedactor(['s3cr3t-value', 'abc'])
    expect(r.push('one s3cr')).toBe('one ')
    expect(r.push('3t-value two s3')).toBe('«secret» two ')
    expect(r.push('x')).toBe('s3x')
    expect(r.end()).toBe('')
    // Too short to conceal reliably: left alone.
    expect(new StreamRedactor(['abc']).push('abc')).toBe('abc')
  })
})
