// REAL scanner (hostname ion.local and a Lab license in THOR_DIR): the steps a scan goes through before its first file is done, as the scan
// page and the Scans overview name them; then archiving and deleting scans through the interface. Run `npm run build` first.
//   THOR_DIR=~/Downloads/thor11-macos-tp node scripts/e2e-scan-steps.mjs
// DATA is the folder THOR scans (default /opt/homebrew/Cellar: enough files for each step to last a few seconds). The scan runs with a
// CPU budget of 4 threads and is cancelled once its counter moves. Deleting removes the sandbox's own folders for good. SHOTS (default: a
// folder in the system temp folder) is where the screenshots go.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assertClean, closeApp, go, launch, makeSandbox, runById, setSize, sleep, waitFor } from './e2e-lib.mjs'

const DATA = process.env.DATA ?? '/opt/homebrew/Cellar'
const SHOTS = process.env.SHOTS ?? fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-e2e-shots-'))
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

  // ---- The row: Open on the right, Delete furthest from it and red under the pointer; the size of the results folder ----
  await go(page, '#/scans')
  const row = (host) => page.locator('tbody tr', { hasText: host })
  const chip = (name) => page.locator('.chips .chip', { hasText: name })
  const actions = await row('WKS-STEPS').locator('.actions > *').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')?.replace(/ (scan|for) .*/, '') ?? e.className))
  console.log('[row actions]', actions.join(' | '))
  check(actions.join() === 'Delete,Archive,Open results folder,Open', 'the row has Delete, Archive, the folder and Open, with Open on the right')
  const del = row('WKS-STEPS').locator('button[aria-label^="Delete scan"]')
  const alert = await page.evaluate(() => {
    const el = document.createElement('span')
    el.style.color = 'var(--alert)'
    document.body.append(el)
    const c = getComputedStyle(el).color
    el.remove()
    return c
  })
  const before = await del.evaluate((el) => getComputedStyle(el).color)
  await del.hover()
  await sleep(300)
  const hovered = await del.evaluate((el) => getComputedStyle(el).color)
  check(before !== alert && hovered === alert, `Delete turns red under the pointer (${before} → ${hovered})`)
  await row('WKS-STEPS').screenshot({ path: path.join(SHOTS, 'row-delete-hover.png') })
  await page.mouse.move(0, 0)
  const runDir = (await runById(page, id)).config.outputDir
  const actual = fs.readdirSync(runDir).reduce((sum, f) => sum + fs.statSync(path.join(runDir, f)).size, 0)
  const shown = (await row('WKS-STEPS').locator('td').nth(6).textContent()).trim()
  const [, num, unit] = /^([\d.]+) (B|KB|MB|GB)$/.exec(shown) ?? []
  const shownBytes = Number(num) * { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }[unit]
  check(shownBytes > 0 && Math.abs(shownBytes - actual) / actual < 0.15, `the Size column shows the results folder (${shown}; ${actual} bytes on disk)`)
  for (const [w, h] of [[1280, 800], [1440, 900]]) {
    await setSize(app, w, h)
    await page.locator('.scans .table').screenshot({ path: path.join(SHOTS, `table-${w}.png`) })
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    check(overflow <= 0, `no horizontal scrolling at ${w} x ${h}`)
  }

  // ---- Archive from the overview, with Undo, and the Archived filter ----
  await row('WKS-STEPS').locator('button[aria-label^="Archive scan"]').click()
  await waitFor(async () => (await row('WKS-STEPS').count()) === 0, { timeout: 5000, label: 'row leaves All' })
  check(/Archived WKS-STEPS/.test(await page.locator('.scans__done').textContent()), 'a message says it was archived')
  check(/1/.test(await chip('Archived').textContent()), 'the Archived chip counts it')
  check(JSON.parse(fs.readFileSync(path.join(runDir, 'run.json'), 'utf8')).archivedAt, 'run.json has the archive mark')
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

  // ---- The delete question offers Archive instead ----
  const dialog = page.locator('.dialog')
  await row('WKS-SEEDED').locator('button[aria-label^="Delete scan"]').click()
  await dialog.locator('.linkbtn', { hasText: 'archive it instead' }).click()
  await waitFor(async () => (await row('WKS-SEEDED').count()) === 0 && (await dialog.count()) === 0, { timeout: 5000, label: 'archived instead' })
  check(/Archived WKS-SEEDED/.test(await page.locator('.scans__done').textContent()) && fs.existsSync(seeded.dir), '"archive it instead" archives the scan and deletes nothing')
  await page.locator('.scans__done .linkbtn', { hasText: 'Undo' }).click()
  await waitFor(async () => (await row('WKS-SEEDED').count()) === 1, { timeout: 5000, label: 'seeded back' })

  // ---- Delete: the warning, keeping it, then for good ----
  await chip('Archived').click()
  await row('WKS-STEPS').locator('button[aria-label^="Delete scan"]').click()
  await waitFor(async () => /\d (B|KB|MB|GB)\)/.test((await dialog.textContent()) ?? ''), { timeout: 5000, label: 'size in the dialog' })
  const text = (await dialog.textContent()).replace(/\s+/g, ' ')
  console.log('[dialog]', text)
  check(/Delete the scan of WKS-STEPS for good\?/.test(text) && /It cannot be undone/.test(text) && text.includes(runDir), 'the warning names the scan and the folder and says it cannot be undone')
  check(!/trash|recycle|bin\b/i.test(text), 'the warning says nothing of a Trash')
  check(!/archive it instead/.test(text), 'an archived scan is not offered Archive again')
  check((await dialog.locator('button', { hasText: 'Delete permanently' }).count()) === 1, 'the button says Delete permanently')
  check((await page.evaluate(() => document.activeElement?.textContent)) === 'Keep it', 'focus starts on Keep it')
  await dialog.screenshot({ path: path.join(SHOTS, 'delete-1-dialog.png') })
  await dialog.locator('button', { hasText: 'Keep it' }).click()
  check(fs.existsSync(runDir) && (await row('WKS-STEPS').count()) === 1, 'Keep it keeps the scan and its folder')
  await row('WKS-STEPS').locator('button[aria-label^="Delete scan"]').click()
  await dialog.locator('button', { hasText: 'Delete permanently' }).click()
  await waitFor(async () => (await row('WKS-STEPS').count()) === 0, { timeout: 10000, label: 'row gone after delete' })
  check(!fs.existsSync(runDir), 'the folder is gone')
  check(/Deleted WKS-STEPS/.test(await page.locator('.scans__done').textContent()), 'a message says it was deleted')
  check(!(await page.evaluate(() => window.lab.runs())).some((r) => r.config.id === id), 'the app no longer lists it')
  assertClean(page, 'delete')

  // ---- The scan page: Archive, Unarchive, a deletion that fails, then works ----
  await go(page, `#/scans/${seeded.id}`)
  await page.locator('.runhead__actions button', { hasText: /^Archive$/ }).click()
  await waitFor(async () => (await page.locator('.runhead__title .badge', { hasText: 'Archived' }).count()) === 1, { timeout: 5000, label: 'Archived badge' })
  check(true, 'the scan page shows Archived after Archive')
  await page.locator('.runhead').screenshot({ path: path.join(SHOTS, 'runpage-archived.png') })
  await page.locator('.runhead__actions button', { hasText: 'Unarchive' }).click()
  await waitFor(async () => (await page.locator('.runhead__title .badge', { hasText: 'Archived' }).count()) === 0, { timeout: 5000, label: 'badge gone' })
  check(true, 'and Unarchive takes it back')
  if (process.platform === 'darwin') {
    // An immutable folder cannot be emptied: the deletion fails, says so, and leaves the scan; once the folder may change it works.
    const { execFileSync } = await import('node:child_process')
    execFileSync('chflags', ['uchg', seeded.dir])
    try {
      await page.locator('.runhead__actions button', { hasText: 'Delete' }).click()
      await dialog.locator('button', { hasText: 'Delete permanently' }).click()
      await waitFor(async () => /could not be deleted completely/.test((await dialog.textContent()) ?? ''), { timeout: 10000, label: 'delete error' })
      await dialog.screenshot({ path: path.join(SHOTS, 'delete-2-failed.png') })
      check(fs.existsSync(path.join(seeded.dir, 'run.json')), 'a failed deletion leaves the scan, and says so in the question')
    } finally {
      execFileSync('chflags', ['nouchg', seeded.dir])
    }
    await dialog.locator('button', { hasText: 'Delete permanently' }).click()
    await waitFor(async () => (await page.evaluate(() => location.hash)) === '#/scans', { timeout: 10000, label: 'back on Scans' })
    check(!fs.existsSync(seeded.dir), 'trying again deletes it')
    await waitFor(async () => (await row('WKS-SEEDED').count()) === 0, { timeout: 5000, label: 'seeded row gone' })
    check(true, 'the scan page goes back to Scans, without the deleted scan')
  }
  assertClean(page, 'run page')
} catch (e) {
  console.log('ERROR', e?.message ?? e)
  checks.push({ ok: false, what: String(e?.message ?? e) })
} finally {
  await closeApp(app, page)
}
const failed = checks.filter((c) => !c.ok)
console.log(`\n${checks.length - failed.length} of ${checks.length} checks passed. Screenshots: ${SHOTS}. Sandbox: ${sb.base}`)
process.exit(failed.length ? 1 : 0)
