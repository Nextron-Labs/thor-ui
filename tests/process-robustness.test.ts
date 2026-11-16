import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RunManager } from '../src/main/runner'
import { checkCustomFlags, HELPER_TIMEOUTS, supportsProgressOutput } from '../src/main/thor'
import type { RunConfig, Settings } from '../src/shared/types'
import { standInThor, standInThorFromSource } from './helpers/standin-thor'
import { tempDir } from './helpers/temp'

const SIMPLE = path.join(__dirname, 'helpers', 'simple-thor.cjs')
const saved = { ...HELPER_TIMEOUTS }
afterEach(() => Object.assign(HELPER_TIMEOUTS, saved))
const until = async (f: () => boolean, ms = 8000) => {
  const t = Date.now()
  while (!f()) {
    if (Date.now() - t > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 50))
  }
}

/** A THOR that writes down every start and then neither answers nor lets itself be stopped politely. */
function silentThor() {
  const dir = tempDir('silent-thor-')
  const calls = path.join(dir, 'calls.log')
  standInThorFromSource(dir, `require('node:fs').appendFileSync(${JSON.stringify(calls)}, process.pid + '\\n'); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)\n`)
  const pids = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map(Number) : [])
  return { dir, pids }
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e: any) {
    return e?.code === 'EPERM'
  }
}

describe('short THOR runs that do not end', () => {
  it('are killed when THOR ignores the request to stop, say that THOR did not answer, and are asked again next time', async () => {
    // Time enough for the stand-in to start and write down its start: on Windows the request to stop ends a process at once, and with 300 ms
    // a start that took longer was ended before it could (main d9f3be0, run 43715754638). Still far below the 20 s THOR is given.
    Object.assign(HELPER_TIMEOUTS, { flags: 2000, kill: 300 })
    const { dir, pids } = silentThor()
    const started = Date.now()
    const first = await checkCustomFlags(dir, ['--low-priority'])
    expect(first).toEqual({ status: 'unchecked', message: expect.stringMatching(/did not answer within/) })
    expect(Date.now() - started).toBeLessThan(10000)
    await until(() => pids().length === 1 && !alive(pids()[0]), 5000)
    // Not kept as an answer: the next check starts THOR again.
    await checkCustomFlags(dir, ['--low-priority'])
    expect(pids()).toHaveLength(2)
  }, 30000)
})

describe('names handed to THOR for the checks of hidden flags', () => {
  it('are in a folder of the application, not names anyone could take first in the shared temporary folder', async () => {
    const dir = tempDir('args-thor-')
    const argsFile = path.join(dir, 'args.json')
    standInThorFromSource(dir, `require('node:fs').writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2))); console.log('THOR 11.0.0-fake')\n`)
    const bin = fs.readdirSync(dir).map((n) => path.join(dir, n)).find((p) => /thor(-macosx|-linux-64|64\.exe)$/.test(p))!
    expect(await supportsProgressOutput(bin, dir)).toBe(true)
    const [flag, value] = JSON.parse(fs.readFileSync(argsFile, 'utf8'))
    expect(flag).toBe('--progress-output')
    expect(path.dirname(value)).not.toBe(os.tmpdir())
    expect(path.basename(path.dirname(value))).toMatch(/^thorlab-/)
  })
})

describe('scans while thor-util works in the THOR folder', () => {
  it('wait in the queue and start once it has finished', async () => {
    const dir = tempDir('busy-thor-')
    standInThor(dir, SIMPLE)
    let busy = true
    const settings: Settings = { thorDir: dir, resultsDir: dir, maxConcurrent: 2, threadBudget: 2, auditTrail: false }
    const mgr = new RunManager(() => settings, { command: false, folderBusy: () => busy, sampler: async () => new Map() })
    const cfg: RunConfig = { id: 'waits', evidenceLabel: 'H', sourceHostname: 'H', roots: [{ path: dir }], mappings: [], targetOs: 'auto', threads: 1, excludePaths: [], auditTrail: false, outputDir: path.join(dir, 'waits'), createdAt: new Date().toISOString() }
    mgr.enqueue(cfg)
    await new Promise((r) => setTimeout(r, 300))
    expect(mgr.get('waits')?.state).toBe('Queued')
    busy = false
    mgr.settingsChanged()
    await until(() => (mgr.get('waits')?.state ?? '').startsWith('Completed'))
  })
})
