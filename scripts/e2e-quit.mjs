// Closing the window or quitting while a scan runs, against a SIMULATED scanner (tests/helpers/fake-thor.cjs): the application asks
// first; "Keep open" keeps the window and the scan (for the close button and for Quit alike), "Cancel scans and exit" stops THOR and
// then leaves. The question is a native dialog, which cannot be driven from outside: the main process is given the answer instead.
// Needs the built app (npm run build); no real THOR.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launch, makeSandbox, sleep, standInThorFolder, waitFor } from './e2e-lib.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: '', threadBudget: 2, maxConcurrent: 1 } })
const fakeDir = standInThorFolder(path.join(sb.base, 'simthor'))
fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(sb.user, 'settings.json'), 'utf8')), thorDir: fakeDir }))
const evidence = path.join(sb.base, 'evidence')
fs.mkdirSync(evidence)

let { app, page } = await launch(sb, { env: { FAKE_MS: '60000' } })
let proc = app.process()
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
  // SIGINT on macOS and Linux, Stop over the command channel on Windows (which has no such signal for a child process).
  check(/"SignalHandler"|Stop requested via command pipe/.test(fs.readFileSync(path.join(out, 'thor.jsonl'), 'utf8')), 'THOR was told to stop (it logged the signal or the Stop)')

  // Workflows (bash commands, so not on Windows): a run that waits for a decision is named; a cleanup command that hangs does not keep the
  // application open for ever, and no scan starts while it closes (audit M-44, L-59).
  if (process.platform !== 'win32') {
    ;({ app, page } = await launch(sb, { env: { FAKE_MS: '60000' } }))
    proc = app.process()
    exited = false
    proc.once('exit', () => (exited = true))
    const cmd = (id, title, script, extra = {}) => ({ id, key: id, kind: 'command', title, config: { shell: 'bash', script, inputs: [], outputs: [], timeoutMin: 5, checks: { exitCodes: [0] } }, retry: { count: 0, delaySec: 0 }, onFailure: 'stop', ...extra })
    const wf = (id, name, steps, cleanup = []) => ({ format: 'thor-ui-workflow', schema: 1, id, name, description: '', parameters: [], steps, cleanup, createdAt: '2026-11-14T10:00:00.000Z', updatedAt: '2026-11-14T10:00:00.000Z' })
    const flow = (id) => page.evaluate((id) => window.lab.workflowRun(id), id).then((v) => v?.run)
    const pidFile = path.join(sb.base, 'cleanup.pid')
    await page.evaluate((d) => window.lab.saveWorkflow(d), wf('e2ewaits', 'E2E waits', [cmd('check', 'Check the share', 'exit 1', { onFailure: 'pause' })]))
    await page.evaluate((d) => window.lab.saveWorkflow(d), wf('e2ehangs', 'E2E hangs', [cmd('copy', 'Copy', 'sleep 60')], [{ ...cmd('unmount', 'Unmount', `echo $$ > ${JSON.stringify(pidFile)}; exec sleep 60`), when: ['success', 'failure', 'cancelled'], undoes: [] }]))
    const waits = await page.evaluate(() => window.lab.startWorkflow('e2ewaits', {}, {}))
    await waitFor(async () => (await flow(waits.runId))?.status === 'needs-attention', { label: 'the first workflow to wait', timeout: 15000, interval: 200 })

    console.log('a workflow waits for a decision, Keep open')
    await answer(0)
    await app.evaluate(({ app }) => app.quit())
    await sleep(800)
    check((await asked()).at(-1) === 'The workflow “E2E waits” waits for your decision.', `the question names the run that waits: ${JSON.stringify((await asked()).at(-1))}`)
    check(!exited && (await windows()) === 1, 'Keep open keeps the application')

    console.log('a workflow runs, Stop and exit; its cleanup hangs')
    const hangs = await page.evaluate(() => window.lab.startWorkflow('e2ehangs', {}, {}))
    await waitFor(async () => (await flow(hangs.runId))?.nodes[0].status === 'running', { label: 'the second workflow to run', timeout: 15000, interval: 200 })
    await answer(1)
    await app.evaluate(({ app }) => app.quit())
    await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim() !== '', { label: 'the cleanup command to start', timeout: 20000, interval: 200 })
    const pid = Number(fs.readFileSync(pidFile, 'utf8'))
    check((await asked()).at(-1) === '1 workflow is still running.', `the question was about the running workflow: ${JSON.stringify((await asked()).at(-1))}`)
    check((await flow(waits.runId))?.status === 'stopped', 'Stop and exit stopped the run that waited too')
    const refused = await page.evaluate((e) => window.lab.start({ sourceHostname: 'WKS-LATE', roots: [e], mappings: [], targetOs: 'auto', excludePaths: [] }).then(() => 'started', (err) => String(err)), evidence)
    check(/THOR UI is closing: no new scan starts/.test(refused), `no scan starts while the application closes (${refused})`)
    await sleep(1000)
    check(!exited, 'the application waits for the cleanup')

    console.log('trying to leave again: Exit now')
    // This answer comes after a moment, so that the question can be read before the application is gone.
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async (...a) => {
        globalThis.__asked.push((a.length > 1 ? a[1] : a[0]).message)
        await new Promise((r) => setTimeout(r, 1500))
        return { response: 1, checkboxChecked: false }
      }
    })
    const before2 = (await asked()).length
    await app.evaluate(({ app }) => app.quit()).catch(() => undefined)
    await waitFor(async () => (await asked().catch(() => [])).length > before2, { label: 'the question about what has not ended', timeout: 5000, interval: 100 })
    check((await asked()).at(-1) === '1 workflow has not ended yet.', `another attempt to leave asks at once whether to exit now: ${JSON.stringify((await asked()).at(-1))}`)
    await waitFor(() => exited, { label: 'the application to exit after Exit now', timeout: 20000, interval: 200 })
    check(true, 'Exit now leaves although the cleanup command still ran')
    let alive = true
    for (let t = 0; t < 20 && alive; t++) {
      try {
        process.kill(pid, 0)
        await sleep(100)
      } catch {
        alive = false
      }
    }
    check(!alive, 'the hanging cleanup command was ended when the application exited')
  }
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
