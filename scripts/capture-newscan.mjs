// The New scan form, filled in from the top on a taller window (no scan is started).
import path from 'node:path'
import { HOME, assertClean, go, launch, makeSandbox, setSize, shot, sleep } from './e2e-lib.mjs'

const sb = makeSandbox({ seedRealRun: false })
const { app, page } = await launch(sb)
try {
  await setSize(app, 1366, 1000)
  await go(page, '#/new')
  await page.getByLabel('Source host name or evidence label').fill('WKS-ALPHA')
  await page.getByLabel('Evidence directory', { exact: true }).fill(path.join(HOME, 'Downloads', 'demo-set'))
  await page.getByRole('button', { name: 'Add another directory' }).click()
  await page.getByLabel('Evidence directory 2', { exact: true }).fill(path.join(HOME, 'Downloads', 'thor-manual-11'))
  await page.getByRole('button', { name: 'Add original location' }).click()
  await page.getByRole('combobox', { name: 'Local evidence directory' }).first().fill(path.join(HOME, 'Downloads', 'demo-set'))
  await page.getByLabel('Original location', { exact: true }).fill('C:\\')
  // a second mapping for a location that is only used to resolve references, not scanned
  await page.getByRole('button', { name: 'Add original location' }).click()
  await page.getByRole('combobox', { name: 'Local evidence directory' }).nth(1).fill(path.join(HOME, 'Downloads', 'fonts-master'))
  await page.getByLabel('Original location', { exact: true }).nth(1).fill('/')
  await page.evaluate(() => document.querySelector('#main').scrollTo(0, 0))
  await sleep(600)
  await shot(page, '04-new-scan')
  assertClean(page, '04-new-scan')
  console.log('ok')
} finally {
  await app.close().catch(() => {})
}
