// Real THOR Lite, real app (isolated user data): the license check finds file scan mode, the forms follow it, and scans run one at a
// time through to their results. Prints what it observed; screenshots go to SHOTS (default: a temp folder), not into the repository.
// Pointed at a full THOR folder with a Forensic Lab license it does the same in lab mode, for comparison (two scans then run together).
//   THOR_DIR=/path/to/thor-lite-folder node scripts/e2e-lite.mjs
// Needs the built app (npm run build). Scans ~/Downloads/OLD (long: for progress, the live connection and the queue) and
// ~/Downloads/demo-set (short: for the results).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HOME, THOR_DIR, assertClean, closeApp, go, launch, makeSandbox, runById, setSize, sleep, waitFor } from './e2e-lib.mjs'

const SHOTS = process.env.SHOTS ?? fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-lite-shots-'))
const sb = makeSandbox({ seedRealRun: false, settings: { threadBudget: 6 } })
const { app, page } = await launch(sb)
const shot = (name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
const out = { thorDir: THOR_DIR, shots: SHOTS }
const FINISHED = ['Completed', 'Completed with issues', 'Failed', 'Cancelled']
const text = (loc) => loc.innerText().then((t) => t.replace(/\n+/g, ' | '))

try {
  await setSize(app, 1366, 900)
  const info = await page.evaluate(() => window.lab.thorInfo(true))
  out.info = { version: info.version, lite: info.lite, scanMode: info.scanMode, capabilities: info.capabilities }
  const fileScan = info.scanMode === 'filescan'

  // 0. Scans: THOR Lite's free license carries a warning on the overview, a full license does not.
  await go(page, '#/scans')
  await sleep(1000)
  out.scansBanner = (await page.getByText('Free THOR Lite license').count()) ? await text(page.locator('.banner').first()) : undefined
  await shot('0-scans')
  if (!!info.lite !== (out.scansBanner !== undefined)) throw new Error(`the free-license warning on the Scans overview is ${out.scansBanner ? 'shown' : 'missing'} for ${info.lite ? 'THOR Lite' : 'a full THOR'}`)

  // 1. Settings: the edition, what the license covers, and the controls that follow from it.
  await go(page, '#/settings')
  await page.getByText('License accepted for this workstation').waitFor({ timeout: 120000 })
  const settings = page.locator('main')
  out.settings = {
    scanner: await text(page.locator('.status--ok').first()),
    licenseSection: await text(page.locator('section[aria-labelledby="s-License"]')),
    auditSection: await text(page.locator('section[aria-labelledby="s-Audit trail"]')),
    maxConcurrentDisabled: await page.getByLabel('Maximum concurrent scans').isDisabled(),
    maxConcurrentValue: await page.getByLabel('Maximum concurrent scans').inputValue(),
    auditCheckbox: await page.getByRole('checkbox', { name: /Write an audit trail for every scan/ }).count(),
    auditCheckboxDisabled: await page.getByRole('checkbox', { name: /Write an audit trail for every scan/ }).isDisabled()
  }
  await page.getByRole('button', { name: /Details/ }).first().click()
  out.settings.details = await text(page.locator('section[aria-labelledby="s-Scanner"]'))
  await shot('1-settings')
  void settings

  // 2. New scan: file scan mode explained, original locations and the audit trail switched off (with the reason), a name instead of a host name.
  await go(page, '#/new')
  if (fileScan) await page.getByText('File scan mode').waitFor({ timeout: 20000 })
  await page.getByRole('button', { name: 'Advanced' }).click()
  out.newScan = {
    banner: (await page.locator('.banner').count()) ? await text(page.locator('.banner').first()) : undefined,
    originalLocationsSection: await page.locator('#sec-map').count(),
    addLocationDisabled: await page.getByRole('button', { name: 'Add original location' }).isDisabled(),
    sourceHeading: await text(page.locator('#sec-source')),
    nameField: await page.getByLabel('Name for this scan').count(),
    hostField: await page.getByLabel('Source host name or evidence label').count(),
    auditOption: await page.getByRole('checkbox', { name: 'Write an audit trail' }).count(),
    auditOptionDisabled: await page.getByRole('checkbox', { name: 'Write an audit trail' }).isDisabled(),
    sizePlaceholder: await page.getByLabel(/File size limit/).getAttribute('placeholder'),
    osHelp: await text(page.locator('#adv-body .field').first())
  }
  await shot('2-new-scan')
  assertClean(page, 'new scan')

  // 3. A long scan (A) and a second one (B) behind it: the second has to wait, because THOR runs one scan at a time without lab mode.
  const draft = (name, dir) => ({ sourceHostname: name, roots: [dir], mappings: [], targetOs: 'auto', excludePaths: [] })
  const a = (await page.evaluate((d) => window.lab.start(d), draft('LITE-BIG', path.join(HOME, 'Downloads', 'OLD')))).summary
  const b = (await page.evaluate((d) => window.lab.start(d), draft('LITE-DEMO', path.join(HOME, 'Downloads', 'demo-set')))).summary
  out.config = { mode: a.config.mode, rewriteHostname: a.config.rewriteHostname, auditTrail: a.config.auditTrail, threads: a.config.threads, stateOfB: (await runById(page, b.config.id)).state }
  out.commandA = (await page.evaluate((i) => window.lab.command(i), a.config.id)).replace(/"?[^ ]*results[^ ]*\//g, '<results>/')

  await waitFor(async () => (await runById(page, a.config.id)).state === 'Running', { label: 'scan A running', timeout: 60000 })
  const samples = []
  const t0 = Date.now()
  while (Date.now() - t0 < 40000) {
    const r = await runById(page, a.config.id)
    const w = await page.evaluate((i) => window.lab.workers(i), a.config.id).catch(() => undefined)
    samples.push({ s: Math.round((Date.now() - t0) / 1000), state: r.state, control: r.resources?.control, percent: r.progress.percent, completed: r.progress.completed, total: r.progress.total, phase: r.progress.phase, workers: w ? `${w.workers.length} (${w.source}, skip: ${w.canSkip})` : '-', mem: r.resources?.memoryMiB, cpu: r.resources?.cpuCores, bState: (await runById(page, b.config.id)).state })
    if (samples.length === 4) {
      await go(page, '#/scans')
      await sleep(800)
      await shot('3-scans-running-and-queued')
      await go(page, `#/scans/${a.config.id}/activity`)
      await sleep(1500)
      await shot('4-run-activity')
    }
    await sleep(2500)
  }
  out.samplesOfA = samples
  // The live connection to THOR (command channel): what the workers are doing with task ids, a CPU budget change that reaches the
  // running scan, and skipping one element.
  const wsnap = await page.evaluate((i) => window.lab.workers(i), a.config.id)
  out.live = { workersSource: wsnap?.source, canSkip: wsnap?.canSkip, busyWorkers: wsnap?.workers.length, control: (await runById(page, a.config.id)).resources?.control }
  const cfgNow = await page.evaluate(() => window.lab.getSettings())
  const limitBefore = (await runById(page, a.config.id)).resources?.cpuLimit
  await page.evaluate((c) => window.lab.setSettings({ ...c, threadBudget: 3 }), cfgNow)
  await waitFor(async () => (await runById(page, a.config.id)).resources?.cpuLimit !== limitBefore, { label: 'the CPU limit of the running scan to change', timeout: 15000, interval: 500 }).catch(() => undefined)
  out.live.cpuLimit = { before: limitBefore, afterBudgetOf3: (await runById(page, a.config.id)).resources?.cpuLimit }
  await page.evaluate((c) => window.lab.setSettings(c), cfgNow)
  const target = wsnap?.workers.map((w) => w.levels[0]).find((l) => l?.taskId)
  if (target) {
    out.live.skip = await page.evaluate(([i, t]) => window.lab.skip(i, t), [a.config.id, target.taskId])
    out.live.skippedElement = target.element
  }
  out.bQueuedWhileARan = samples.every((s) => s.bState === 'Queued')
  await go(page, `#/scans/${a.config.id}/findings`)
  assertClean(page, 'scan A')

  // 4. Cancel A: B starts only afterwards, and runs through.
  await page.evaluate((i) => window.lab.cancel(i), a.config.id)
  await waitFor(async () => FINISHED.includes((await runById(page, a.config.id)).state), { label: 'scan A ended', timeout: 90000 })
  const aEnded = Date.now()
  out.stateA = (await runById(page, a.config.id)).state
  await waitFor(async () => (await runById(page, b.config.id)).state !== 'Queued', { label: 'scan B started', timeout: 60000 })
  out.bStartedAfterAEnded = Date.now() >= aEnded
  await waitFor(async () => FINISHED.includes((await runById(page, b.config.id)).state), { label: 'scan B finished', timeout: 240000 })
  const rb = await runById(page, b.config.id)
  out.stateB = rb.state
  out.countsB = rb.counts
  out.issueCountB = rb.issueCount
  out.thorVersionB = rb.thorVersion
  out.progressB = { percent: rb.progress.percent, completed: rb.progress.completed, total: rb.progress.total, reporting: rb.progress.reporting }
  out.filesB = Object.fromEntries(fs.readdirSync(rb.config.outputDir).map((f) => [f, fs.statSync(path.join(rb.config.outputDir, f)).size]))
  out.issuesB = (await page.evaluate((i) => window.lab.issues(i), b.config.id)).map((i) => `${i.origin}/${i.level}/${i.module ?? ''}: ${i.message}`.slice(0, 160))
  const sev = await page.evaluate((i) => window.lab.findings(i, { offset: 0, limit: 5, sort: 'score', dir: 'desc' }), b.config.id)
  out.topFindings = sev.rows.map((r) => `${r.severity} ${r.score ?? ''} ${r.name} (${r.topRule ?? ''})`)
  const detail = sev.rows[0] ? await page.evaluate(([i, s]) => window.lab.finding(i, s), [b.config.id, sev.rows[0].seq]) : undefined
  out.firstFindingReasons = detail?.row.reasonCount

  await go(page, `#/scans/${b.config.id}/config`)
  await sleep(1200)
  out.configTab = await text(page.locator('.tabcols'))
  await shot('5-config-tab')
  await go(page, `#/scans/${b.config.id}/findings`)
  await sleep(1200)
  await shot('6-findings')
  assertClean(page, 'scan B')
  console.log(JSON.stringify(out, null, 2))
} catch (e) {
  console.log(JSON.stringify(out, null, 2))
  console.error('FAILED:', e.message)
  process.exitCode = 1
} finally {
  await closeApp(app, page)
}
