// Decisions and notes that cannot be saved are said, in the app (audit M-12, M-17, M-18): a banner above the list while the scan's folder
// is read-only, with Try again; a note typed and left at once in a read-only folder is not lost silently (a banner, and "Not saved" with
// Try again when it is opened again); rows with a note carry a mark and can be listed alone; the export can include the noted findings;
// a note typed just before the window closes is saved. A finished scan in a sandbox; no THOR is started. Not on Windows (chmod).
import fs from 'node:fs'
import path from 'node:path'
import { assertClean, closeApp, go, launch, makeSandbox, sleep, standInThorFolder, waitFor } from './e2e-lib.mjs'
import { fixtureFindings, writeFixtureRun } from './triage-fixture.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}
if (process.platform === 'win32' || process.getuid?.() === 0) {
  console.log('skipped: a folder cannot be made read-only for its owner here')
  process.exit(0)
}

const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: '' } })
const thorDir = standInThorFolder(path.join(sb.base, 'simthor'))
fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(sb.user, 'settings.json'), 'utf8')), thorDir }))
const run = writeFixtureRun(sb.results, { findings: fixtureFindings().slice(0, 12) })
const notesFile = path.join(run.dir, 'analyst-notes.json')
const readOnly = (on) => fs.chmodSync(run.dir, on ? 0o555 : 0o755)

const rows = (page) => page.locator('.frow:not(.frow--loading)')
const banner = (page, title) => page.locator('.fsave .banner', { hasText: title })
const openRun = async (page) => {
  await go(page, `#/scans/${run.id}`)
  await page.waitForSelector('.frow:not(.frow--loading)')
  await sleep(400)
}
const noteTab = (page) => page.getByRole('tab', { name: 'Analyst note', exact: true })
const noteField = (page) => page.getByLabel('Note', { exact: true })

let ok = false
let { app, page } = await launch(sb)
try {
  await openRun(page)

  console.log('decisions in a read-only folder (M-12)')
  readOnly(true)
  await rows(page).nth(2).locator('.markbtn').click()
  await banner(page, 'Your decisions about this scan are not saved').waitFor({ timeout: 5000 })
  check(true, 'a banner above the list says that the decisions are not saved')
  check((await rows(page).first().getAttribute('data-relevant')) === 'true', 'the mark holds for the session')
  await banner(page, 'not saved').getByRole('button', { name: 'Try again' }).click()
  await sleep(400)
  check(await banner(page, 'Your decisions about this scan are not saved').isVisible(), 'Try again in a folder that is still read-only: the banner stays')
  readOnly(false)
  await banner(page, 'not saved').getByRole('button', { name: 'Try again' }).click()
  await banner(page, 'Your decisions about this scan are not saved').waitFor({ state: 'detached', timeout: 5000 })
  check(fs.existsSync(path.join(run.dir, 'triage.json')), 'Try again once the folder is writable: the decisions are saved and the banner goes')

  console.log('a note typed and left at once in a read-only folder (M-17)')
  readOnly(true)
  await rows(page).nth(4).click()
  await noteTab(page).click()
  await noteField(page).fill('Checked with the owner: a test file.')
  await page.keyboard.press('Escape') // the panel closes before the half-second wait for the save is over
  await banner(page, 'A note is not saved').waitFor({ timeout: 5000 })
  check(true, 'a banner says that a note is not saved, although its editor is gone')
  check(!fs.existsSync(notesFile), 'and nothing was written')
  await banner(page, 'A note is not saved').getByRole('button', { name: /Open the note/ }).click()
  await page.waitForSelector('.dpanel textarea')
  check((await noteField(page).inputValue()) === 'Checked with the owner: a test file.', 'opened again, the note still holds the text')
  check((await page.locator('.note-actions [role=status]').innerText()).trim() === 'Not saved', 'and says "Not saved", not nothing')
  readOnly(false)
  await page.locator('.note-actions').getByRole('button', { name: 'Try again' }).click()
  await waitFor(() => fs.existsSync(notesFile), { timeout: 5000, interval: 100, label: 'the note file' })
  await sleep(300)
  check(/^Saved /.test((await page.locator('.note-actions [role=status]').innerText()).trim()), 'Try again saves it and says when')
  check(!(await banner(page, 'not saved').count()), 'the banner is gone')

  console.log('notes can be found again and exported (M-18)')
  await page.keyboard.press('Escape')
  await sleep(300)
  check((await page.locator('.frow .flag--note').count()) === 1, 'the row of the noted finding carries a note mark')
  const chip = page.locator('.fbar .chip', { hasText: 'With notes' })
  check((await chip.innerText()).includes('1'), 'a "With notes" chip counts it')
  await chip.click()
  await sleep(500)
  check((await rows(page).count()) === 1, 'and lists only it')
  await chip.click()
  const dest = path.join(sb.base, 'handover-notes.html')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, dest)
  await page.getByRole('button', { name: 'Export handover', exact: true }).click()
  // The dialog reads what is decided when it opens.
  const said = await waitFor(async () => /Exports 1 finding: every finding marked relevant/.test(await page.locator('.handover-form').innerText()), { timeout: 5000, interval: 100, label: 'the export dialog' }).then(() => true, () => false)
  check(said, 'the export dialog says what it exports')
  await page.getByLabel(/Also export the 1 finding that has an analyst note/).check()
  check(/the 1 finding marked relevant and the 1 finding with a note/.test(await page.locator('.handover-form').innerText()), 'with the noted finding included, it says so')
  await page.getByRole('button', { name: 'Choose file and export', exact: true }).click()
  await waitFor(() => fs.existsSync(dest), { timeout: 5000, interval: 100, label: 'the handover' })
  const html = fs.readFileSync(dest, 'utf8')
  check(html.includes('Checked with the owner: a test file.') && />2 selected findings</.test(html), 'the handover holds both findings and the note')
  await page.getByRole('button', { name: 'Close', exact: true }).click()

  console.log('a note typed just before the window closes')
  await rows(page).nth(6).click()
  await noteTab(page).click()
  await noteField(page).fill('Typed and closed.')
  assertClean(page, 'triage saving')
  await app.close() // at once: the half-second wait for the save is not over
  const saved = JSON.parse(fs.readFileSync(notesFile, 'utf8')).notes.map((n) => n.text)
  check(saved.includes('Typed and closed.'), 'it is saved when the window goes')
  app = undefined
  ok = true
} catch (e) {
  console.error(e.message)
  await page?.screenshot({ path: path.join(sb.base, 'failure.png') }).catch(() => undefined)
  console.error(`screenshot: ${path.join(sb.base, 'failure.png')}`)
} finally {
  readOnly(false)
  if (app) await closeApp(app, page).catch(() => undefined)
  if (ok) fs.rmSync(sb.base, { recursive: true, force: true })
}
console.log(ok ? 'PASSED' : 'FAILED')
process.exit(ok ? 0 : 1)
