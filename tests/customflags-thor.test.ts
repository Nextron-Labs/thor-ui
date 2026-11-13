import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RunManager } from '../src/main/runner'
import { checkCustomFlags, commandLineProblem } from '../src/main/thor'
import type { RunConfig, Settings } from '../src/shared/types'
import { standInThor, win } from './helpers/standin-thor'

// What THOR prints when it does not accept its flags, as THOR 11.0.0-rc.2 printed it (shortened: the real output lists every flag first).
const USAGE_ERROR = `
   ######+++   ________ ______  ___
   ###++++++  Version 11.0.0-rc.2 (0000-00-00 00:00:00)

> Scan Options ----------------------------------------------------------------
 -p, --path <path1,path2,...>                  Specify a file or directory to scan.

Also see the THOR manual at: https://thor-manual.nextron-systems.com/en/latest/usage/scan.html#examples

> Usage Error -----------------------------------------------------------------
Thor could not parse the command line flags and arguments provided.
Got: "./thor-macosx --version --bogus-flag"
Problem: unknown flag: --bogus-flag
`

describe('what THOR says about flags it does not accept', () => {
  it('is the Problem line below the Usage Error heading', () => {
    expect(commandLineProblem(USAGE_ERROR)).toBe('unknown flag: --bogus-flag')
    expect(commandLineProblem(USAGE_ERROR.replace('unknown flag: --bogus-flag', 'invalid argument "abc" for "--timeout" flag: strconv.ParseFloat: parsing "abc": invalid syntax'))).toBe(
      'invalid argument "abc" for "--timeout" flag: strconv.ParseFloat: parsing "abc": invalid syntax'
    )
    expect(commandLineProblem(USAGE_ERROR.replace('unknown flag: --bogus-flag', 'flag needs an argument: --timeout'))).toBe('flag needs an argument: --timeout')
  })
  it('is THOR’s own line for an argument that belongs to no flag', () => {
    const out = `${USAGE_ERROR.split('> Usage Error')[0]}Positional arguments specified, but THOR only uses flags: [B]\n`
    expect(commandLineProblem(out)).toBe('Positional arguments specified, but THOR only uses flags: [B]')
  })
  it('reads Windows line ends, and keeps a long message short', () => {
    expect(commandLineProblem(USAGE_ERROR.replace(/\n/g, '\r\n'))).toBe('unknown flag: --bogus-flag')
    expect(commandLineProblem(`Problem: ${'x'.repeat(500)}\n`)).toHaveLength(300)
  })
  it('is nothing for output that does not say it', () => {
    expect(commandLineProblem('')).toBeUndefined()
    expect(commandLineProblem('THOR 11.0.0-rc.2\nBuild  () (darwin, arm64)\n')).toBeUndefined()
    expect(commandLineProblem('FATAL: signature database could not be opened')).toBeUndefined()
    expect(commandLineProblem('Problem:   \n')).toBeUndefined()
  })
})

const FAKE = path.join(__dirname, 'helpers', 'fake-thor.cjs')
const dirs: string[] = []
const PROGRAM = win ? 'thor64.exe' : 'thor-macosx'
const callsFile = () => path.join(os.tmpdir(), `fake-flags-calls-${process.pid}.log`)

/** A THOR folder whose program is the stand-in; every start is noted in a file, so that the tests can count how often THOR was asked. */
function folder(opts: { executable?: boolean; noProgram?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-thor-flags-'))
  dirs.push(dir)
  if (!opts.noProgram) standInThor(dir, FAKE, { names: [PROGRAM], env: { FAKE_CALLS: callsFile() }, mode: opts.executable === false ? 0o644 : 0o755 })
  return dir
}
const calls = () => {
  try {
    return fs.readFileSync(callsFile(), 'utf8').trim().split('\n').filter(Boolean)
  } catch {
    return []
  }
}

afterEach(() => {
  for (const name of ['FAKE_BAD_FLAGS', 'FAKE_BAD_ARGS', 'FAKE_EXIT', 'FAKE_MS']) delete process.env[name]
  fs.rmSync(callsFile(), { force: true })
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('asking THOR whether it accepts custom flags', () => {
  it('has THOR read them with --version in front, and says they are fine when it prints its version', async () => {
    const dir = folder()
    expect(await checkCustomFlags(dir, ['--low-priority', '--timeout', '24'])).toEqual({ status: 'ok' })
    expect(calls()).toEqual(['--version --low-priority --timeout 24'])
  })

  it('says what THOR objects to, in its words', async () => {
    process.env.FAKE_BAD_FLAGS = '--bogus-flag'
    const r = await checkCustomFlags(folder(), ['--low-priority', '--bogus-flag'])
    expect(r).toEqual({ status: 'rejected', message: 'unknown flag: --bogus-flag' })
  })

  it('explains a stray argument: it needs quotes, or commas between the values of a flag', async () => {
    process.env.FAKE_BAD_ARGS = 'B'
    const r = await checkCustomFlags(folder(), ['--exclude-component', 'A', 'B'])
    expect(r.status).toBe('rejected')
    expect(r.message).toBe('Positional arguments specified, but THOR only uses flags: [B]')
    expect(r.hint).toMatch(/needs quotes.*separated by commas/)
  })

  it('does not run THOR for no flags, and has nothing to ask without a THOR program', async () => {
    const dir = folder()
    expect(await checkCustomFlags(dir, [])).toEqual({ status: 'ok' })
    expect(calls()).toEqual([])
    const none = await checkCustomFlags(folder({ noProgram: true }), ['--low-priority'])
    expect(none.status).toBe('unchecked')
    expect(none.message).toMatch(/no THOR program/)
  })

  it('remembers the answer for the same program and flags, and asks again for other flags and for another program', async () => {
    const dir = folder()
    await checkCustomFlags(dir, ['--low-priority'])
    await checkCustomFlags(dir, ['--low-priority'])
    expect(calls()).toHaveLength(1)
    await checkCustomFlags(dir, ['--low-priority', '--no-html'])
    expect(calls()).toHaveLength(2)
    // thor-util upgrade replaces the program: the answer about the old one says nothing about it.
    const later = new Date(Date.now() + 60_000)
    fs.utimesSync(path.join(dir, PROGRAM), later, later)
    await checkCustomFlags(dir, ['--low-priority'])
    expect(calls()).toHaveLength(3)
  })

  it('does not remember a refusal as a fact about the flags once the program has changed', async () => {
    process.env.FAKE_BAD_FLAGS = '--new-in-thor-12'
    const dir = folder()
    expect((await checkCustomFlags(dir, ['--new-in-thor-12'])).status).toBe('rejected')
    delete process.env.FAKE_BAD_FLAGS // the upgraded program knows the flag
    const later = new Date(Date.now() + 60_000)
    fs.utimesSync(path.join(dir, PROGRAM), later, later)
    expect((await checkCustomFlags(dir, ['--new-in-thor-12'])).status).toBe('ok')
  })

  it('never runs a program found relative to the application when there is no THOR folder', async () => {
    expect((await checkCustomFlags('', ['--low-priority'])).status).toBe('unchecked')
    expect(calls()).toEqual([])
  })

  // A program file without the execute permission: Windows has no such permission.
  it.skipIf(win)('says it could not ask when THOR cannot be started, and asks again next time', async () => {
    const dir = folder({ executable: false })
    const first = await checkCustomFlags(dir, ['--low-priority'])
    expect(first.status).toBe('unchecked')
    expect(first.message).toMatch(/could not be started/)
    fs.chmodSync(path.join(dir, 'thor-macosx'), 0o755)
    expect(await checkCustomFlags(dir, ['--low-priority'])).toEqual({ status: 'ok' })
  })
})

// A scan with custom flags, through the runner and the stand-in (it records the arguments it was started with).
const managers: RunManager[] = []
function runner(over: Partial<Settings> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-thor-run-flags-'))
  dirs.push(dir)
  standInThor(dir, FAKE)
  const settings: Settings = { thorDir: dir, resultsDir: dir, maxConcurrent: 2, threadBudget: 4, auditTrail: false, ...over }
  const mgr = new RunManager(() => settings, { cores: 8, command: false })
  managers.push(mgr)
  return { dir, mgr, settings }
}
const config = (dir: string, id: string, over: Partial<RunConfig> = {}): RunConfig => ({
  id, evidenceLabel: 'H', sourceHostname: 'HOST', roots: [{ path: dir }], mappings: [], targetOs: 'auto', threads: 2,
  excludePaths: [], auditTrail: false, outputDir: path.join(dir, id), createdAt: new Date().toISOString(), ...over
})
const until = async (f: () => boolean, ms = 10000) => {
  const t = Date.now()
  while (!f()) {
    if (Date.now() - t > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 40))
  }
}
const finished = (mgr: RunManager, id: string) => until(() => !['Queued', 'Starting', 'Running', 'Finalizing'].includes(mgr.get(id)!.state))
const argsOf = (dir: string, id: string): string[] => JSON.parse(fs.readFileSync(path.join(dir, id, 'args.json'), 'utf8'))

afterEach(async () => {
  for (const m of managers.splice(0)) {
    m.cancelAll()
    await until(() => m.activeCount() === 0, 8000).catch(() => undefined)
  }
})

describe('a scan with custom flags (simulated scanner)', () => {
  it('starts THOR with the flags at the end of its command line, and shows them in the command', async () => {
    process.env.FAKE_MS = '300'
    const { dir, mgr } = runner()
    mgr.enqueue(config(dir, 'a', { customFlags: ['--low-priority', '--stats-csv', '/tmp/a b/stats.csv'] }))
    await finished(mgr, 'a')
    const given = argsOf(dir, 'a')
    expect(given.slice(-4)).toEqual(['--silent', '--low-priority', '--stats-csv', '/tmp/a b/stats.csv'])
    // Quoted for a shell on macOS and Linux, for a Windows command line on Windows.
    expect(mgr.command('a')).toMatch(win ? /--silent --low-priority --stats-csv "\/tmp\/a b\/stats\.csv"$/ : /--silent --low-priority --stats-csv '\/tmp\/a b\/stats\.csv'$/)
    expect(mgr.get('a')!.state).toBe('Completed')
  })

  it('keeps the flags with the scan: they are in its manifest, and they come back when the application is restarted', async () => {
    process.env.FAKE_MS = '300'
    const { dir, mgr, settings } = runner()
    mgr.enqueue(config(dir, 'a', { customFlags: ['--low-priority'] }))
    await finished(mgr, 'a')
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'a', 'run.json'), 'utf8')).config.customFlags).toEqual(['--low-priority'])
    const again = new RunManager(() => settings, { cores: 8, command: false })
    await again.restore([path.join(dir, 'a')])
    expect(again.get('a')!.config.customFlags).toEqual(['--low-priority'])
    expect(again.command('a')).toMatch(/--low-priority$/)
  })

  it('gives a scan without custom flags the command it always had', async () => {
    process.env.FAKE_MS = '300'
    const { dir, mgr } = runner()
    mgr.enqueue(config(dir, 'a'))
    await finished(mgr, 'a')
    expect(argsOf(dir, 'a').at(-1)).toBe('--silent')
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'a', 'run.json'), 'utf8')).config).not.toHaveProperty('customFlags')
  })

  it('fails with THOR’s own sentence when THOR does not accept a flag, and says where the flags are', async () => {
    process.env.FAKE_BAD_FLAGS = '--bogus-flag'
    const { dir, mgr } = runner()
    mgr.enqueue(config(dir, 'a', { customFlags: ['--low-priority', '--bogus-flag'] }))
    await finished(mgr, 'a')
    expect(mgr.get('a')!.state).toBe('Failed')
    const [issue, ...more] = mgr.issues('a')
    expect(more).toEqual([])
    expect(issue.message).toBe('THOR did not accept its command line. It reported “unknown flag: --bogus-flag”.')
    expect(issue.detail).toMatch(/custom flags of Settings → Advanced \(--low-priority --bogus-flag\)/)
  })

  it('says the same for a flag of THOR UI’s own, pointing at the process output instead of Settings', async () => {
    process.env.FAKE_BAD_FLAGS = '--no-thordb' // a flag that file scan mode passes: a THOR that does not know it refuses the start
    const { dir, mgr } = runner()
    mgr.enqueue(config(dir, 'a', { mode: 'filescan' }))
    await finished(mgr, 'a')
    const [issue] = mgr.issues('a')
    expect(issue.message).toBe('THOR did not accept its command line. It reported “unknown flag: --no-thordb”.')
    expect(issue.detail).toMatch(/Diagnostics/)
  })

  it('does not blame the custom flags for a problem with a flag that is not theirs', async () => {
    process.env.FAKE_BAD_FLAGS = '--no-thordb'
    const { dir, mgr } = runner()
    mgr.enqueue(config(dir, 'a', { mode: 'filescan', customFlags: ['--low-priority'] }))
    await finished(mgr, 'a')
    expect(mgr.issues('a')[0].detail).toMatch(/Diagnostics/)
    expect(mgr.issues('a')[0].detail).not.toMatch(/custom flags/)
  })

  it('keeps the old message when THOR fails for another reason', async () => {
    process.env.FAKE_MS = '300'
    process.env.FAKE_EXIT = '3'
    const { dir, mgr } = runner()
    mgr.enqueue(config(dir, 'a'))
    await finished(mgr, 'a')
    expect(mgr.get('a')!.state).toBe('Failed')
    expect(mgr.issues('a')[0].message).toBe('THOR exited with code 3. See Diagnostics for the process output.')
  })
})
