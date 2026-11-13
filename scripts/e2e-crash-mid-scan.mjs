// THOR UI killed while a scan runs, against a SIMULATED scanner (tests/helpers/fake-thor.cjs): THOR keeps scanning. At the next start
// the scan is not called interrupted: it is Running and followed, the scan page says that THOR kept running, it cannot be deleted while
// THOR writes into its folder, and Cancel stops THOR. On Windows THOR ends with THOR UI (see below), and the scan is Interrupted at the
// next start. Needs the built app (npm run build); no real THOR.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { closeApp, go, launch, makeSandbox, sleep, standInThorFolder, waitFor } from './e2e-lib.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: '', threadBudget: 2, maxConcurrent: 1 } })
const fakeDir = standInThorFolder(path.join(sb.base, 'simthor'))
fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(sb.user, 'settings.json'), 'utf8')), thorDir: fakeDir }))
const evidence = path.join(sb.base, 'evidence')
fs.mkdirSync(evidence)

let ok = false
let app, page, pid
try {
  ;({ app, page } = await launch(sb, { env: { FAKE_MS: '60000' } }))
  const r = await page.evaluate((e) => window.lab.start({ sourceHostname: 'WKS-CRASH', roots: [e], mappings: [], targetOs: 'auto', excludePaths: [] }), evidence)
  const id = r.summary.config.id
  await waitFor(async () => (await page.evaluate((id) => window.lab.runs(), id)).find((x) => x.config.id === id)?.state === 'Running', { label: 'running', timeout: 30000, interval: 300 })
  await sleep(500)
  pid = JSON.parse(fs.readFileSync(path.join(r.summary.config.outputDir, 'run.json'), 'utf8')).thorPid
  check(Number.isInteger(pid) && alive(pid), `THOR's process id is in run.json (${pid})`)

  console.log('THOR UI is killed')
  const main = app.process()
  if (process.platform === 'win32') {
    // On Windows the process Playwright starts is not the application itself: its main process is a child with the same command line
    // (and THOR's stand-in another child, which must live on). The main process is ended as a crash would end it.
    const children = execFileSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter 'ParentProcessId=${main.pid}' | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.CommandLine }`], { encoding: 'utf8' })
    const real = children.split(/\r?\n/).filter((l) => /electron\.exe/i.test(l) && !/--type=/.test(l) && !/fake-thor/.test(l)).map((l) => Number(l.split(' ')[0]))
    for (const p of real) process.kill(p)
    await waitFor(() => real.every((p) => !alive(p)), { label: 'the app to die', timeout: 10000, interval: 100 })
  }
  main.kill('SIGKILL')
  await waitFor(() => main.exitCode !== null || main.signalCode !== null, { label: 'the app to die', timeout: 10000, interval: 100 })
  await sleep(1000)
  if (process.platform === 'win32') {
    // On Windows THOR does not outlive THOR UI: Node starts child processes in a job object that Windows closes, ending the processes in
    // it, when the app's process ends. The next start must then call the scan interrupted and not follow a THOR that is gone.
    const ended = await waitFor(() => !alive(pid), { label: 'THOR to end with THOR UI', timeout: 10000, interval: 200 }).catch(() => false)
    check(ended, 'on Windows THOR ended with THOR UI')
    console.log('THOR UI is started again')
    ;({ app, page } = await launch(sb, { env: { FAKE_MS: '60000' } }))
    const run = (await page.evaluate(() => window.lab.runs())).find((x) => x.config.id === id)
    check(run?.state === 'Interrupted' && !run.detached, `the scan is Interrupted, not followed (${run?.state})`)
    ok = true
  } else {
    check(alive(pid), 'THOR is still scanning')

    console.log('THOR UI is started again')
    ;({ app, page } = await launch(sb, { env: { FAKE_MS: '60000' } }))
    const run = (await page.evaluate(() => window.lab.runs())).find((x) => x.config.id === id)
    check(run?.state === 'Running' && run.detached === true, `the scan is Running and followed, not Interrupted (${run?.state})`)
    await go(page, `#/scans/${id}`)
    await sleep(600)
    const text = await page.evaluate(() => document.querySelector('main')?.textContent ?? '')
    check(/THOR kept running when THOR UI closed/.test(text), 'the scan page says that THOR kept running')
    const del = await page.evaluate((id) => window.lab.remove(id), id)
    check(del.ok === false && fs.existsSync(r.summary.config.outputDir), `it cannot be deleted while THOR writes into its folder (${del.error})`)

    console.log('Cancel')
    await page.evaluate((id) => window.lab.cancel(id), id)
    await waitFor(async () => (await page.evaluate(() => window.lab.runs())).find((x) => x.config.id === id)?.state === 'Cancelled', { label: 'Cancelled', timeout: 30000, interval: 300 })
    check(!alive(pid), 'THOR was stopped and the scan is Cancelled')
    check(JSON.parse(fs.readFileSync(path.join(r.summary.config.outputDir, 'run.json'), 'utf8')).state === 'Cancelled', 'run.json says Cancelled')
    ok = true
  }
} catch (e) {
  console.error(e.message)
} finally {
  if (app) await closeApp(app, page).catch(() => undefined)
  if (pid && alive(pid)) process.kill(pid, 'SIGKILL')
  try {
    execFileSync('pkill', ['-f', sb.base])
  } catch {
    /* none left */
  }
  fs.rmSync(sb.base, { recursive: true, force: true })
}
console.log(ok ? 'PASSED' : 'FAILED')
process.exit(ok ? 0 : 1)
