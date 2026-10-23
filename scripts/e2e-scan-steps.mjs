// REAL scanner (hostname ion.local and a Lab license in THOR_DIR): the steps a scan goes through before its first file is done, as the scan
// page and the Scans overview name them; then archiving and deleting scans through the interface. Run `npm run build` first.
//   THOR_DIR=~/Downloads/thor11-macos-tp node scripts/e2e-scan-steps.mjs
// DATA is the folder THOR scans (default /opt/homebrew/Cellar: enough files for each step to last a few seconds). The scan runs with a
// CPU budget of 4 threads and is cancelled once its counter moves. Deleting moves sandbox folders to the Trash; the script takes its own folders out of the
// Trash again afterwards. SHOTS (default: a folder in the system temp folder) is where the screenshots go.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assertClean, closeApp, go, launch, makeSandbox, runById, setSize, sleep, waitFor } from './e2e-lib.mjs'

const DATA = process.env.DATA ?? '/opt/homebrew/Cellar'
const SHOTS = process.env.SHOTS ?? fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-e2e-shots-'))
const TRASH = path.join(os.homedir(), '.Trash')
const sb = makeSandbox({ seedRealRun: false, settings: { threadBudget: 4, maxConcurrent: 1 } })

// A finished scan written as an earlier session of the app would have left it, for the scan page's own buttons.
const seeded = { id: 'e2e0seed', dir: path.join(sb.results, `WKS-SEEDED_20261023090000_e2e0seed`) }
fs.mkdirSync(seeded.dir)
const seededConfig = { id: seeded.id, sourceHostname: 'WKS-SEEDED', evidenceLabel: 'WKS-SEEDED', roots: [{ path: '/evidence' }], mappings: [], targetOs: 'auto', threads: 2, excludePaths: [], auditTrail: false, outputDir: seeded.dir, createdAt: '2026-10-23T09:00:00.000Z' }
fs.writeFileSync(path.join(seeded.dir, 'run.json'), JSON.stringify({ config: seededConfig, state: 'Completed', startedAt: seededConfig.createdAt, endedAt: '2026-10-23T09:01:00.000Z', partial: false, progress: { stale: true }, jsonPath: path.join(seeded.dir, 'thor.jsonl') }))
fs.writeFileSync(path.join(seeded.dir, 'thor.jsonl'), JSON.stringify({ type: 'THOR assessment', meta: { level: 'Warning', module: 'Filescan' }, subject: { path: '/evidence/a' }, reasons: [] }) + '\n')

const checks = []
const check = (ok, what) => {
  checks.push({ ok: !!ok, what })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
}
const trashed = []

let { app, page } = await launch(sb)
try {
  await setSize(app, 1440, 900)
  const started = await page.evaluate((d) => window.lab.start({ sourceHostname: 'WKS-STEPS', roots: [d], mappings: [], targetOs: 'auto', excludePaths: [], auditTrail: false }), DATA)
  const id = started.summary.config.id
  const t0 = Date.now()
  await go(page, `#/scans/${id}`)

  // Every change of the label next to the spinner, with what THOR reported at that moment.
  const seen = []
  const shotOverview = async (name) => {
    await go(page, '#/scans')
    const row = page.locator('tbody tr', { hasText: 'WKS-STEPS' })
    const meta = (await row.locator('.statuscell .meta').textContent().catch(() => ''))?.trim()
    // The line under the bar has to stay one line: a wrapped elapsed time ("1m" / "38s") is hard to read.
    const lines = await row.locator('.statuscell .meta').evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))).catch(() => 0)
    await row.screenshot({ path: path.join(SHOTS, `${name}-overview.png`) }).catch(() => undefined)
    await go(page, `#/scans/${id}`)
    return { meta, lines }
  }
  for (;;) {
    const r = await runById(page, id)
    const label = (await page.locator('.runstatus .status').textContent({ timeout: 2000 }).catch(() => ''))?.trim()
    if (label && label !== seen.at(-1)?.label) {
      const status = (await page.locator('.runstatus').textContent().catch(() => ''))?.replace(/\s+/g, ' ').trim()
      const entry = { label, at: ((Date.now() - t0) / 1000).toFixed(1), phase: r.progress.phase, completed: r.progress.completed, total: r.progress.total, status }
      seen.push(entry)
      console.log(`[step] +${entry.at}s ${label} | module ${entry.phase ?? '-'} ${entry.completed ?? '-'}/${entry.total ?? '-'} | ${status}`)
      await page.locator('.runhead').screenshot({ path: path.join(SHOTS, `${seen.length}-${label.replace(/\W+/g, '-')}-runpage.png`) })
      if (label !== 'Scanning' || seen.length === 1) entry.overview = await shotOverview(`${seen.length}-${label.replace(/\W+/g, '-')}`)
      if (entry.overview) console.log(`        overview: ${entry.overview.meta} (${entry.overview.lines} line${entry.overview.lines === 1 ? '' : 's'})`)
    }
    if (label === 'Scanning' && r.progress.completed > 0) break
    if (!['Starting', 'Running'].includes(r.state)) break
    if (Date.now() - t0 > 480_000) break
    await sleep(250)
  }
  const labels = seen.map((s) => s.label)
  console.log('[steps]', labels.join(' → '))
  const order = ['Starting THOR', 'Loading signatures', 'Counting files', 'Gathering file information', 'Scanning']
  check(labels.every((l) => order.includes(l)), 'only the known step names appear')
  check(labels.join() === order.filter((l) => labels.includes(l)).join(), 'the steps come in THOR’s order')
  for (const l of ['Loading signatures', 'Counting files', 'Gathering file information', 'Scanning']) check(labels.includes(l), `the scan page showed "${l}"`)
  const counting = seen.find((s) => s.label === 'Counting files')
  check(counting && !counting.total && /progress bar starts once THOR has the total/.test(counting.status), 'counting: no total yet, and the page says why the bar waits')
  check(counting?.overview?.meta.startsWith('Counting files'), 'the overview row says "Counting files"')
  const gathering = seen.find((s) => s.label === 'Gathering file information')
  check(gathering && gathering.total > 0 && !gathering.completed && /files to scan/.test(gathering.status) && /first batch/.test(gathering.status), 'gathering: the total is known, nothing is done, and the page says when the counter starts')
  check(gathering?.overview?.meta.startsWith('Gathering file info'), 'the overview row says "Gathering file info"')
  check(seen.every((s) => !s.overview || s.overview.lines === 1), 'the line under the bar in the overview stays one line at every step')
  check(!(await page.locator('.runstatus .progress--indeterminate').count()) && /%/.test(seen.at(-1).status), 'scanning: the bar is filled and the percentage shown')

  await page.evaluate((i) => window.lab.cancel(i), id)
  await waitFor(async () => (await runById(page, id)).state === 'Cancelled', { timeout: 60000, label: 'cancelled' })
  assertClean(page, 'steps')

  // ---- Archive from the overview, with Undo, and the Archived filter ----
  await go(page, '#/scans')
  const row = (host) => page.locator('tbody tr', { hasText: host })
  const chip = (name) => page.locator('.chips .chip', { hasText: name })
  check((await row('WKS-STEPS').locator('button[aria-label^="Archive scan WKS-STEPS"]').count()) === 1 && (await row('WKS-STEPS').locator('button[aria-label^="Delete scan WKS-STEPS"]').count()) === 1, 'an ended scan has Archive and Delete in its row')
  await page.locator('.scans .table').screenshot({ path: path.join(SHOTS, 'archive-0-before.png') })
  await row('WKS-STEPS').locator('button[aria-label^="Archive scan"]').click()
  await waitFor(async () => (await row('WKS-STEPS').count()) === 0, { timeout: 5000, label: 'row leaves All' })
  check(/Archived WKS-STEPS/.test(await page.locator('.scans__done').textContent()), 'a message says it was archived')
  check(/1/.test(await chip('Archived').textContent()), 'the Archived chip counts it')
  check(JSON.parse(fs.readFileSync(path.join((await runById(page, id)).config.outputDir, 'run.json'), 'utf8')).archivedAt, 'run.json has the archive mark')
  await page.locator('.scans').screenshot({ path: path.join(SHOTS, 'archive-1-message.png') })
  await page.locator('.scans__done .linkbtn', { hasText: 'Undo' }).click()
  await waitFor(async () => (await row('WKS-STEPS').count()) === 1, { timeout: 5000, label: 'undo brings it back' })
  check(true, 'Undo brings it back into the list')
  await row('WKS-STEPS').locator('button[aria-label^="Archive scan"]').click()
  await waitFor(async () => (await row('WKS-STEPS').count()) === 0, { timeout: 5000, label: 'archived again' })
  await chip('Archived').click()
  await waitFor(async () => (await row('WKS-STEPS').count()) === 1, { timeout: 5000, label: 'listed under Archived' })
  check((await row('WKS-STEPS').locator('button[aria-label^="Unarchive scan"]').count()) === 1, 'under Archived the row offers Unarchive')
  await page.locator('.scans').screenshot({ path: path.join(SHOTS, 'archive-2-archived-view.png') })
  assertClean(page, 'archive')

  // ---- Still archived after a restart ----
  await closeApp(app, page)
  ;({ app, page } = await launch(sb))
  await setSize(app, 1440, 900)
  await go(page, '#/scans')
  check((await row('WKS-STEPS').count()) === 0 && /1/.test(await chip('Archived').textContent()), 'still archived after a restart')

  // ---- Delete: the warning, keeping it, then to the Trash ----
  await chip('Archived').click()
  await row('WKS-STEPS').locator('button[aria-label^="Delete scan"]').click()
  const dialog = page.locator('.dialog')
  await waitFor(async () => /MB|KB|GB|bytes|B\)/.test((await dialog.textContent()) ?? ''), { timeout: 5000, label: 'size in the dialog' })
  const text = (await dialog.textContent()).replace(/\s+/g, ' ')
  console.log('[dialog]', text)
  const outputDir = (await runById(page, id)).config.outputDir
  check(/Delete the scan of WKS-STEPS\?/.test(text) && /goes to the Trash/.test(text) && text.includes(outputDir), 'the warning names the scan, the Trash and the folder')
  check((await dialog.locator('button', { hasText: 'Move to Trash' }).count()) === 1, 'the button says Move to Trash')
  check((await page.evaluate(() => document.activeElement?.textContent)) === 'Keep it', 'focus starts on Keep it')
  await dialog.screenshot({ path: path.join(SHOTS, 'delete-1-dialog.png') })
  await dialog.locator('button', { hasText: 'Keep it' }).click()
  check(fs.existsSync(outputDir) && (await row('WKS-STEPS').count()) === 1, 'Keep it keeps the scan and its folder')
  await row('WKS-STEPS').locator('button[aria-label^="Delete scan"]').click()
  await dialog.locator('button', { hasText: 'Move to Trash' }).click()
  await waitFor(async () => (await row('WKS-STEPS').count()) === 0, { timeout: 10000, label: 'row gone after delete' })
  const inTrash = path.join(TRASH, path.basename(outputDir))
  trashed.push(inTrash)
  check(!fs.existsSync(outputDir), 'the folder has left the results folder')
  check(process.platform !== 'darwin' || fs.existsSync(path.join(inTrash, 'run.json')), 'and is in the Trash')
  check(/Moved WKS-STEPS .* to the Trash/.test(await page.locator('.scans__done').textContent()), 'a message says where it went')
  check(!(await page.evaluate(() => window.lab.runs())).some((r) => r.config.id === id), 'the app no longer lists it')
  assertClean(page, 'delete')

  // ---- The scan page: Archive, Unarchive, and a Trash that will not take the folder ----
  await go(page, `#/scans/${seeded.id}`)
  await page.locator('.runhead__actions button', { hasText: /^Archive$/ }).click()
  await waitFor(async () => (await page.locator('.runhead__title .badge', { hasText: 'Archived' }).count()) === 1, { timeout: 5000, label: 'Archived badge' })
  check(true, 'the scan page shows Archived after Archive')
  await page.locator('.runhead').screenshot({ path: path.join(SHOTS, 'runpage-archived.png') })
  await page.locator('.runhead__actions button', { hasText: 'Unarchive' }).click()
  await waitFor(async () => (await page.locator('.runhead__title .badge', { hasText: 'Archived' }).count()) === 0, { timeout: 5000, label: 'badge gone' })
  check(true, 'and Unarchive takes it back')
  if (process.platform === 'darwin') {
    // An immutable folder can be neither moved nor emptied: the Trash fails, then deleting for good fails, then works once it may change.
    const { execFileSync } = await import('node:child_process')
    execFileSync('chflags', ['uchg', seeded.dir])
    try {
      await page.locator('.runhead__actions button', { hasText: 'Delete' }).click()
      await dialog.locator('button', { hasText: 'Move to Trash' }).click()
      await waitFor(async () => (await dialog.locator('button', { hasText: 'Delete for good' }).count()) === 1, { timeout: 10000, label: 'Delete for good offered' })
      const t2 = (await dialog.textContent()).replace(/\s+/g, ' ')
      console.log('[dialog after the Trash failed]', t2)
      check(/could not be moved to the Trash/.test(t2) && /cannot be undone/.test(t2), 'when the Trash fails, the dialog says so and that deleting for good cannot be undone')
      await dialog.screenshot({ path: path.join(SHOTS, 'delete-2-trash-failed.png') })
      await dialog.locator('button', { hasText: 'Delete for good' }).click()
      await waitFor(async () => /could not be deleted completely/.test((await dialog.textContent()) ?? ''), { timeout: 10000, label: 'delete error' })
      check(fs.existsSync(path.join(seeded.dir, 'run.json')), 'a failed delete for good leaves the scan, and says so')
    } finally {
      execFileSync('chflags', ['nouchg', seeded.dir])
    }
    await dialog.locator('button', { hasText: 'Delete for good' }).click()
    await waitFor(async () => (await page.evaluate(() => location.hash)) === '#/scans', { timeout: 10000, label: 'back on Scans' })
    check(!fs.existsSync(seeded.dir) && !fs.existsSync(path.join(TRASH, path.basename(seeded.dir))), 'deleted for good: not in the results folder, not in the Trash')
    await waitFor(async () => (await row('WKS-SEEDED').count()) === 0, { timeout: 5000, label: 'seeded row gone' })
    check(true, 'the scan page goes back to Scans, without the deleted scan')
  }
  assertClean(page, 'run page')
} catch (e) {
  console.log('ERROR', e?.message ?? e)
  checks.push({ ok: false, what: String(e?.message ?? e) })
} finally {
  await closeApp(app, page)
  // The sandbox's own folders only, found by their exact names.
  for (const t of trashed) if (t.startsWith(TRASH + path.sep) && /WKS-STEPS_\d{14}_[0-9a-f]{8}$/.test(t) && fs.existsSync(path.join(t, 'run.json'))) fs.rmSync(t, { recursive: true })
}
const failed = checks.filter((c) => !c.ok)
console.log(`\n${checks.length - failed.length} of ${checks.length} checks passed. Screenshots: ${SHOTS}. Sandbox: ${sb.base}`)
process.exit(failed.length ? 1 : 0)
