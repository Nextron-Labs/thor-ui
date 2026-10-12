// Drives the real app against real THOR and records the screenshots/measurements used to validate the redesign.
import fs from 'node:fs'
import path from 'node:path'
import { HOME, THOR_DIR, assertClean, audit, go, launch, listRuns, makeFailingThor, makeSandbox, runById, setSize, shot, sleep, summarizeAudit, waitFor } from './e2e-lib.mjs'

const log = (...a) => console.log('[capture]', ...a)
const sb = makeSandbox()
const failing = makeFailingThor(sb)
const emptyDir = path.join(sb.base, 'empty-evidence')
fs.mkdirSync(emptyDir)
const { app, page } = await launch(sb)
await setSize(app, 1366, 768)
const results = {}
try {

// ---- 1. Failed state through the real runner (a stand-in THOR that exits with an error)
await page.evaluate(async (dir) => window.lab.setSettings({ ...(await window.lab.getSettings()), thorDir: dir }), failing)
const failedStart = await page.evaluate((d) => window.lab.start(d), { sourceHostname: 'LAB-FAIL', roots: [emptyDir], mappings: [], targetOs: 'auto', threads: 2, excludePaths: [], auditTrail: false })
const failedId = failedStart.summary.config.id
await waitFor(async () => (await runById(page, failedId))?.state === 'Failed', { label: 'failed run' })
await page.evaluate(async (dir) => window.lab.setSettings({ ...(await window.lab.getSettings()), thorDir: dir }), THOR_DIR)
await page.reload()
await page.waitForSelector('.shell')
log('failed run recorded', failedId)

// ---- 2. New scan form: validation, then a real scan through the UI
await go(page, '#/new')
await page.waitForSelector('text=Source system')
await page.getByRole('button', { name: 'Start scan' }).click()
await sleep(700)
await shot(page, '06-new-scan-errors'); assertClean(page, '06-new-scan-errors')
results.newScanErrors = await page.locator('.field__error').allInnerTexts()

const A_ROOT = path.join(HOME, 'Downloads', 'demo-set')
await page.getByLabel('Source host name or evidence label').fill('WKS-ALPHA')
await page.getByLabel('Evidence directory', { exact: true }).fill(A_ROOT)
await page.getByRole('button', { name: 'Add original location' }).click()
await page.getByLabel('Original location', { exact: true }).fill('C:\\')
await page.getByRole('button', { name: 'Advanced' }).click()
await page.getByLabel('Threads for this scan').fill('2')
await sleep(900)
await shot(page, '04-new-scan'); assertClean(page, '04-new-scan')
await page.getByRole('button', { name: 'Start scan' }).click()
await page.waitForFunction(() => /#\/scans\//.test(location.hash), null, { timeout: 15000 })
const aId = decodeURIComponent(await page.evaluate(() => location.hash.split('/')[2]))
log('started A via the form', aId)

// ---- 3. Two more scans: same host name (distinct identity), and one that has to queue
const base = { mappings: [], targetOs: 'auto', threads: 2, excludePaths: [], auditTrail: false }
const b = await page.evaluate((d) => window.lab.start(d), { ...base, sourceHostname: 'WKS-ALPHA', roots: [path.join(HOME, 'Downloads', 'OLD')] })
const c = await page.evaluate((d) => window.lab.start(d), { ...base, sourceHostname: 'WKS-EMPTY', roots: [emptyDir] })
const bId = b.summary.config.id
const cId = c.summary.config.id
await sleep(1500)
results.queuedState = (await runById(page, cId)).state
log('B', bId, 'C', cId, 'C state', results.queuedState)
await go(page, `#/scans/${cId}`)
await sleep(900)
await shot(page, '13-queued'); assertClean(page, '13-queued')
await go(page, `#/scans/${aId}`)
await page.waitForSelector('.runstatus .progress--indeterminate', { timeout: 8000 })
// While THOR initialises (no progress records yet) the bar is indeterminate: it must really move, and fall back to a static pattern with reduced motion
const barTime = () => page.evaluate(() => document.querySelector('.progress--indeterminate .progress__fill')?.getAnimations()[0]?.currentTime ?? null)
const t1 = await barTime(); await sleep(600); const t2 = await barTime()
results.activityBar = { t1, t2, animating: t2 !== null && t1 !== null && t2 !== t1 }
await page.emulateMedia({ reducedMotion: 'reduce' })
await sleep(300)
results.reducedMotion = await page.evaluate(() => { const f = document.querySelector('.progress--indeterminate .progress__fill'); return { animations: f?.getAnimations().length, pattern: getComputedStyle(f).backgroundImage.startsWith('repeating-linear-gradient') } })
await shot(page, '_reduced-motion'); assertClean(page, 'reduced-motion')
await page.emulateMedia({ reducedMotion: 'no-preference' })

// ---- 4. Wait for live findings in A
await waitFor(async () => {
  const r = await runById(page, aId)
  return r && r.counts.Alert + r.counts.Warning + r.counts.Notice >= 6
}, { timeout: 150000, label: 'findings in A' })
log('A has findings', JSON.stringify((await runById(page, aId)).counts))

await go(page, '#/scans')
await page.waitForSelector('table tbody tr')
await sleep(1200)
await shot(page, '01-scans'); assertClean(page, '01-scans')
results.scansAudit = summarizeAudit('scans', await audit(page))

// ---- 5. Running scan detail + live-update behaviour (selection and reading position must hold)
await go(page, `#/scans/${aId}`)
await page.waitForSelector('.frow')
await sleep(800)
await shot(page, '02-scan-running'); assertClean(page, '02-scan-running')
results.running = await page.evaluate(() => ({ status: document.querySelector('.runstatus')?.innerText, progressbar: !!document.querySelector('[role=progressbar]'), valuenow: document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow') }))
await page.locator('.frow').nth(2).click()
await page.waitForSelector('.dpanel')
const selectedBefore = await page.evaluate(() => document.querySelector('.frow[aria-selected=true]')?.id)
const totalBefore = (await runById(page, aId)).counts
await page.evaluate(() => { const s = document.querySelector('.fgrid__scroll'); s.scrollTop = 120 })
await sleep(300)
const scrollBefore = await page.evaluate(() => document.querySelector('.fgrid__scroll').scrollTop)
await waitFor(async () => { const r = await runById(page, aId); return r.state !== 'Running' || r.counts.Alert + r.counts.Warning + r.counts.Notice > totalBefore.Alert + totalBefore.Warning + totalBefore.Notice + 2 }, { timeout: 90000, label: 'more findings' }).catch(() => {})
await sleep(2500)
results.liveUpdate = await page.evaluate((before) => ({
  panelStillOpen: !!document.querySelector('.dpanel'),
  selectedSame: document.querySelector('.frow[aria-selected=true]')?.id === before.sel,
  scrollSame: Math.abs(document.querySelector('.fgrid__scroll').scrollTop - before.scroll) < 2,
  newBanner: document.querySelector('.fnew')?.innerText ?? null
}), { sel: selectedBefore, scroll: scrollBefore })
log('live update check', JSON.stringify(results.liveUpdate))
await shot(page, '_live-update'); assertClean(page, '_live-update')
await page.keyboard.press('Escape')

// ---- 6. Cancel B from the Scans view (same host name as A: identified by run id)
await go(page, '#/scans')
await page.waitForSelector('table tbody tr')
await waitFor(async () => (await runById(page, bId))?.state === 'Running', { label: 'B running' })
results.concurrentStates = [(await runById(page, aId)).state, (await runById(page, bId)).state, (await runById(page, cId)).state]
await page.locator('tr', { hasText: bId }).getByRole('button', { name: /Cancel scan/ }).click()
await page.waitForSelector('[role=alertdialog]')
await shot(page, '_cancel-dialog'); assertClean(page, '_cancel-dialog')
await page.getByRole('button', { name: 'Cancel scan', exact: true }).last().click()
await waitFor(async () => (await runById(page, bId))?.state === 'Cancelled', { label: 'B cancelled' })
results.cancelOthersKeepRunning = (await runById(page, aId)).state
log('B cancelled; A is', results.cancelOthersKeepRunning)

// ---- 7. C starts when B's slot frees and finishes with issues and no findings
await waitFor(async () => (await runById(page, cId))?.state?.startsWith('Completed'), { timeout: 120000, label: 'C complete' })
await go(page, `#/scans/${cId}`)
await sleep(900)
await shot(page, '12-no-findings-with-issues'); assertClean(page, '12-no-findings-with-issues')
results.cState = (await runById(page, cId)).state

// ---- 8. Failed run + issues
await go(page, `#/scans/${failedId}`)
await sleep(900)
await shot(page, '11-failed'); assertClean(page, '11-failed')
await go(page, `#/scans/${failedId}/diagnostics`)
await sleep(900)
await shot(page, '10-diagnostics'); assertClean(page, '10-diagnostics')

// ---- 9. Seeded real run (440 findings): reasons, filters, paging, drawer
const seeded = (await listRuns(page)).find((r) => r.config.sourceHostname === 'test')
await go(page, `#/scans/${seeded.config.id}`)
await page.waitForSelector('.frow')
await page.locator('.frow').first().locator('.reasoncount').click()
await page.waitForSelector('.reason')
await sleep(700)
await shot(page, '03-finding-reasons'); assertClean(page, '03-finding-reasons')
results.reasonsAudit = summarizeAudit('run+panel', await audit(page))
const t0 = Date.now()
await page.getByLabel('Search reasons').fill('webshell')
await page.waitForFunction(() => { const t = document.querySelector('.pager')?.innerText ?? ''; return /match/.test(t) && !/Searching/.test(t) }, null, { timeout: 5000 })
results.reasonSearchMs = Date.now() - t0
results.reasonSearchText = await page.locator('.pager').first().innerText()
await page.getByRole('tab', { name: /Raw JSON/ }).click()
await page.waitForSelector('.rawjson')
results.rawNote = await page.locator('.dpanel__body .meta').first().innerText()
await page.getByRole('tab', { name: /Context/ }).click()
await sleep(400)
await shot(page, '_context-tab'); assertClean(page, '_context-tab')
await page.getByRole('button', { name: 'Close details' }).click()

// every finding reachable beyond the first 200: jump to the end of the list
await page.locator('.fgrid__scroll').focus()
await page.keyboard.press('End')
await sleep(900)
results.endOfList = await page.evaluate(() => ({ lastRowIndex: Math.max(...[...document.querySelectorAll('.frow[aria-rowindex]')].map((e) => Number(e.getAttribute('aria-rowindex')))), rowcount: document.querySelector('[role=grid]').getAttribute('aria-rowcount'), loadingRows: document.querySelectorAll('.frow--loading').length }))
await shot(page, '_end-of-list'); assertClean(page, '_end-of-list')
// sort by score ascending then descending across the full run
await page.getByRole('button', { name: 'Sort by Score' }).click()
await sleep(600)
results.sortScore = await page.evaluate(() => [...document.querySelectorAll('.frow')].slice(0, 3).map((r) => r.querySelector('.fcell--score').innerText))
// filter + search
await page.getByRole('button', { name: /^Warnings/ }).click()
await page.getByLabel('Search findings').fill('shell')
await sleep(1000)
results.filtered = await page.locator('.fbar__count').innerText()
await shot(page, '_filtered'); assertClean(page, '_filtered')
await page.getByRole('button', { name: 'Clear filters' }).click()
await sleep(500)
await page.getByLabel('Search findings').fill('zzzz-no-such')
await sleep(900)
await shot(page, '_no-matches'); assertClean(page, '_no-matches')
await page.getByRole('button', { name: 'Clear filters' }).first().click()
await page.waitForFunction(() => document.querySelectorAll('.frow:not(.frow--loading)').length > 3)
await sleep(400)

// keyboard: arrow keys move the active row, Enter opens, Escape closes and returns focus to the grid
await page.locator('.fgrid__scroll').focus()
await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter')
await page.waitForSelector('.dpanel')
results.keyboard = { openedRowIndex: await page.evaluate(() => document.querySelector('.frow[aria-selected=true]')?.getAttribute('aria-rowindex')), expected: '4' }
await page.keyboard.press('Escape')
await sleep(300)
results.keyboard.focusReturned = await page.evaluate(() => document.activeElement?.getAttribute('role') === 'grid')

// drawer mode on a narrower window
await setSize(app, 1100, 760)
await page.locator('.frow').first().click()
await page.waitForSelector('.dpanel--drawer')
await sleep(500)
await shot(page, '07-drawer'); assertClean(page, '07-drawer')
results.drawer = await page.evaluate(() => ({ dialog: document.querySelector('.dpanel--drawer')?.getAttribute('role'), modal: document.querySelector('.dpanel--drawer')?.getAttribute('aria-modal') }))
await page.keyboard.press('Escape')
await setSize(app, 1366, 768)

// ---- 10. Other tabs
await go(page, `#/scans/${seeded.config.id}/issues`)
await sleep(800)
await shot(page, '08-issues'); assertClean(page, '08-issues')
await go(page, `#/scans/${aId}/config`)
await sleep(800)
await shot(page, '09-config'); assertClean(page, '09-config')

// ---- 11. Settings (waits for the license check)
await go(page, '#/settings')
await page.waitForSelector('text=License accepted', { timeout: 60000 }).catch(() => log('license state did not reach accepted'))
await sleep(600)
await shot(page, '05-settings'); assertClean(page, '05-settings')
results.settingsAudit = summarizeAudit('settings', await audit(page))
await page.evaluate(() => document.querySelector('#main').scrollTo(0, 99999))
await sleep(400)
await shot(page, '05-settings-license'); assertClean(page, '05-settings-license')
results.settingsText = await page.locator('.page--form').innerText()

// ---- 12. Layout checks at the sizes from the brief
results.layout = {}
for (const [w, h] of [[1366, 768], [1280, 800], [1440, 900], [1920, 1080]]) {
  await setSize(app, w, h)
  await go(page, `#/scans/${seeded.config.id}`)
  await page.waitForSelector('.frow')
  await sleep(600)
  results.layout[`${w}x${h}`] = await page.evaluate(() => {
    const r = (s) => document.querySelector(s)?.getBoundingClientRect()
    const sc = r('.fgrid__scroll')
    const rows = [...document.querySelectorAll('.frow:not(.frow--loading)')]
    const full = rows.filter((e) => { const b = e.getBoundingClientRect(); return b.top >= sc.top + 32 && b.bottom <= sc.bottom + 1 }).length
    return { viewport: [innerWidth, innerHeight], headerBlockPx: Math.round(r('.runhead').height + r('.runtabs').height + r('.fbar').height), fullRows: full, pageOverflowX: document.documentElement.scrollWidth > innerWidth, cellOverflow: rows.some((e) => [...e.querySelectorAll('.fcell')].some((c) => c.scrollWidth > c.clientWidth + 2 && !c.querySelector('.l1')) ) }
  })
  await shot(page, `_layout-${w}x${h}`); assertClean(page, `_layout-${w}x${h}`)
}
await setSize(app, 1366, 768)

// ---- 13. Finish A (cancel if it is still running) and record the final states
const aNow = await runById(page, aId)
if (['Starting', 'Running'].includes(aNow.state)) await page.evaluate((id) => window.lab.cancel(id), aId)
await waitFor(async () => !['Starting', 'Running', 'Finalizing', 'Cancelling'].includes((await runById(page, aId)).state), { timeout: 60000, label: 'A end' })
results.finalStates = Object.fromEntries((await listRuns(page)).map((r) => [`${r.config.sourceHostname}/${r.config.id.slice(0, 4)}`, `${r.state} ${JSON.stringify(r.counts)} issues=${r.issueCount}`]))
fs.writeFileSync(path.join(sb.base, 'results.json'), JSON.stringify(results, null, 2))
console.log(JSON.stringify(results, null, 2))
console.log('sandbox', sb.base)
} catch (e) {
  console.error('[capture] FAILED:', e.message)
  process.exitCode = 1
} finally {
  // Never leave THOR processes behind: cancel anything still active, then close the app.
  try {
    for (const r of (await listRuns(page)).filter((r) => ['Starting', 'Running', 'Queued'].includes(r.state))) await page.evaluate((id) => window.lab.cancel(id), r.config.id)
    await waitFor(async () => (await listRuns(page)).every((r) => !['Starting', 'Running', 'Finalizing', 'Cancelling'].includes(r.state)), { timeout: 60000, label: 'cleanup' })
  } catch {}
  await app.close().catch(() => {})
}
