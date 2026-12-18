// Matching rules in the real application (Electron, built with `npm run build`): the tab that lists the rules that matched the findings of
// a scan, by number of findings, with their counts by level; a rule's details (what deactivating it does, where its findings are, the rules
// that matched them too); deactivating a rule (its findings leave the list, unless a rule that is on matched them too or they are relevant),
// Undo; the rule as a selection of the Findings tab, Review of what a deactivated rule hides; the rule actions on the reasons of a finding;
// the deactivated rules in the Hidden panel; a filter set that carries a deactivated rule into the scan of another image; all of it after a
// restart; and a rule deactivated while the scan runs (its findings that arrive later are hidden too). The finished scans are SIMULATED
// (scripts/triage-fixture.mjs), the running one comes from the simulated scanner tests/helpers/fake-thor.cjs; nothing here is a THOR result.
// macOS and Linux (the stand-in THOR is a shell script).
//   node scripts/e2e-matching-rules.mjs            (SHOTS=<folder> keeps screenshots of the steps there)
import fs from 'node:fs'
import path from 'node:path'
import { closeApp, FAKE_THOR, go, launch, makeSandbox, runById, setSize, showOnVirtualDisplay, sleep, waitFor } from './e2e-lib.mjs'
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

const sb = makeSandbox({ seedRealRun: false, settings: { maxConcurrent: 1, threadBudget: 4 } })
// The license check and the scan both start THOR: a stand-in whose probe runs end at once and whose scans last (see e2e-triage.mjs).
const thorDir = path.join(sb.base, 'thor')
fs.mkdirSync(thorDir)
const wrapper = `#!/bin/sh\ncase "$*" in\n  *thorlab-probe-*) FAKE_MS=50 FAKE_TASKS= FAKE_FINDINGS= exec node ${JSON.stringify(FAKE_THOR)} "$@" ;;\nesac\nexec node ${JSON.stringify(FAKE_THOR)} "$@"\n`
for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(thorDir, n), wrapper, { mode: 0o755 })
fs.writeFileSync(path.join(thorDir, 'thor-lab-example.lic'), 'stand-in license file')
fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ thorDir, resultsDir: sb.results, maxConcurrent: 1, threadBudget: 4 }))
const live = liveFindings() // 16 findings: 8 of the vendor's updater, 8 of SUSP_Dropper
const env = { FAKE_FINDINGS: JSON.stringify(live), FAKE_FINDING_MS: '500', FAKE_MS: '14000', FAKE_COMMAND_DELAY: '300' }
const evidence = path.join(sb.base, 'evidence')
fs.mkdirSync(evidence)

// Scan A: the fixture (the vendor's updater 14, scripts 10 Warnings, 6 Alerts, 20 macro documents), and four more:
//  - two documents a Sigma rule matched too (Warnings): deactivating the macro rule leaves them in the list;
//  - one document whose second reason THOR did not log (reason_count 2): the rules cannot hide it;
//  - one finding whose rule name is HTML: it is shown as text.
const all = fixtureFindings()
const macro = all[30]
const reasonOf = (rule, kind, summary) => ({ type: 'reason', summary, signature: { score: 60, rule_name: rule, kind, description: `About ${rule}`, author: 'Someone' }, matched: [] })
const SIGMA = 'Suspicious Macro Execution'
const HTML_RULE = '<img src=x onerror=alert(1)>Rule'
const extra = [
  ...[0, 1].map((i) => ({
    ...macro,
    meta: { ...macro.meta, level: 'Warning' },
    score: 75,
    subject: { ...macro.subject, path: `C:\\Users\\bob\\Documents\\macro-run${i}.docm` },
    reasons: [macro.reasons[0], reasonOf(SIGMA, 'Sigma Rule', `Sigma rule ${SIGMA}`)],
    reason_count: 2
  })),
  { ...macro, subject: { ...macro.subject, path: 'C:\\Users\\bob\\Documents\\partial.docm' }, reason_count: 2 },
  { ...macro, subject: { ...macro.subject, path: 'C:\\Users\\bob\\Documents\\html.docm' }, reasons: [reasonOf(HTML_RULE, 'YARA Rule', 'YARA rule with markup')] }
]
const A_TOTAL = all.length + extra.length // 54
const a = writeFixtureRun(sb.results, { name: 'WKS-A', id: 'aaaa1111', findings: [...all, ...extra] })
// Scan B, another image: the vendor's updater and the macro documents.
const b = writeFixtureRun(sb.results, { name: 'WKS-B', id: 'bbbb2222', findings: [...all.slice(0, 14), ...all.slice(30)] })
const B_TOTAL = 14 + 20
const exports = path.join(sb.base, 'exports')
fs.mkdirSync(exports)
const setFile = path.join(exports, 'macro-noise.thor-filters.json')

const MACRO = 'SUSP_Office_Macro'
const count = (page) => page.locator('.fbar__count:visible').innerText().then((t) => t.trim())
const rulesIn = (dir) => {
  const f = path.join(dir, 'triage.json')
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')).rules ?? []) : []
}
const ruleRow = (page, name) => page.locator('.rtable tbody tr', { has: page.locator('.rname__name', { hasText: name }) })
const cells = async (page, name) => (await ruleRow(page, name).locator('td').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
/** The message of the Matching rules tab, and the one of the Findings tab. */
const notice = (page) => page.locator('.rules .fnew .banner')
const listNotice = (page) => page.locator('.fnotice__bar')
/** A message with this text: the message before it may still be on screen for a moment. */
const saying = (loc, text) => loc.filter({ hasText: text })
const panel = (page) => page.locator('.rpanel')
const dialog = (page) => page.locator('.dialog')
const answerSave = (app, f) => app.evaluate(({ dialog }, f) => void (dialog.showSaveDialog = async () => ({ canceled: false, filePath: f })), f)
const answerOpen = (app, f) => app.evaluate(({ dialog }, f) => void (dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] })), f)
const openRules = async (page, id) => {
  await go(page, `#/scans/${id}/rules`)
  await page.locator('.rtable tbody tr').first().waitFor()
  await sleep(300)
}
const openFindings = async (page) => {
  await scanTab(page, 'Findings').click()
  await page.waitForSelector('.frow')
  await sleep(400)
}
/** A tab of the scan (they are links: the address says which one is open). */
const scanTab = (page, name) => page.locator('.tabnav a.tabnav__item', { hasText: name })
const hiddenLabel = (page) => page.locator('.xbtn').getAttribute('aria-label')

let { app, page } = await launch(sb, { env })
try {
  await showOnVirtualDisplay(app, page)
  await setSize(app, 1600, 960)

  console.log('the list of rules')
  await openRules(page, a.id)
  check((await scanTab(page, 'Matching rules').getAttribute('aria-current')) === 'page', 'the scan has a Matching rules tab, and the address opens it')
  check((await count(page)) === `6 rules · ${A_TOTAL} findings`, `it counts the rules and the findings (${await count(page)})`)
  const first = await page.locator('.rtable tbody tr .rname__name').first().innerText()
  check(first === MACRO, 'the rule with the most findings comes first')
  const c = await cells(page, MACRO)
  // Rule, Score, Findings, Alerts, Warnings, Notices, Only rule, button
  check(c[2] === '23' && c[3] === '0' && c[4] === '2' && c[5] === '21' && c[6] === '20', `its row: 23 findings, 0 Alerts, 2 Warnings, 21 Notices, 20 matched by it alone (${c.slice(1, 7).join(' | ')})`)
  check((await ruleRow(page, HTML_RULE).count()) === 1 && (await page.locator('.rtable img').count()) === 0, 'a rule name that is HTML is shown as text')
  await page.getByLabel('Search rules').fill('vendor')
  await sleep(200)
  check((await count(page)).startsWith('1 of 6 rules') && (await page.locator('.rtable tbody tr').count()) === 1, 'the search finds a rule by its name')
  await page.getByLabel('Search rules').fill('')
  await page.getByLabel('Filter by type of rule').selectOption('Sigma Rule')
  await sleep(200)
  check((await page.locator('.rtable tbody tr .rname__name').allInnerTexts()).join() === SIGMA, 'the type of rule narrows the list to the Sigma rule')
  await page.getByLabel('Filter by type of rule').selectOption('')
  await page.locator('.rtable thead').getByRole('button', { name: 'Alerts' }).click()
  await sleep(200)
  check((await page.locator('.rtable tbody tr .rname__name').first().innerText()) === 'MAL_Evil_Loader', 'sorted by Alerts, the rule with the Alerts comes first')
  await page.locator('.rtable thead').getByRole('button', { name: 'Findings' }).click()
  await sleep(200)

  console.log("a rule's details")
  await ruleRow(page, MACRO).locator('.rname').click()
  await panel(page).waitFor()
  const effect = (await panel(page).locator('.rpanel__effect').innerText()).replace(/\s+/g, ' ')
  check(effect.includes('20 findings leave the list: 20 Notices.'), 'deactivating it would hide the 20 Notices only it matched')
  check(effect.includes('2 findings stay: another rule matched them too, and its matches are not hidden.'), 'the 2 a Sigma rule matched too would stay')
  check(effect.includes('1 finding stays: THOR logged only some of its reasons'), 'and the one whose reasons THOR did not all log')
  check((await panel(page).locator('.banner').count()) === 0 && (await panel(page).innerText()).includes('None of its 2 Warnings would be hidden'), 'no warning: none of its Warnings would be hidden, and it says so')
  check((await panel(page).locator('.rpanel__place').first().innerText()).includes('Documents'), 'it says where its findings are')
  await panel(page).getByRole('button', { name: new RegExp(`^${SIGMA}`) }).click()
  await sleep(500)
  check((await panel(page).locator('.dpanel__title').innerText()) === SIGMA, 'a rule that matched the same findings opens with a click')
  await ruleRow(page, 'SUSP_PowerShell_Download').locator('.rname').click()
  await sleep(500)
  check(((await panel(page).locator('.banner').innerText()) ?? '').includes('It would hide 10 Warnings'), 'a rule whose Warnings it would hide says so in a warning')
  await snap(page, '1-rule-details')
  await page.keyboard.press('ArrowDown')
  await sleep(300)
  check((await page.locator('.rtable tbody tr[aria-selected="true"] .rname__name').innerText()) !== 'SUSP_PowerShell_Download', 'Down moves to the next rule')

  console.log('deactivating a rule')
  await page.getByRole('button', { name: `Hide the matches of ${MACRO}`, exact: true }).click()
  await saying(notice(page), `Hid the matches of ${MACRO}`).waitFor()
  const said = (await notice(page).innerText()).replace(/\s+/g, ' ')
  check(said.includes(`Hid the matches of ${MACRO}. That hides 20 findings (20 Notices). 2 findings stay in the list: another rule matched them too, and its matches are not hidden. 1 finding stays in the list: THOR logged only some of its reasons.`), `the message says what it hides and what stays (${said.slice(0, 120)}…)`)
  check((await ruleRow(page, MACRO).getAttribute('data-off')) === 'true' && (await page.getByRole('button', { name: `Show the matches of ${MACRO}`, exact: true }).count()) === 1, 'the row says Matches hidden and offers Show matches')
  check(rulesIn(a.dir).length === 1 && rulesIn(a.dir)[0].name === MACRO && rulesIn(a.dir)[0].kind === 'YARA Rule', "it is saved in the scan's triage.json")
  await notice(page).getByRole('button', { name: 'Undo' }).click()
  await waitFor(async () => (await ruleRow(page, MACRO).getAttribute('data-off')) === null, { timeout: 5000, label: 'the rule on again' })
  check(rulesIn(a.dir).length === 0, 'Undo activates it again, and the file says so')
  await page.getByRole('button', { name: `Hide the matches of ${MACRO}`, exact: true }).click()
  await saying(notice(page), `Hid the matches of ${MACRO}`).waitFor()
  await page.locator('.rules').getByRole('button', { name: /^Matches hidden/ }).click()
  await sleep(200)
  check((await page.locator('.rtable tbody tr').count()) === 1, 'the Matches hidden chip lists only that rule')
  await page.locator('.rules').getByRole('button', { name: /^Matches hidden/ }).click()
  await snap(page, '2-deactivated')

  console.log('the Findings tab')
  await openFindings(page)
  check((await count(page)) === `${A_TOTAL - 20} of ${A_TOTAL} shown`, `the 20 findings only that rule matched left the list (${await count(page)})`)
  check((await hiddenLabel(page)) === 'Hidden: 20 findings, by 1 rule', 'the Hidden button counts them and names the rule')
  await scanTab(page, 'Matching rules').click()
  await ruleRow(page, MACRO).locator('.rname').click()
  await panel(page).getByRole('button', { name: 'Show findings' }).click()
  await page.locator('.chip--rule').waitFor()
  await sleep(500)
  check((await page.evaluate(() => location.hash)).includes(`rule=${encodeURIComponent(`YARA Rule|${MACRO}`)}`), 'Show findings opens the Findings tab with the rule in the address')
  check((await page.locator('.chip--rule').innerText()).trim() === MACRO, 'a chip in the filter bar names the rule')
  check((await count(page)) === `3 of ${A_TOTAL} shown`, 'the list shows the 3 findings of the deactivated rule that stay: 2 the Sigma rule matched too, 1 partial')
  check((await page.locator('.fnew .banner', { hasText: 'are hidden. The list shows only those of its findings' }).count()) === 1, 'a line says that the matches of the rule are hidden')
  await page.getByRole('button', { name: 'Look at hidden matches' }).click()
  await page.getByRole('button', { name: 'Back to the list' }).waitFor()
  await sleep(500)
  check((await count(page)) === `20 of ${A_TOTAL} shown`, 'Review lists the 20 findings it hides')
  await snap(page, '3-review-rule')
  await page.locator('.frow').first().click()
  await sleep(300)
  await page.keyboard.press('m')
  await waitFor(async () => (await page.evaluate((id) => window.lab.triage(id), a.id)).hidden === 19, { timeout: 5000, label: 'one less hidden' })
  check(true, 'a finding marked relevant there is no longer hidden')
  await page.getByRole('button', { name: 'Back to the list' }).click()
  await sleep(500)
  check((await count(page)) === `4 of ${A_TOTAL} shown`, 'back in the list of the rule, the relevant one is in it')
  await page.getByRole('button', { name: 'Show the findings of all rules' }).click()
  await sleep(500)
  check((await count(page)) === `${A_TOTAL - 19} of ${A_TOTAL} shown` && (await page.locator('.chip--rule').count()) === 0, 'the X of the chip shows the findings of all rules again')

  console.log('the reasons of a finding')
  await page.getByLabel('Search findings').fill('macro-run0')
  await sleep(600)
  await page.locator('.frow').first().click()
  await page.getByRole('tab', { name: /^Reasons/ }).click()
  await page.locator('.reason__actions').first().waitFor()
  const reasons = page.locator('.reason')
  const macroReason = reasons.filter({ hasText: MACRO })
  const sigmaReason = reasons.filter({ hasText: SIGMA })
  check((await macroReason.locator('.reason__off').count()) === 1 && (await macroReason.getByRole('button', { name: 'Show matches' }).count()) === 1, "the macro rule's reason says Matches hidden and offers Show matches")
  check((await sigmaReason.getByRole('button', { name: 'Hide matches' }).count()) === 1, "the Sigma rule's reason offers Hide matches")
  await sigmaReason.getByRole('button', { name: 'Findings of this rule' }).click()
  await sleep(500)
  check((await page.locator('.chip--rule').innerText()).trim() === SIGMA, 'Findings of this rule selects the rule in the list')
  await page.getByRole('button', { name: 'Show the findings of all rules' }).click()
  await macroReason.getByRole('button', { name: 'Show matches' }).click()
  await waitFor(async () => rulesIn(a.dir).length === 0, { timeout: 5000, label: 'the rule on' })
  await waitFor(async () => (await hiddenLabel(page)) === 'Hidden: 0 findings, by 0 filters', { timeout: 5000, label: 'the Hidden button' }).catch(() => undefined)
  check((await hiddenLabel(page)) === 'Hidden: 0 findings, by 0 filters', 'Show matches there brings its findings back')
  await macroReason.getByRole('button', { name: 'Hide matches' }).click()
  await waitFor(async () => rulesIn(a.dir).length === 1, { timeout: 5000, label: 'the rule off' })
  check(true, 'and Hide matches hides them again')
  await page.getByLabel('Search findings').fill('')

  console.log('the Hidden panel')
  await page.locator('.xbtn').click()
  const xpanel = page.locator('#exclusion-filters')
  await xpanel.waitFor()
  const chip = xpanel.locator('.xlist[aria-label="Rules with hidden matches"] .xchip')
  const chipText = (await chip.count()) === 1 ? (await chip.innerText()).replace(/\s+/g, ' ') : `${await chip.count()} chips`
  check(chipText.includes(MACRO) && chipText.includes('19 Notices'), `it lists the rule with what hiding its matches hides (${chipText})`)
  await snap(page, '4-hidden-panel')
  await chip.getByRole('button', { name: `Show the matches of ${MACRO} again` }).click()
  await waitFor(async () => rulesIn(a.dir).length === 0, { timeout: 5000, label: 'the rule on' })
  // The panel follows the saved state a moment later.
  await waitFor(async () => (await xpanel.locator('.xlist[aria-label="Rules with hidden matches"]').count()) === 0, { timeout: 5000, label: 'the panel without the rule' }).catch(() => undefined)
  check((await xpanel.locator('.xlist[aria-label="Rules with hidden matches"]').count()) === 0, 'it can show the matches of the rule again')
  await page.evaluate(([id, key]) => window.lab.deactivateRules(id, [{ key }]), [a.id, `YARA Rule|${MACRO}`])

  console.log('a filter set with the rule')
  await page.reload()
  await page.waitForSelector('.frow')
  if ((await xpanel.count()) === 0) await page.locator('.xbtn').click()
  const exportBtn = xpanel.getByRole('button', { name: 'Export…', exact: true })
  check((await exportBtn.getAttribute('aria-disabled')) !== 'true', 'Export works with hidden rule matches and no filter')
  await answerSave(app, setFile)
  await exportBtn.click()
  check((await dialog(page).innerText()).includes('Writes the 1 rule with hidden matches of this scan'), 'the export says that it writes the rule')
  await dialog(page).getByLabel('Name').fill('Macro documents')
  await dialog(page).getByRole('button', { name: 'Choose file and export' }).click()
  await dialog(page).locator('.handover-path').waitFor()
  const set = JSON.parse(fs.readFileSync(setFile, 'utf8'))
  check(set.filters.length === 0 && set.rules.length === 1 && set.rules[0].name === MACRO && set.rules[0].kind === 'YARA Rule', `the file holds the rule by name and type (${fs.statSync(setFile).size} bytes)`)
  await dialog(page).getByRole('button', { name: 'Close' }).click()

  await go(page, `#/scans/${b.id}`)
  await page.waitForSelector('.frow')
  await sleep(400)
  if ((await xpanel.count()) === 0) await page.locator('.xbtn').click()
  await answerOpen(app, setFile)
  await xpanel.getByRole('button', { name: 'Import…', exact: true }).click()
  await dialog(page).getByRole('heading', { name: 'Import filters' }).waitFor()
  const preview = (await dialog(page).innerText()).replace(/\s+/g, ' ')
  const item = dialog(page).locator('ul[aria-label="Rules whose matches it hides"] li')
  check((await item.locator('code').innerText()) === MACRO && (await item.locator('.xchip__kind').innerText()) === 'YARA Rule' && (await item.locator('.xchip__n').innerText()) === '20 Notices', 'the preview lists the rule, its type, and what it would hide here')
  check(preview.includes('The new rule would hide 20 findings: 20 Notices.'), 'and counts it')
  await snap(page, '5-import-preview')
  await dialog(page).getByRole('button', { name: 'Import 1 rule' }).click()
  await saying(listNotice(page), 'Imported').waitFor()
  check((await listNotice(page).innerText()).includes('Imported 1 rule with hidden matches from “Macro documents”'), 'the message says what was imported')
  check((await count(page)) === `14 of ${B_TOTAL} shown` && rulesIn(b.dir).length === 1, "the rule hides the 20 documents of B and is saved in B's triage.json")
  await listNotice(page).getByRole('button', { name: 'Undo' }).click()
  await waitFor(async () => (await count(page)) === `${B_TOTAL} findings`, { timeout: 5000, label: 'the findings back' })
  check(rulesIn(b.dir).length === 0, 'one Undo takes the import back')
  await answerOpen(app, setFile)
  await xpanel.getByRole('button', { name: 'Import…', exact: true }).click()
  await dialog(page).getByRole('button', { name: 'Import 1 rule' }).click()
  // The message of the import before (undone) said "Imported" too: wait for this import to be saved.
  await waitFor(async () => rulesIn(b.dir).length === 1, { timeout: 5000, label: 'the import saved' })
  await answerOpen(app, setFile)
  await xpanel.getByRole('button', { name: 'Import…', exact: true }).click()
  await dialog(page).getByRole('heading', { name: 'Nothing to import' }).waitFor()
  check(true, 'the same file again: Nothing to import')
  await dialog(page).getByRole('button', { name: 'Close' }).click()

  console.log('after a restart')
  await closeApp(app, page)
  ;({ app, page } = await launch(sb, { env }))
  await go(page, `#/scans/${b.id}`)
  await page.waitForSelector('.frow')
  await sleep(500)
  check((await count(page)) === `14 of ${B_TOTAL} shown`, 'scan B still hides the documents')
  await openRules(page, a.id)
  check((await ruleRow(page, MACRO).getAttribute('data-off')) === 'true', 'and in scan A the rule is still deactivated')

  console.log('a scan that is still running')
  const started = await page.evaluate((e) => window.lab.start({ sourceHostname: 'WKS-LIVE', roots: [e], mappings: [], targetOs: 'auto', threads: 2, excludePaths: [] }), evidence)
  if (!started.summary) throw new Error(`the scan did not start: ${JSON.stringify(started.issues)}`)
  const liveId = started.summary.config.id
  const liveRun = () => runById(page, liveId)
  await go(page, `#/scans/${liveId}/rules`)
  await ruleRow(page, 'SUSP_Dropper').waitFor({ timeout: 20000 })
  const early = Number((await cells(page, 'SUSP_Dropper'))[2])
  check((await liveRun()).state === 'Running', `the rules of a running scan are listed as they arrive (SUSP_Dropper: ${early} so far)`)
  await page.getByRole('button', { name: 'Hide the matches of SUSP_Dropper', exact: true }).click()
  await saying(notice(page), 'Hid the matches of SUSP_Dropper').waitFor()
  check((await notice(page).innerText()).includes('Its matches that arrive are hidden too.'), 'the message says that its findings still to come are hidden too')
  await waitFor(async () => (await liveRun()).state.startsWith('Completed'), { timeout: 90000, label: 'the scan to end' })
  await sleep(1500)
  check(Number((await cells(page, 'SUSP_Dropper'))[2]) === live.length / 2, `the row kept counting: ${live.length / 2} findings in the end`)
  await openFindings(page)
  const more = page.getByRole('button', { name: 'Show new findings' })
  // The finished scan's list may take the new findings in by itself meanwhile, and the button goes.
  if (await more.count()) await more.click({ timeout: 5000 }).catch(() => undefined)
  await sleep(800)
  check((await count(page)) === `${live.length / 2} of ${live.length} shown`, `${live.length / 2} of ${live.length} shown: the findings of the rule that arrived after it was deactivated are hidden`)
  check(rulesIn((await liveRun()).config.outputDir).length === 1, 'the rule is saved with that scan')
  check(page.errors.length === 0, 'no errors on the page')
} finally {
  await closeApp(app, page).catch(() => undefined)
}
console.log(`\n${checks} checks passed`)
fs.rmSync(sb.base, { recursive: true, force: true })
