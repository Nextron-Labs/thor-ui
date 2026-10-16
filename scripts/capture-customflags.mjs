// docs/screenshots/39-custom-flags-settings.png and 40-custom-flags-new-scan.png: Settings → Advanced with flags that the REAL THOR accepts, and the
// banner on New scan when THOR does not accept the saved flags (a misspelled one). THOR itself answers both; nothing in them is simulated.
//   THOR_DIR=<THOR folder with a license for this workstation> [OUT=<folder>] node scripts/capture-customflags.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { closeApp, go, launch, makeSandbox, root, setSize, sleep } from './e2e-lib.mjs'

const REAL = process.env.THOR_DIR ?? path.join(os.homedir(), 'Downloads', 'thor11-macos-tp')
if (!fs.existsSync(REAL)) {
  console.error('Set THOR_DIR to a THOR folder.')
  process.exit(2)
}
const out = process.env.OUT ?? path.join(root, 'docs', 'screenshots')
fs.mkdirSync(out, { recursive: true })

const { app, page } = await launch(makeSandbox({ seedRealRun: false, settings: { thorDir: REAL, threadBudget: 2, maxConcurrent: 1 } }))
const flags = page.getByLabel('Custom THOR flags')
const shot = (name) => page.screenshot({ path: path.join(out, `${name}.png`) })
try {
  // Short enough that the end of the page, where Advanced is, shows no further up than the line above it (the THOR folder, higher up, is a path of this computer).
  await setSize(app, 1366, 845)
  await page.evaluate(() => window.lab.thorInfo(true)) // THOR is asked about its license once, so that every page knows what it covers
  await go(page, '#/settings')
  await flags.waitFor()
  await flags.fill('--timeout 24 --no-html --no-csv')
  await page.getByText('THOR accepts these flags.').waitFor({ timeout: 20000 })
  await page.getByRole('button', { name: 'Save changes' }).click()
  await page.getByText('Settings saved').waitFor()
  await page.getByText('Settings saved').waitFor({ state: 'detached', timeout: 10000 }) // the bar goes by itself
  await page.getByRole('heading', { name: 'Advanced' }).evaluate((h) => h.scrollIntoView({ block: 'start' }))
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur()) // no focus ring around the field
  await sleep(600)
  await shot('39-custom-flags-settings')

  // A flag that is not THOR's: caught before any scan is started.
  await flags.fill('--no-html --timeuot 24')
  await page.getByText('THOR does not accept these flags.').waitFor({ timeout: 20000 })
  await page.getByRole('button', { name: 'Save changes' }).click()
  await page.getByText('Settings saved').waitFor()
  await setSize(app, 1366, 800)
  await go(page, '#/new')
  await page.locator('.banner--error', { hasText: 'The custom flags in Settings cannot be used' }).waitFor({ timeout: 20000 })
  await page.getByLabel('Source host name or evidence label').fill('WKS001')
  await page.getByLabel('Evidence directory', { exact: true }).fill('/Volumes/image1')
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
  await sleep(600)
  await shot('40-custom-flags-new-scan')
  console.log(`saved ${path.join(out, '39-custom-flags-settings.png')} and ${path.join(out, '40-custom-flags-new-scan.png')}`)
} finally {
  await closeApp(app, page)
}
