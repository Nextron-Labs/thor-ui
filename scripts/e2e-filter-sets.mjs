// Filter sets in the real application (Electron, built with `npm run build`): the text filters of one scan exported to a
// .thor-filters.json file, then imported into the scan of another image, with the preview of what they would hide, one Undo for the
// whole import, the same file twice, and files that are refused (damaged, newer version, a filter nobody could type), and last an import
// into a scan that is still running. The finished scans are SIMULATED (scripts/triage-fixture.mjs), the running one comes from the
// simulated scanner tests/helpers/fake-thor.cjs; nothing here is a THOR result. The native file dialogs are given their answers.
// macOS and Linux (the stand-in THOR is a shell script).
//   node scripts/e2e-filter-sets.mjs            (SHOTS=<folder> keeps screenshots of the steps there)
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { closeApp, FAKE_THOR, go, launch, makeSandbox, root, runById, setSize, showOnVirtualDisplay, sleep, waitFor } from './e2e-lib.mjs'
import { fixtureFindings, liveFindings, writeFixtureRun } from './triage-fixture.mjs'

let checks = 0
const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  checks++
  console.log(`  ok  ${what}`)
}
const shotsDir = process.env.SHOTS
if (shotsDir) fs.mkdirSync(shotsDir, { recursive: true })
const snap = async (page, name) => shotsDir && (await page.screenshot({ path: path.join(shotsDir, `${name}.png`) }))
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version

const sb = makeSandbox({ seedRealRun: false, settings: { maxConcurrent: 1, threadBudget: 4 } })
// The license check and the scan both start THOR: a stand-in whose probe runs end at once and whose scans last (see e2e-triage.mjs).
const thorDir = path.join(sb.base, 'thor')
fs.mkdirSync(thorDir)
const wrapper = `#!/bin/sh\ncase "$*" in\n  *thorlab-probe-*) FAKE_MS=50 FAKE_TASKS= FAKE_FINDINGS= exec node ${JSON.stringify(FAKE_THOR)} "$@" ;;\nesac\nexec node ${JSON.stringify(FAKE_THOR)} "$@"\n`
for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(thorDir, n), wrapper, { mode: 0o755 })
fs.writeFileSync(path.join(thorDir, 'thor-lab-example.lic'), 'stand-in license file')
fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ thorDir, resultsDir: sb.results, maxConcurrent: 1, threadBudget: 4 }))
const live = liveFindings() // 16 findings, 8 of them the vendor's updater
const env = { FAKE_FINDINGS: JSON.stringify(live), FAKE_FINDING_MS: '400', FAKE_MS: '12000', FAKE_COMMAND_DELAY: '300' }
const evidence = path.join(sb.base, 'evidence')
fs.mkdirSync(evidence)

// Scan A: the fixture. Scan B, another image: the vendor's updater (14: 7 Warnings, 7 Notices) and the macro documents (20 Notices) are
// there too, the scripts and the Alerts are not; three Alerts of its own.
const all = fixtureFindings()
const a = writeFixtureRun(sb.results, { name: 'WKS-A', id: 'aaaa1111' })
const otherAlerts = all.slice(24, 27).map((f, i) => ({ ...f, subject: { ...f.subject, path: `C:\\ProgramData\\Other\\drop${i}.exe` }, reasons: [{ ...f.reasons[0], signature: { ...f.reasons[0].signature, rule_name: 'MAL_Other_Family' } }] }))
const b = writeFixtureRun(sb.results, { name: 'WKS-B', id: 'bbbb2222', findings: [...all.slice(0, 14), ...all.slice(30), ...otherAlerts] })
const B_TOTAL = 14 + 20 + 3
const triageB = path.join(b.dir, 'triage.json')
const exports = path.join(sb.base, 'exports')
fs.mkdirSync(exports)
const setFile = path.join(exports, 'client-noise.thor-filters.json')

const count = (page) => page.locator('.fbar__count').innerText().then((t) => t.trim())
const dialog = (page) => page.locator('.dialog')
const filtersIn = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).filters.map((f) => f.text) : [])
const openRun = async (page, id) => {
  await go(page, `#/scans/${id}`)
  await page.waitForSelector('.frow')
  await sleep(400)
  if ((await page.locator('#exclusion-filters').count()) === 0) await page.locator('.xbtn').click()
  await page.locator('#exclusion-filters').waitFor()
}
/** The next save or open dialog answers with this file. */
const answerSave = (app, f) => app.evaluate(({ dialog }, f) => void (dialog.showSaveDialog = async () => ({ canceled: false, filePath: f })), f)
const answerOpen = (app, f) => app.evaluate(({ dialog }, f) => void (dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] })), f)
const panelButton = (page, name) => page.locator('#exclusion-filters').getByRole('button', { name, exact: true })
const hide = async (page, text) => {
  await page.locator('.xadd input').fill(text)
  await page.locator('.xadd').getByRole('button', { name: 'Hide' }).click()
  await sleep(300)
}
const notice = (page) => page.locator('.fnotice__bar')
/** The message of an import: the message before it (a filter set by hand) may still be on screen for a moment. */
const importNotice = (page) => notice(page).filter({ hasText: 'Imported' })

let { app, page } = await launch(sb, { env })
try {
  await showOnVirtualDisplay(app, page)
  await setSize(app, 1500, 900)

  console.log('scan A: the filters to take along')
  await openRun(page, a.id)
  check((await panelButton(page, 'Import…').count()) === 1, 'the list of filters offers Import')
  const exportBtn = panelButton(page, 'Export…')
  check((await exportBtn.getAttribute('aria-disabled')) === 'true' && /nothing to export yet: add a filter, or hide the matches of a rule, first/.test((await exportBtn.getAttribute('title')) ?? ''), 'Export is there and switched off, with the reason, while there is no filter')
  await hide(page, 'SUSP_Vendor_Updater')
  await hide(page, 'SUSP_Office_Macro')
  check((await page.locator('#exclusion-filters .xchip').count()) === 2, 'two filters are set in scan A')
  // A relevant mark in A: it belongs to this case and must not travel.
  await page.evaluate(async (id) => {
    const page = await window.lab.findings(id, { offset: 0, limit: 1 })
    await window.lab.setRelevant(id, page.rows[0].seq, true, page.rows[0].key)
  }, a.id)

  console.log('export')
  await answerSave(app, path.join(a.dir, 'run.json'))
  const runJsonBefore = sha(path.join(a.dir, 'run.json'))
  await exportBtn.click()
  await dialog(page).getByRole('heading', { name: 'Export filters' }).waitFor()
  check((await dialog(page).innerText()).includes('Writes the 2 text filters of this scan'), 'the export says what it writes')
  await dialog(page).getByLabel('Name').fill('Client image noise')
  await dialog(page).getByLabel('Description').fill('Vendor updater and macro documents\nof our client image')
  await dialog(page).getByRole('button', { name: 'Choose file and export' }).click()
  await dialog(page).getByRole('alert').waitFor()
  check(/Inside a scan's results folder, use a file name that ends in \.thor-filters\.json/.test(await dialog(page).getByRole('alert').innerText()), 'an export over a file of a scan is refused')
  check(sha(path.join(a.dir, 'run.json')) === runJsonBefore, 'and run.json is untouched')
  await answerSave(app, setFile)
  await dialog(page).getByRole('button', { name: 'Choose file and export' }).click()
  await dialog(page).locator('.handover-path').waitFor()
  check((await dialog(page).locator('.handover-path').innerText()).includes(setFile), 'the dialog says where the file was saved')
  check((await dialog(page).getByRole('button', { name: 'Show in folder' }).count()) === 1, 'and offers to show it in its folder')
  const data = JSON.parse(fs.readFileSync(setFile, 'utf8'))
  check(data.format === 'thor-ui-filters' && data.version === 1 && data.appVersion === version && !Number.isNaN(Date.parse(data.exportedAt)), 'the file has the format, its version, the app version and the export time')
  check(data.name === 'Client image noise' && data.description === 'Vendor updater and macro documents\nof our client image', 'and the name and description')
  check(JSON.stringify(data.filters.map((f) => f.text)) === JSON.stringify(['SUSP_Vendor_Updater', 'SUSP_Office_Macro']) && data.filters.every((f) => !Number.isNaN(Date.parse(f.createdAt))), 'and each filter with its text and creation time')
  check(!/relevant|"key"|"note/.test(fs.readFileSync(setFile, 'utf8')), 'no relevant marks and no notes in it')
  await snap(page, '01-export')
  await dialog(page).getByRole('button', { name: 'Close' }).click()

  console.log('scan B, another image: import with a preview')
  await openRun(page, b.id)
  check((await count(page)) === `${B_TOTAL} findings`, `scan B lists ${B_TOTAL} findings`)
  check(!fs.existsSync(triageB), 'and has no decisions yet')
  await answerOpen(app, setFile)
  await panelButton(page, 'Import…').click()
  await dialog(page).getByRole('heading', { name: 'Import filters' }).waitFor()
  const text = await dialog(page).innerText()
  check(text.includes('Client image noise') && text.includes('Vendor updater and macro documents'), 'the preview names the set and shows its description')
  check(text.includes('client-noise.thor-filters.json') && text.includes(`by THOR UI ${version}`), 'and the file and the version that wrote it')
  check(text.includes('2 filters in the file: 2 new.'), 'it says how many filters are new')
  check(text.includes('The new filters would hide 34 findings: 7 Warnings, 27 Notices.'), 'and how many findings they would hide, by level')
  check((await dialog(page).locator('.banner--warning').innerText()).includes('7 Warnings would be hidden'), 'Warnings among them are said in a warning')
  check((await dialog(page).locator('.fset-list li').count()) === 2 && (await dialog(page).locator('.fset-list li[data-serious]').count()) === 1, 'each new filter is listed, the one that takes Warnings marked')
  check((await dialog(page).locator('.fset-list li[data-serious]').innerText()).includes('7 Warnings, 7 Notices'), 'with what it hides by level')
  check(!fs.existsSync(triageB) && (await count(page)) === `${B_TOTAL} findings`, 'nothing is applied before Import')
  await snap(page, '02-preview')
  await dialog(page).getByRole('button', { name: 'Import 2 filters' }).click()
  await importNotice(page).waitFor()
  const said = await notice(page).innerText()
  check(said.includes('Imported 2 filters from “Client image noise”. They hide 34 findings (7 Warnings, 27 Notices).'), 'the message says what the import did')
  check((await count(page)) === `3 of ${B_TOTAL} shown`, 'the list shows the three findings left')
  check(JSON.stringify(filtersIn(triageB)) === JSON.stringify(['SUSP_Vendor_Updater', 'SUSP_Office_Macro']), 'the filters are saved in triage.json of scan B')
  check((await page.locator('#exclusion-filters .xchip').count()) === 2, 'and listed with the filters')
  await snap(page, '03-imported')

  console.log('one Undo for the whole import')
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await waitFor(async () => (await count(page)) === `${B_TOTAL} findings`, { timeout: 5000, label: 'the findings back' })
  check(filtersIn(triageB).length === 0, 'Undo removes every filter of the import, and that is saved')

  console.log('a filter that is there already is skipped; the same file twice adds nothing')
  await hide(page, 'sUsP_oFfIcE_mAcRo')
  await answerOpen(app, setFile)
  await panelButton(page, 'Import…').click()
  await dialog(page).getByRole('heading', { name: 'Import filters' }).waitFor()
  check((await dialog(page).innerText()).includes('2 filters in the file: 1 new, 1 set in this scan already (skipped).'), 'a filter set already, in another case, is skipped')
  check((await dialog(page).innerText()).includes('The new filter would hide 14 findings: 7 Warnings, 7 Notices.'), 'and only the new one is counted')
  await dialog(page).getByRole('button', { name: 'Import 1 filter' }).click()
  await importNotice(page).waitFor()
  check((await notice(page).innerText()).includes('1 filter was set already.'), 'the message says one was set already')
  check(JSON.stringify(filtersIn(triageB)) === JSON.stringify(['sUsP_oFfIcE_mAcRo', 'SUSP_Vendor_Updater']), 'the import is merged with the filter that was there, never replacing it')
  const before = sha(triageB)
  await answerOpen(app, setFile)
  await panelButton(page, 'Import…').click()
  await dialog(page).getByRole('heading', { name: 'Nothing to import' }).waitFor()
  check((await dialog(page).innerText()).includes('All 2 filters of this file are set in this scan already. Nothing is added.'), 'importing the same file again says that nothing is added')
  check((await dialog(page).getByRole('button', { name: /^Import/ }).count()) === 0, 'and offers no Import')
  await page.keyboard.press('Escape')
  check((await dialog(page).count()) === 0 && sha(triageB) === before, 'Escape closes it and nothing changed')

  console.log('files that are refused, and change nothing')
  const refuse = async (name, body, message, what) => {
    const f = path.join(exports, name)
    fs.writeFileSync(f, body)
    await answerOpen(app, f)
    await panelButton(page, 'Import…').click()
    await dialog(page).getByRole('heading', { name: 'The filters were not imported' }).waitFor()
    const t = await dialog(page).innerText()
    check(t.includes(name) && message.test(t) && t.includes('Nothing was changed.'), what)
    await dialog(page).getByRole('button', { name: 'Close' }).click()
    check(sha(triageB) === before && (await page.locator('#exclusion-filters .xchip').count()) === 2, '  and nothing changed')
  }
  const good = fs.readFileSync(setFile, 'utf8')
  await refuse('damaged.thor-filters.json', good.slice(0, good.length / 2), /not valid JSON/, 'a damaged file is refused')
  await refuse('newer.thor-filters.json', good.replace('"version": 1', '"version": 2'), /newer version of THOR UI \(format version 2\).*Update THOR UI/s, 'a file of a newer format version is refused, with what to do')
  await refuse('invalid.thor-filters.json', JSON.stringify({ format: 'thor-ui-filters', version: 1, filters: [{ text: 'PsExec' }, { text: 'ab' }] }), /Filter 2 has a text shorter than 3 characters: “ab”/, 'a file with a filter that is too short is refused whole, naming the filter')
  await refuse('triage.json', fs.readFileSync(triageB, 'utf8'), /triage\.json of a scan, not an exported filter set/, "a scan's triage.json is refused, and named as such")
  await snap(page, '04-refused')

  console.log('what a file says is shown as text')
  const html = path.join(exports, 'html.thor-filters.json')
  fs.writeFileSync(html, JSON.stringify({ format: 'thor-ui-filters', version: 1, name: '<img src=x onerror="window.__pwned=1">', description: '<b>bold</b>', filters: [{ text: '<script>alert(1)</script>' }] }))
  await answerOpen(app, html)
  await panelButton(page, 'Import…').click()
  await dialog(page).getByRole('heading', { name: 'Import filters' }).waitFor()
  const t2 = await dialog(page).innerText()
  check(t2.includes('<img src=x onerror="window.__pwned=1">') && t2.includes('<b>bold</b>') && t2.includes('<script>alert(1)</script>'), 'the name, the description and the filter are shown as they are written')
  check((await dialog(page).locator('img, b, script').count()) === 0 && !(await page.evaluate(() => window.__pwned)), 'and none of it becomes an element')
  await dialog(page).getByRole('button', { name: 'Cancel' }).click()
  check(sha(triageB) === before, 'Cancel applies nothing')

  console.log('after a restart')
  await closeApp(app, page)
  ;({ app, page } = await launch(sb, { env }))
  await openRun(page, b.id)
  check((await count(page)) === `3 of ${B_TOTAL} shown` && (await page.locator('#exclusion-filters .xchip').count()) === 2, 'the imported filters are still applied')

  console.log('a scan that is still running')
  const started = await page.evaluate((e) => window.lab.start({ sourceHostname: 'WKS-LIVE', roots: [e], mappings: [], targetOs: 'auto', threads: 2, excludePaths: [] }), evidence)
  if (!started.summary) throw new Error(`the scan did not start: ${JSON.stringify(started.issues)}`)
  const liveId = started.summary.config.id
  const liveRun = () => runById(page, liveId)
  await openRun(page, liveId)
  check((await liveRun()).state === 'Running', 'the scan is running')
  await answerOpen(app, setFile)
  await panelButton(page, 'Import…').click()
  await dialog(page).getByRole('heading', { name: 'Import filters' }).waitFor()
  check(/so far/.test(await dialog(page).locator('.fset-effect').innerText()), 'the preview counts the findings so far')
  await dialog(page).getByRole('button', { name: 'Import 2 filters' }).click()
  await importNotice(page).waitFor()
  check((await notice(page).innerText()).includes('Findings that arrive and contain their text are hidden too.'), 'the message says that findings still to come are hidden too')
  check((await liveRun()).state === 'Running', 'the import was made while the scan ran')
  await waitFor(async () => (await liveRun()).state.startsWith('Completed'), { timeout: 90000, label: 'the scan to end' })
  await sleep(1500)
  const more = page.getByRole('button', { name: 'Show new findings' })
  if (await more.count()) await more.click()
  await sleep(800)
  check((await count(page)) === `${live.length / 2} of ${live.length} shown`, `${live.length / 2} of ${live.length} shown: the vendor's findings that arrived after the import are hidden`)
  check(filtersIn(path.join((await liveRun()).config.outputDir, 'triage.json')).length === 2, 'the imported filters are saved with that scan')
  check(page.errors.length === 0, 'no errors on the page')
} finally {
  await closeApp(app, page).catch(() => undefined)
}
console.log(`\n${checks} checks passed`)
fs.rmSync(sb.base, { recursive: true, force: true })
