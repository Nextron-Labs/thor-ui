// THOR Lite (a license without lab mode): the New scan form and the license section of Settings, as they look in file scan mode.
// Needs the built app and a THOR Lite folder: THOR_DIR=/path/to/thor-lite-folder node scripts/capture-lite.mjs
import path from 'node:path'
import { HOME, THOR_DIR, assertClean, go, launch, makeSandbox, setSize, shot, sleep } from './e2e-lib.mjs'

const sb = makeSandbox({ seedRealRun: false, settings: { resultsDir: path.join(HOME, 'Documents', 'THOR Lab Results') } })
const { app, page } = await launch(sb)
try {
  await setSize(app, 1366, 1000)
  const info = await page.evaluate(() => window.lab.thorInfo(true)) // asks THOR what the license covers (a few seconds)
  if (info.scanMode !== 'filescan') throw new Error(`${THOR_DIR} is not a THOR folder in file scan mode (mode: ${info.scanMode})`)
  await go(page, '#/new')
  await page.getByText('File scan mode').waitFor({ timeout: 20000 })
  await page.getByLabel('Name for this scan').fill('WKS-ALPHA')
  await page.getByLabel('Evidence directory', { exact: true }).fill(path.join(HOME, 'Downloads', 'demo-set'))
  await page.evaluate(() => document.querySelector('#main').scrollTo(0, 0))
  await sleep(600)
  await shot(page, '30-new-scan-lite')
  assertClean(page, '30-new-scan-lite')
  await go(page, '#/settings')
  await page.getByText('License accepted for this workstation').waitFor({ timeout: 30000 })
  await page.locator('section[aria-labelledby="s-License"]').scrollIntoViewIfNeeded()
  await sleep(600)
  await shot(page, '31-settings-license-lite')
  assertClean(page, '31-settings-license-lite')
  console.log('ok')
} finally {
  await app.close().catch(() => {})
}
