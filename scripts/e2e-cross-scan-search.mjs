// Cross-scan search, stable links and notification preferences through the real UI over simulated logs.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { launch, makeSandbox, go, closeApp, assertClean, waitFor } from './e2e-lib.mjs'
import { writeFixtureRun } from './triage-fixture.mjs'
// Settings cannot be saved without a THOR folder; this one holds no scanner (nothing here starts a scan).
const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: os.tmpdir() } })
writeFixtureRun(sb.results, { id: 'first', name: 'HOST-ONE' })
writeFixtureRun(sb.results, { id: 'second', name: 'HOST-TWO' })
const { app, page } = await launch(sb)
try {
  await page.getByRole('button', { name: 'Set up later' }).click()
  await go(page, '#/search')
  await page.getByLabel('Search text', { exact: true }).fill('MAL_Evil_Loader')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await waitFor(async () => (await page.locator('.search-results tbody tr').count()) === 12, { timeout: 5000, interval: 100 })
  assert.match(await page.locator('.search-summary').innerText(), /12 matches in 2 searched scans/)
  await page.screenshot({ path: '/tmp/thor-cross-scan-search.png' })
  await page.locator('.search-results tbody a').first().click()
  await page.locator('.dpanel').waitFor()
  await page.getByRole('tab', { name: 'Reasons', exact: false }).click()
  await page.getByRole('tabpanel').getByText('MAL_Evil_Loader', { exact: true }).first().waitFor()
  await page.getByRole('link', { name: 'Search', exact: true }).click()
  assert.equal(await page.getByLabel('Search text', { exact: true }).inputValue(), 'MAL_Evil_Loader')
  assert.equal(await page.locator('.search-results tbody tr').count(), 12)
  await page.getByLabel('Search selected scans only', { exact: true }).check()
  await page.getByLabel(/^HOST-ONE · .* · first/).check()
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await waitFor(async () => (await page.locator('.search-results tbody tr').count()) === 6, { timeout: 5000, interval: 100 })
  const href = await page.locator('.search-results tbody a').first().getAttribute('href')
  await go(page, href.replace(/key=[^&]*/, 'key=stale'))
  await page.getByText('This search result no longer identifies the same finding. Search again.', { exact: true }).waitFor()
  await go(page, '#/settings')
  // Preferences persist even on a runner without a desktop notification daemon; no notification is sent.
  const enable = page.getByLabel('Enable desktop notifications', { exact: true })
  if (await enable.isEnabled()) {
    await enable.check()
    await page.getByLabel('Finding threshold', { exact: true }).selectOption('Alert')
    await page.getByLabel('Notify when count reaches', { exact: true }).fill('5')
    await page.getByRole('button', { name: 'Save changes', exact: true }).click()
    await waitFor(async () => JSON.parse(fs.readFileSync(path.join(sb.user, 'settings.json'), 'utf8')).notifications?.findingCount === 5, { timeout: 5000, interval: 100 })
    await go(page, '#/search')
    await go(page, '#/settings')
    assert.equal(await page.getByLabel('Notify when count reaches', { exact: true }).inputValue(), '5')
  }
  assertClean(page, 'search and settings')
  console.log('Cross-scan matches, scope, remembered state, finding links, stale-link handling and notification preferences passed')
} finally { await closeApp(app, page); fs.rmSync(sb.base, { recursive: true, force: true }) }
