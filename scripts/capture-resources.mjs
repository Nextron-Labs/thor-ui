// Real THOR, real app: the CPU budget with one and with two scans, a live change of the budget, the resource figures in the table
// and the Resources tab with its memory and CPU charts, and the Open button. Scans run on system folders (read only).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { closeApp, assertClean, audit, go, launch, makeSandbox, runById, setSize, shot, sleep, summarizeAudit, waitFor } from './e2e-lib.mjs'

const cores = os.availableParallelism()
// A budget below all cores keeps this test from taking over the whole machine (it may be shared with someone's own scans).
const initialBudget = Math.min(8, cores)
const sb = makeSandbox({ seedRealRun: false, settings: { threadBudget: initialBudget, maxConcurrent: 2 } })
const { app, page } = await launch(sb)
const out = { cores }
const SHOTS = process.env.SHOTS_PREFIX ?? '_res-'
try {
  await setSize(app, 1366, 820)
  const start = (host, dir) => page.evaluate(([h, d]) => window.lab.start({ sourceHostname: h, roots: [d], mappings: [], targetOs: 'auto', excludePaths: [], auditTrail: false }), [host, dir])
  const A = (await start('WKS-ALPHA', '/Applications')).summary.config.id
  await go(page, '#/scans')
  await waitFor(async () => (await runById(page, A)).resources?.control === 'connected', { label: 'A connected', timeout: 60000 })
  const aRes = async () => (await runById(page, A)).resources
  // wait until the scan really works (the first seconds are start-up and file counting)
  await waitFor(async () => ((await runById(page, A)).progress.percent ?? 0) > 1 && ((await aRes()).cpuCores ?? 0) > 2, { label: 'A scanning', timeout: 120000 })
  await sleep(8000)
  out.soloA = { cpuCores: (await aRes()).cpuCores, memoryMiB: (await aRes()).memoryMiB, cpuLimit: (await aRes()).cpuLimit, threads: (await runById(page, A)).config.threads }
  await shot(page, `${SHOTS}scans-one`)
  assertClean(page, 'scans with one scan')

  const B = (await start('WKS-BRAVO', '/Library')).summary.config.id
  await waitFor(async () => (await runById(page, B)).resources?.control === 'connected', { label: 'B connected', timeout: 60000 })
  await waitFor(async () => ((await runById(page, B)).resources?.cpuCores ?? 0) > 2, { label: 'B scanning', timeout: 120000 })
  await sleep(15000)
  const both = async () => ({ a: await aRes(), b: (await runById(page, B)).resources })
  const shared = await both()
  out.shared = { aCpu: shared.a.cpuCores, bCpu: shared.b.cpuCores, sum: +(shared.a.cpuCores + shared.b.cpuCores).toFixed(1), limits: [shared.a.cpuLimit, shared.b.cpuLimit] }
  out.budgetBarText = await page.locator('.budget').innerText()
  await go(page, '#/scans')
  await sleep(1200)
  await shot(page, `${SHOTS}scans-two`)
  assertClean(page, 'scans with two scans')

  // change the budget from the Scans page and watch it reach both running scans
  const input = page.getByRole('textbox', { name: 'Threads' })
  const target = Math.max(2, Math.round(initialBudget / 2))
  await input.fill(String(target))
  await waitFor(async () => {
    const r = await both()
    return r.a.cpuLimit === Math.round((100 * target) / cores) && r.b.cpuLimit === Math.round((100 * target) / cores)
  }, { label: 'new limit on both scans', timeout: 15000 })
  out.afterBudgetChange = { target, limits: (await both() && [(await aRes()).cpuLimit, (await (async () => (await runById(page, B)).resources)()).cpuLimit]) }
  await sleep(500)
  out.budgetNote = await page.locator('.budget__status').innerText()
  await sleep(20000)
  const reduced = await both()
  out.reducedCpu = { a: reduced.a.cpuCores, b: reduced.b.cpuCores, sum: +(reduced.a.cpuCores + reduced.b.cpuCores).toFixed(1), allowed: +((target / cores) * cores).toFixed(1) }
  await shot(page, `${SHOTS}scans-budget-changed`)

  // the scan page: figures, live control, charts
  await go(page, `#/scans/${A}/activity`)
  await sleep(1500)
  await shot(page, `${SHOTS}resources-tab`)
  assertClean(page, 'resources tab')
  out.resourcesText = (await page.locator('.runbody:not([hidden])').innerText()).slice(0, 900)
  const chart = page.locator('.chart').first()
  await chart.scrollIntoViewIfNeeded()
  await sleep(300)
  await shot(page, `${SHOTS}resources-charts`)
  const box = await chart.boundingBox()
  if (box) {
    await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.5)
    await sleep(300)
    out.tooltip = await page.locator('.chart__tip').first().innerText().catch(() => '(no tooltip)')
    await shot(page, `${SHOTS}resources-hover`)
  }
  const a11y = summarizeAudit('resources tab', await audit(page))
  out.contrastFailures = a11y.failText.length + a11y.failCtl.length

  // the workers: what every thread is doing, and skipping one element without stopping the scan
  await go(page, `#/scans/${A}/activity`)
  await waitFor(async () => (await page.locator('table.workers tbody tr').count()) > 0, { label: 'workers table', timeout: 40000 })
  await sleep(1500)
  out.workerRows = await page.locator('table.workers tbody tr').count()
  out.workersHeading = await page.locator('#workers-h').innerText()
  out.workersBusy = await page.locator('.chartsection__head .meta').first().innerText()
  out.firstWorker = (await page.locator('table.workers tbody tr').first().innerText()).replace(/\n+/g, ' | ')
  await shot(page, `${SHOTS}activity-workers`)
  assertClean(page, 'workers table')
  const before = await runById(page, A)
  // Real THOR gets through small files in milliseconds, so an element is often gone before it is confirmed. Try the longest-running
  // ones until THOR accepts one; "already finished" is the answer the application gives for the others.
  out.skipAttempts = []
  for (let attempt = 0; attempt < 12; attempt++) {
    await go(page, `#/scans/${A}/activity`)
    await waitFor(async () => (await page.locator('table.workers tbody tr').count()) > 0, { label: 'workers table', timeout: 20000 })
    await page.locator('table.workers tbody tr').first().getByRole('button', { name: /^Skip \// }).click()
    await sleep(300)
    if (attempt === 0) {
      out.dialogText = (await page.getByRole('alertdialog').innerText()).replace(/\n+/g, ' | ')
      await shot(page, `${SHOTS}skip-dialog`)
    }
    await page.getByRole('button', { name: 'Skip element' }).click()
    await sleep(900)
    const banner = await page.locator('.banner').first().innerText().catch(() => '(none)')
    out.skipAttempts.push(banner)
    if (/^Skipping /.test(banner)) { out.outcomeBanner = banner; break }
  }
  const afterSkip = await runById(page, A)
  out.stateAfterSkip = afterSkip.state
  out.issuesAfterSkip = afterSkip.issueCount - before.issueCount
  await shot(page, `${SHOTS}activity-after-skip`)
  const skipFile = path.join(afterSkip.config.outputDir, 'skipped-elements.jsonl')
  out.skippedRecord = fs.existsSync(skipFile) ? JSON.parse(fs.readFileSync(skipFile, 'utf8').trim().split('\n').at(-1)) : '(no file)'
  await go(page, `#/scans/${A}/issues`)
  await sleep(800)
  await page.getByRole('button', { name: 'Details' }).first().click().catch(() => undefined)
  await sleep(400)
  out.skipIssueText = (await page.locator('.igroup', { hasText: 'skipped by the user' }).first().innerText().catch(() => '(not found)')).replace(/\n+/g, ' | ').slice(0, 600)
  await shot(page, `${SHOTS}issues-skipped`)
  assertClean(page, 'issues after skip')
  await sleep(4000)
  out.stillRunning = (await runById(page, A)).state

  await go(page, '#/scans')
  await page.getByRole('button', { name: 'Cancel scan WKS-ALPHA' }).click()
  await page.getByRole('button', { name: 'Cancel scan' }).last().click()
  await page.getByRole('button', { name: 'Cancel scan WKS-BRAVO' }).click()
  await page.getByRole('button', { name: 'Cancel scan' }).last().click()
  await waitFor(async () => ['Cancelled'].includes((await runById(page, A)).state) && ['Cancelled'].includes((await runById(page, B)).state), { label: 'both cancelled', timeout: 60000 })
  await sleep(800)
  out.afterEnd = { a: (await runById(page, A)).resources, b: (await runById(page, B)).resources }
  await go(page, '#/scans')
  await sleep(600)
  await shot(page, `${SHOTS}scans-finished`)
  out.openButton = await page.getByRole('link', { name: 'Open scan WKS-ALPHA' }).count()
  await page.getByRole('link', { name: 'Open scan WKS-ALPHA' }).click()
  await sleep(800)
  out.openedScanUrl = await page.evaluate(() => location.hash)
  await go(page, `#/scans/${A}/activity`)
  await sleep(1200)
  await shot(page, `${SHOTS}resources-finished`)
  assertClean(page, 'finished resources tab')
  console.log(JSON.stringify(out, null, 2))
} catch (e) {
  console.log(JSON.stringify(out, null, 2))
  console.error('FAILED:', e.message)
  process.exitCode = 1
} finally {
  await closeApp(app, page)
}
