// Screenshots of workflows for the README, from a REAL THOR run on the demo disk images (scripts/make-demo-images.mjs, macOS): the demo
// workflow is imported, started, five images are chosen, each is mounted read-only with hdiutil, scanned and published, the damaged one fails
// to mount and is skipped. It also checks what THOR reported for each image, so the demo folder's README stays true.
//   npm run build && THOR_DIR=<THOR folder with a license for this workstation> node scripts/capture-workflows.mjs
// SHOTS=<folder> saves the screenshots elsewhere than docs/screenshots/.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { closeApp, go, launch, makeSandbox, root, setSize, sleep, waitFor } from './e2e-lib.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

if (process.platform !== 'darwin') {
  console.error('The demo images are mounted with hdiutil: macOS only.')
  process.exit(1)
}
const THOR = process.env.THOR_DIR ?? path.join(os.homedir(), 'Downloads', 'thor11-macos-tp')
const SHOTS = process.env.SHOTS ?? path.join(root, 'docs', 'screenshots')
fs.mkdirSync(SHOTS, { recursive: true })
const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: THOR, threadBudget: 4, maxConcurrent: 1 } })
// The images go to a folder with a plain name, so the paths in the screenshots read well.
const images = path.join(sb.base, 'Case 2026-117')
execFileSync('node', [path.join(root, 'scripts', 'make-demo-images.mjs'), images], { stdio: 'ignore' })
const mountedHere = () => execFileSync('hdiutil', ['info'], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(sb.base))

const { app, page } = await launch(sb)
await setSize(app, 1366, 860)
const shot = async (name) => {
  await sleep(400)
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
  console.log(`  shot ${name}`)
}
const runView = (id) => page.evaluate((id) => window.lab.workflowRun(id), id)
let ok = false
try {
  await page.evaluate(() => window.lab.thorInfo(true, true))
  // Import the workflow the script wrote, through the native dialog given its answer.
  const file = path.join(images, 'process-demo-images.thor-workflow.json')
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] })
  }, file)
  await go(page, '#/workflows')
  await page.getByRole('button', { name: 'Import' }).click()
  await page.getByText(/Imported “Demo: process disk images”/).waitFor({ timeout: 5000 })
  const list = await page.evaluate(() => window.lab.workflows())
  const def = list.entries.find((e) => e.definition.name === 'Demo: process disk images').definition

  // The editor, with the mount command and with the scan step selected.
  await go(page, `#/workflows/${def.id}`)
  await page.locator('.wf-loop .wf-step__main', { hasText: 'Mount the image read-only' }).click()
  await shot('41-workflow-editor-command')
  await page.locator('.wf-loop .wf-step__main', { hasText: 'Scan the image' }).click()
  await shot('42-workflow-editor-scan')

  // Start: the parameters, then the choice of items.
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await page.locator('.dialog').waitFor()
  await shot('43-workflow-start')
  await page.locator('.dialog').getByRole('button', { name: 'Start' }).click()
  await page.locator('.wf-choose').waitFor({ timeout: 20000 })
  await shot('44-workflow-choose-items')
  await page.getByRole('button', { name: /Process 6 items/ }).click()
  const runId = decodeURIComponent(page.url().split('#/workflow-runs/')[1].split('?')[0])

  // While it runs: the item being scanned, the others pending.
  await waitFor(async () => (await runView(runId))?.run.nodes[1].items?.some((i) => i.steps[1].status === 'running'), { timeout: 120000, interval: 500, label: 'a scan running' })
  await sleep(1500)
  await shot('45-workflow-run-active')
  await waitFor(async () => ['completed', 'completed-with-failures', 'failed', 'stopped'].includes((await runView(runId))?.run.status), { timeout: 900000, interval: 2000, label: 'run end' })
  const view = await runView(runId)
  check(view.run.status === 'completed-with-failures', `the run ends with failures (${view.run.status})`)
  const items = view.run.nodes[1].items
  check(items.map((i) => `${i.label}:${i.status}`).join(', ') === 'LAPTOP-SALES-04.dd:completed, SRV-WEB-01.dd:completed, WKS-ACCT-01.dd:completed, WKS-DEV-03.dd:completed, WKS-HR-02.dd:completed, WKS-OLD-05.dd:skipped', 'the damaged image is skipped, the others are completed')
  check(mountedHere().length === 0, 'every image was detached again')
  const scans = (await page.evaluate(() => window.lab.runs())).filter((s) => s.config.origin?.workflowRunId === runId)
  const counts = Object.fromEntries(scans.map((s) => [s.config.sourceHostname, s.counts]))
  console.log('      findings:', JSON.stringify(counts))
  check(counts['SRV-WEB-01'].Warning === 3 && counts['SRV-WEB-01'].Alert === 0, 'SRV-WEB-01: three Warnings, the two webshells and the log line that calls one')
  check(counts['WKS-DEV-03'].Alert === 1 && counts['WKS-DEV-03'].Warning === 1, 'WKS-DEV-03: an Alert and a Warning')
  for (const clean of ['WKS-ACCT-01', 'WKS-HR-02', 'LAPTOP-SALES-04']) check(counts[clean].Alert + counts[clean].Warning === 0, `${clean}: no Alerts or Warnings`)
  check(fs.readdirSync(path.join(images, 'published-reports')).length === 5, 'five reports were published')

  // The finished run: the open action for the damaged image, and one image opened with its steps.
  await page.reload()
  await page.waitForSelector('.wf-outstanding')
  const dev = items.findIndex((i) => i.label === 'WKS-DEV-03.dd')
  await page.locator('.wf-item__head').nth(dev).click()
  await shot('46-workflow-run-done')
  await page.locator('.wf-item').nth(dev).locator('.wf-exec__head', { hasText: 'Mount the image read-only' }).click()
  await page.locator('.wf-item').nth(dev).locator('.wf-exec__head', { hasText: 'Scan the image' }).click()
  await page.locator('.wf-item').nth(dev).locator('summary', { hasText: 'Command and inputs' }).click()
  await page.locator('.wf-item').nth(dev).scrollIntoViewIfNeeded()
  await shot('47-workflow-run-item')

  // The scans of the run on the Scans page, with the Workflow label; and the list of workflows with its history.
  await go(page, `#/scans?workflowRun=${encodeURIComponent(runId)}`)
  await shot('48-workflow-scans')
  await go(page, '#/workflows')
  await shot('49-workflows')
  check(page.errors.length === 0, 'no renderer errors')
  ok = true
} catch (e) {
  console.log(e?.message ?? e)
} finally {
  for (const l of mountedHere()) {
    const dev = l.split(/\s+/)[0]
    if (dev.startsWith('/dev/')) execFileSync('hdiutil', ['detach', '-force', dev])
  }
  await closeApp(app, page).catch(() => app.close().catch(() => {}))
  fs.rmSync(sb.base, { recursive: true, force: true })
  console.log(ok ? 'PASSED' : 'FAILED')
  process.exit(ok ? 0 : 1)
}
