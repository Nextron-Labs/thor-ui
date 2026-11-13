// Settings: a THOR folder takes effect when it is chosen, and the license section, an imported license and a license check always belong to the
// folder in the field. Needs the built app (npm run build). THOR's answers are stand-ins (tests/helpers/fake-license-thor.cjs): one folder
// whose license is THOR Lite's, one whose license covers Forensic Lab mode. No real THOR is needed and no scan is started.
//
// What this guards against (seen with real folders): with a THOR Lite folder saved, another folder was chosen but not saved. The license
// section went on describing the Lite folder, so it showed the Lite limits for the folder just chosen, and "Import license…" copied the
// license into the Lite folder, not into the folder in the field. Only Save made the page tell the truth.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertClean, closeApp, launch, makeSandbox, setSize, sleep, waitFor } from './e2e-lib.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'helpers', 'fake-license-thor.cjs')
const made = []
/** A THOR folder whose program is the license simulation; every start takes `delayMs`, so a check takes a while, as it does with THOR. */
function thorFolder(name, kind, delayMs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `thorlab-${name}-`))
  made.push(dir)
  const wrapper = `#!/bin/sh\nFAKE_LICENSE=${kind} FAKE_DELAY_MS=${delayMs} exec node ${JSON.stringify(fake)} "$@"\n`
  const lite = kind === 'lite'
  for (const n of lite ? ['thor-lite-macosx', 'thor-lite-linux-64'] : ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(dir, n), wrapper, { mode: 0o755 })
  fs.writeFileSync(path.join(dir, `${name}-license.lic`), `stand-in license of ${name}`) // without a license file the first-start dialog opens
  return dir
}
const LITE = thorFolder('lite', 'lite', 1200)
const LAB = thorFolder('lab', 'lab', 600)
const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-newlic-'))
made.push(elsewhere)
const NEW_LICENSE = path.join(elsewhere, 'thor-lab-1-2-20260101-20270101.lic')
fs.writeFileSync(NEW_LICENSE, 'a license that is not in any THOR folder yet')

const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: LITE, threadBudget: 1, maxConcurrent: 2 } })
// The CPU budget is limited to the computer's cores (2 on GitHub's runners for private repositories): 1 and 2 hold everywhere.
const settingsFile = () => JSON.parse(fs.readFileSync(path.join(sb.user, 'settings.json'), 'utf8'))
const { app, page } = await launch(sb)
const answerDialog = (file) => app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }) }, file)
const licenseSection = () => page.locator('section', { has: page.getByRole('heading', { name: 'License', exact: true }) })
const licenseText = async () => ((await licenseSection().innerText().catch(() => '')) ?? '').replace(/\s*\n+\s*/g, ' | ')
const liteLimits = /Not included – The current license type doesn't allow lab mode scans/
const labCovered = /Scans run in Forensic Lab mode/

try {
  await setSize(app, 1400, 1700)
  await page.evaluate(() => (window.location.hash = '#/settings'))
  await page.getByRole('heading', { name: 'License', exact: true }).waitFor({ timeout: 30000 })

  console.log('a THOR Lite folder is saved')
  await waitFor(async () => liteLimits.test(await licenseText()), { label: 'the Lite limits', timeout: 60000, interval: 300 })
  check(true, 'the license section shows what THOR Lite does not cover')

  console.log('an unsaved change of another setting, then another THOR folder, while THOR is still being asked about the first')
  await page.getByLabel('CPU budget (threads)').fill('2')
  await page.getByRole('button', { name: 'Check again' }).click() // a check is running now, for the Lite folder
  await sleep(300)
  await answerDialog(LAB)
  await page.getByRole('button', { name: 'Choose…' }).first().click()

  await waitFor(async () => settingsFile().thorDir === LAB, { label: 'the folder saved', timeout: 15000, interval: 200 })
  check(settingsFile().thorDir === LAB, 'the folder is saved the moment it is chosen')
  check(settingsFile().threadBudget === 1, `a change of another setting is not saved with it (${settingsFile().threadBudget})`)
  check((await page.getByLabel('CPU budget (threads)').inputValue()) === '2' && (await page.getByRole('button', { name: 'Save changes' }).count()) === 1, 'that change is still waiting for Save, in the form')
  await waitFor(async () => (await page.locator('input[placeholder="No folder selected"]').first().inputValue()) === LAB, { label: 'the field showing the folder', timeout: 15000, interval: 200 })
  check(true, 'the field shows the folder that is in use')

  // The answer about the Lite folder, which was still on its way, must not be taken for the answer about this one.
  await waitFor(async () => labCovered.test(await licenseText()), { label: 'the answer for the folder chosen', timeout: 60000, interval: 300 })
  await sleep(6000) // long enough for a late answer about the Lite folder to have arrived
  const text = await licenseText()
  check(labCovered.test(text) && !liteLimits.test(text), 'the license section is about the folder chosen: Forensic Lab mode, not the Lite limits')
  check(text.includes(`The license is saved in ${LAB}`), 'and it says that the license is saved in that folder')
  check(!/could not be asked right now/.test(text), 'without claiming that THOR could not be asked')

  console.log('a license is imported')
  await answerDialog(NEW_LICENSE)
  await page.getByRole('button', { name: /Import license/ }).click()
  await page.getByText('License imported.').waitFor({ timeout: 30000 })
  check(fs.existsSync(path.join(LAB, path.basename(NEW_LICENSE))), 'it is copied into the folder in the field')
  check(!fs.existsSync(path.join(LITE, path.basename(NEW_LICENSE))), 'and not into the folder that was used before')

  console.log('a license that is already in the THOR folder is picked')
  const inside = path.join(LAB, 'lab-license.lic')
  const stamp = new Date('2020-01-01T00:00:00Z')
  fs.utimesSync(inside, stamp, stamp)
  await answerDialog(inside)
  await page.getByRole('button', { name: /Import license/ }).click()
  await page.getByText('License imported.').waitFor({ timeout: 30000 })
  check(fs.readFileSync(inside, 'utf8') === 'stand-in license of lab' && fs.statSync(inside).mtimeMs === stamp.getTime(), 'it is left as it was: nothing is copied over itself')
  check((await page.locator('.banner--error, .banner--danger').count()) === 0, 'and no error is shown')

  console.log('Discard only takes back what waits for Save')
  await page.getByRole('button', { name: 'Discard' }).click()
  check((await page.getByLabel('CPU budget (threads)').inputValue()) === '1' && settingsFile().thorDir === LAB, 'the other setting is back at its saved value and the THOR folder stays')
  assertClean(page, 'Settings')
  console.log('done')
} catch (e) {
  console.error(e.message)
  console.error('license section:', (await licenseText()).slice(0, 700))
  process.exitCode = 1
} finally {
  await closeApp(app, page)
  for (const d of made) fs.rmSync(d, { recursive: true, force: true })
}
