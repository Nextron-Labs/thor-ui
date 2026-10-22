// Closing the window or quitting while a scan runs, against a SIMULATED scanner (tests/helpers/fake-thor.cjs): the application asks
// first; "Keep open" keeps the window and the scan (for the close button and for Quit alike), "Cancel scans and exit" stops THOR and
// then leaves. The question is a native dialog, which cannot be driven from outside: the main process is given the answer instead.
// Needs the built app (npm run build); no real THOR.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launch, makeSandbox, sleep, waitFor } from './e2e-lib.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'helpers', 'fake-thor.cjs')
const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: '', threadBudget: 2, maxConcurrent: 1 } })
const fakeDir = path.join(sb.base, 'simthor')
fs.mkdirSync(fakeDir)
// The license check runs in a folder of its own (thorlab-probe-*) and ends at once; the scan runs for a minute unless it is stopped.
const wrapper = `#!/bin/sh\ncase "$*" in\n  *thorlab-probe-*) FAKE_MS=50 exec node ${JSON.stringify(fake)} "$@" ;;\nesac\nexec node ${JSON.stringify(fake)} "$@"\n`
for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(fakeDir, n), wrapper, { mode: 0o755 })
fs.writeFileSync(path.join(fakeDir, 'thor-lab-example.lic'), 'stand-in license file') // without one the first-run setup dialog opens
fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(sb.user, 'settings.json'), 'utf8')), thorDir: fakeDir }))
const evidence = path.join(sb.base, 'evidence')
fs.mkdirSync(evidence)

const { app, page } = await launch(sb, { env: { FAKE_MS: '60000' } })
const proc = app.process()
let exited = false
proc.once('exit', () => (exited = true))
const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
// The answer to "N scans are still running": 0 is Keep open, 1 is Cancel scans and exit. Every question asked is recorded.
const answer = (n) =>
  app.evaluate(({ dialog }, n) => {
    globalThis.__answer = n
    globalThis.__asked ??= []
    const reply = (...a) => {
      globalThis.__asked.push((a.length > 1 ? a[1] : a[0]).message)
      return globalThis.__answer
    }
    dialog.showMessageBox = async (...a) => ({ response: reply(...a), checkboxChecked: false })
    dialog.showMessageBoxSync = (...a) => reply(...a)
  }, n)
const asked = () => app.evaluate(() => globalThis.__asked ?? [])
const state = async (id) => (await page.evaluate(() => window.lab.runs())).find((r) => r.config.id === id)?.state

let ok = false
try {
  const r = await page.evaluate((e) => window.lab.start({ sourceHostname: 'WKS-QUIT', roots: [e], mappings: [], targetOs: 'auto', excludePaths: [] }), evidence)
  check(!!r.summary, `the scan was started (${r.issues.map((i) => i.message).join('; ')})`)
  const id = r.summary.config.id
  await waitFor(async () => (await state(id)) === 'Running', { label: 'running', timeout: 30000, interval: 300 })

  console.log('the close button, Keep open')
  await answer(0)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await sleep(1000)
  check((await asked()).length === 1 && (await asked())[0] === '1 scan is still running.', `the user was asked once: ${JSON.stringify(await asked())}`)
  check((await windows()) === 1, 'the window is still open')
  check((await state(id)) === 'Running', 'the scan still runs and the page still hears about it')

  console.log('Quit, Keep open')
  await app.evaluate(({ app }) => app.quit())
  await sleep(1000)
  check((await asked()).length === 2, 'Quit asks as well')
  check(!exited && (await windows()) === 1, 'the application and its window are still there')
  check((await state(id)) === 'Running', 'the scan still runs')

  console.log('the close button, Cancel scans and exit')
  await answer(1)
  const before = (await asked()).length
  // The simulated THOR stops at once, so the application can be gone before this call has its reply.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()).catch(() => undefined)
  await waitFor(() => exited, { label: 'the application to exit', timeout: 40000, interval: 300 })
  check(before === 2, 'nothing was asked in between')
  check(true, 'the application exited by itself after the scans had ended')
  const out = path.join(sb.results, fs.readdirSync(sb.results).find((d) => d.startsWith('WKS-QUIT_')))
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'run.json'), 'utf8'))
  check(manifest.state === 'Cancelled', `the scan is recorded as Cancelled (${manifest.state})`)
  check(fs.readFileSync(path.join(out, 'thor.jsonl'), 'utf8').includes('"SignalHandler"'), 'THOR was told to stop (it logged the signal)')
  ok = true
} catch (e) {
  console.error(e.message)
} finally {
  if (!exited) proc.kill('SIGKILL')
  // A stand-in left behind by a failed run belongs to this sandbox only.
  try {
    execFileSync('pkill', ['-f', sb.base])
  } catch {
    /* none left */
  }
  fs.rmSync(sb.base, { recursive: true, force: true })
}
console.log(ok ? 'PASSED' : 'FAILED')
process.exit(ok ? 0 : 1)
