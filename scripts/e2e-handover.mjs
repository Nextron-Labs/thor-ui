// Analyst notes and export through the real Electron UI over simulated logs.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { launch, makeSandbox, go, closeApp, assertClean, waitFor } from './e2e-lib.mjs'
import { writeFixtureRun } from './triage-fixture.mjs'
const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: '' } })
const run = writeFixtureRun(sb.results)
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
  console.log('Analyst note editing, relevance selection and native-dialog handover export passed')
} finally { await closeApp(app, page); fs.rmSync(sb.base, { recursive: true, force: true }) }
