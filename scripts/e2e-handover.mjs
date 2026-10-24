// Analyst notes and export through the real Electron UI over simulated logs.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { launch, makeSandbox, go, closeApp, assertClean, waitFor } from './e2e-lib.mjs'
import { fixtureFindings, writeFixtureRun } from './triage-fixture.mjs'
const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: '' } })
const findings = fixtureFindings()
// The grid opens the highest-scoring finding first. Include content and several
// matches so the browser test checks the report's evidence, not just its heading.
const highest = findings.reduce((a, b) => a.score > b.score ? a : b)
highest.subject.content = { type: 'text', length: 128, elements: [{ data: { encoding: 'plain', data: 'Report content excerpt\nSecond line of preserved evidence' } }] }
highest.subject.hashes = { sha256: 'a'.repeat(64) }
highest.reasons[0].matched = Array.from({ length: 7 }, (_, i) => ({ field: '/content', offset: i * 64, data: { encoding: 'plain', data: `Recorded match ${i + 1}: evil-c2.example.net` } }))
const run = writeFixtureRun(sb.results, { findings })
const { app, page } = await launch(sb)
try {
  await page.getByRole('button', { name: 'Set up later' }).click().catch(() => {})
  await go(page, `#/scans/${run.id}`)
  await page.locator('.frow:not(.frow--loading)').first().click()
  await page.getByRole('tab', { name: 'Analyst note', exact: true }).click()
  await page.getByLabel('Note', { exact: true }).fill('Analyst comment <script>alert(1)</script>')
  await page.getByRole('button', { name: 'Save note', exact: true }).click()
  await waitFor(async () => fs.existsSync(path.join(run.dir, 'analyst-notes.json')), { timeout: 5000, interval: 100 })
  await page.getByRole('button', { name: 'Mark relevant', exact: true }).click()
  const dest = path.join(sb.base, 'handover.html')
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, dest)
  await page.getByRole('button', { name: 'Export handover', exact: true }).click()
  await page.getByRole('button', { name: 'Choose file and export', exact: true }).click()
  await waitFor(async () => fs.existsSync(dest), { timeout: 5000, interval: 100 })
  const html = fs.readFileSync(dest, 'utf8')
  assert(html.includes('Analyst comment &lt;script&gt;'))
  assert(!html.includes('<script>'))
  assert.match(html, /1 selected finding</)
  await page.screenshot({ path: '/tmp/thor-handover.png' })
  assertClean(page, 'handover')

  const reportPromise = app.waitForEvent('window')
  await app.evaluate(async ({ BrowserWindow }, file) => {
    const report = new BrowserWindow({ width: 1280, height: 1000, show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
    await report.loadFile(file)
  }, dest)
  const report = await reportPromise
  await report.waitForSelector('.finding')
  assert.equal(await report.locator('details[open]').count(), 0)
  for (const selector of ['.analyst-note', '.reason', '.excerpt', '.hashes']) assert(await report.locator(selector).first().isVisible())
  assert(await report.getByText('Recorded match 7: evil-c2.example.net', { exact: true }).isVisible())
  assert(await report.getByText('Report content excerpt\nSecond line of preserved evidence', { exact: true }).isVisible())
  assert.equal(await report.locator('script,img,iframe').count(), 0)
  await report.screenshot({ path: '/tmp/thor-handover-report.png', fullPage: true })
  await report.screenshot({ path: '/tmp/thor-handover-overview.png' })
  const noOverflow = () => report.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
  assert(await noOverflow(), 'Desktop report must not overflow horizontally')
  await report.setViewportSize({ width: 390, height: 844 })
  assert(await noOverflow(), 'Narrow report must wrap paths, hashes and matches')
  await report.screenshot({ path: '/tmp/thor-handover-mobile.png', fullPage: true })
  await report.setViewportSize({ width: 794, height: 1123 })
  await report.emulateMedia({ media: 'print' })
  assert(await noOverflow(), 'Print layout must not overflow horizontally')
  assert(await report.locator('.excerpt').last().isVisible())
  assert(!(await report.locator('.raw-record').first().isVisible()))
  // Even an opened raw record must not duplicate the evidence in printed output.
  await report.evaluate(() => document.querySelectorAll('details').forEach(d => { d.open = true }))
  assert(!(await report.locator('.raw-record').first().isVisible()))
  await report.screenshot({ path: '/tmp/thor-handover-print.png', fullPage: true })
  const pdf = await app.evaluate(async ({ BrowserWindow }, url) => {
    const window = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === url)
    return (await window.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true })).toString('base64')
  }, pathToFileURL(dest).href)
  fs.writeFileSync('/tmp/thor-handover-report.pdf', Buffer.from(pdf, 'base64'))
  console.log('Analyst note editing, handover export, visible evidence, narrow layout and print/PDF checks passed')
} finally { await closeApp(app, page); fs.rmSync(sb.base, { recursive: true, force: true }) }
