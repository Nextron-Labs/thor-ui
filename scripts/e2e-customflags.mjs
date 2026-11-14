// Custom THOR flags (Settings → Advanced), end to end in the built app.
// Part 1 runs against a stand-in scanner (tests/helpers/fake-thor.cjs; no real THOR needed): what the field shows while it is typed in, what
// THOR UI refuses, what the scanner says, what is saved, the notice on New scan, the command of a scan and its Configuration tab.
// Part 2 runs against a real THOR folder (THOR_DIR, default ~/Downloads/thor11-macos-tp) when there is one with a usable license: THOR's own
// answers to good and bad flags, and a real scan with --no-html --no-csv --low-priority --timeout 24.
// SHOTS=<folder> also saves screenshots there.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assertClean, closeApp, go, launch, makeSandbox, root, showOnVirtualDisplay, sleep, waitFor } from './e2e-lib.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}
const SHOTS = process.env.SHOTS
const snap = async (page, name) => {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}

const fake = path.join(root, 'tests', 'helpers', 'fake-thor.cjs')
const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-simthor-'))
for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(fakeDir, n), `#!/bin/sh\nexec node ${JSON.stringify(fake)} "$@"\n`, { mode: 0o755 })
fs.writeFileSync(path.join(fakeDir, 'thor-lab-example.lic'), 'stand-in license file') // without one the first-start dialog opens
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-flags-'))
const evidence = path.join(base, 'evidence')
fs.mkdirSync(evidence, { recursive: true })
fs.writeFileSync(path.join(evidence, 'one.txt'), 'hello')

const flagsField = (page) => page.getByLabel('Custom THOR flags')
const addButton = (page, flag) => page.getByRole('button', { name: `Add ${flag}`, exact: true })
const SHIM = '--log-object "shim cache entry:all"'
// What Settings offers, in its order, and how many arguments each is.
const COMMON = [SHIM, '--sigma-threshold low', '--timestamp-utc', '--truncate 0', '--alert-reason-limit 0', '--file-size-limit 256MB', '--cross-platform-paths', '--memory-dumps']
const tokens = async (page) => page.getByRole('list', { name: 'Arguments added to every scan' }).locator('code').allInnerTexts()
const openSettings = async (page) => {
  await go(page, '#/settings')
  await flagsField(page).waitFor()
}
const save = async (page) => {
  await page.getByRole('button', { name: 'Save changes' }).click()
  await page.getByText('Settings saved').waitFor({ timeout: 10000 })
}
const savedFile = (sb) => JSON.parse(fs.readFileSync(path.join(sb.user, 'settings.json'), 'utf8'))
const answer = (page, text) => page.getByText(text).first().waitFor({ timeout: 15000 })
const startScan = async (page) => {
  await go(page, '#/new')
  await page.getByLabel('Source host name or evidence label').fill('WKS-FLAGS')
  await page.getByLabel('Evidence directory', { exact: true }).fill(evidence)
  await page.getByRole('button', { name: 'Start scan' }).click()
}
const finished = (page, id) =>
  waitFor(async () => (await page.evaluate(() => window.lab.runs())).find((r) => r.config.id === id)?.state?.startsWith('Completed'), { timeout: 90000, interval: 500, label: 'the scan to complete' })
const runIdFromPage = async (page) => {
  await waitFor(async () => /#\/scans\//.test(await page.evaluate(() => location.hash)), { timeout: 60000, label: 'the run page' })
  return page.evaluate(() => location.hash.split('/')[2])
}

console.log('Part 1: the stand-in scanner')
// A CPU budget of 1: the budget is limited to the computer's cores (2 on GitHub's runners for private repositories).
const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: fakeDir, threadBudget: 1, maxConcurrent: 2 } })
let { app, page } = await launch(sb, { env: { FAKE_MS: '1500', FAKE_COMMAND_DELAY: '300', FAKE_BAD_FLAGS: '--bogus-flag', FAKE_BAD_ARGS: 'B' } })
try {
  await showOnVirtualDisplay(app, page) // a refused Start scrolls the banner into view smoothly
  await page.evaluate(() => window.lab.thorInfo(true)) // the license check, once, so that a scan starts quickly
  await openSettings(page)
  check((await flagsField(page).inputValue()) === '', 'settings that never heard of custom flags show an empty field')
  check((await page.getByRole('heading', { name: 'Advanced' }).count()) === 1, 'Settings has an Advanced section')
  check((await flagsField(page).getAttribute('placeholder')) === '--cross-platform-paths --timeout 24', 'the empty field shows --cross-platform-paths and --timeout 24 as its example, not --low-priority')
  check((await page.getByText('Every scan gets').count()) === 0 && (await page.getByText('THOR accepts these flags.').count()) === 0, 'and says nothing about flags while there are none')

  console.log('what THOR UI refuses')
  await flagsField(page).fill('--threads 4')
  const error = page.locator('.field__error', { hasText: '--threads is not accepted here' })
  await error.waitFor()
  check(/Performance/.test(await error.innerText()), 'a flag THOR UI sets itself is refused at once, and the message says where to set it')
  // Save is not switched off (audit M-25): the bar says what keeps it from saving, and a click leads to the field and saves nothing.
  const savedBefore = await page.evaluate(() => window.lab.getSettings().then((s) => s.customFlags ?? ''))
  check(/Not saved yet: Custom flags: --threads is not accepted here/.test(await page.locator('.savebar').innerText()), 'and cannot be saved: the bar says why')
  await page.getByRole('button', { name: 'Save changes' }).click()
  check((await page.evaluate(() => window.lab.getSettings().then((s) => s.customFlags ?? ''))) === savedBefore && (await flagsField(page).evaluate((el) => document.activeElement === el)), 'Save leads to the field and saves nothing')
  check((await page.getByText('THOR accepts these flags.').count()) === 0, 'THOR is not asked about flags that are refused anyway')
  await flagsField(page).fill('--vt-key abc --json x.jsonl')
  await page.locator('.field__error', { hasText: '--json is not accepted here' }).waitFor()
  check((await page.locator('.field__error').count()) === 2, 'several refusals are all shown')
  check(/keeps no keys, tokens or passwords/.test(await page.locator('.field__error').first().innerText()), 'a key is refused with the reason')
  await flagsField(page).fill('--x "never closed')
  await page.locator('.field__error', { hasText: 'is never closed' }).waitFor()
  check(true, 'a quote that is never closed is explained')
  await snap(page, 'flags-refused')

  console.log('what is typed, how it is read, what THOR says')
  await flagsField(page).fill('--low-priority --timeout 24 --stats-csv "/tmp/a b/stats.csv"')
  await answer(page, 'THOR accepts these flags.')
  const shown = await tokens(page)
  check(shown.length === 5 && shown[4] === '/tmp/a b/stats.csv', `the text is shown as the five arguments THOR receives, the quoted one as one (${shown.join(' | ')})`)
  check((await page.getByText('Every scan gets these 5 arguments').count()) === 1, 'with their number')
  await snap(page, 'flags-accepted')
  await flagsField(page).fill('--low-priority --bogus-flag')
  await answer(page, 'THOR does not accept these flags.')
  check((await page.getByText('unknown flag: --bogus-flag').count()) >= 1, 'THOR’s own words for what it does not accept are shown')
  check((await page.getByRole('button', { name: 'Save changes' }).isDisabled()) === false, 'what THOR refuses can still be saved (THOR may be upgraded, or the folder changed later)')
  await flagsField(page).fill('--exclude-component DeepDive B')
  await answer(page, 'THOR does not accept these flags.')
  check(/Positional arguments specified.*\[B\]/.test(await page.locator('.flagcheck').first().innerText()) && /separated by commas/.test(await page.locator('.flagcheck').first().innerText()), 'an argument that belongs to no flag is explained, with what to do about it')
  await snap(page, 'flags-rejected')

  console.log('saving, and discarding')
  await flagsField(page).fill('--low-priority')
  await page.getByText('You have unsaved changes.').waitFor()
  await page.getByRole('button', { name: 'Discard' }).click()
  check((await flagsField(page).inputValue()) === '', 'Discard puts the saved text back')
  await flagsField(page).fill('  --low-priority --timeout 24 \n')
  await answer(page, 'THOR accepts these flags.')
  await save(page)
  check(savedFile(sb).customFlags === '--low-priority --timeout 24', 'Save writes the text to settings.json, without the white space around it')
  check((await page.getByText('You have unsaved changes.').count()) === 0, 'and the page is not left with a change it thinks unsaved')
  check(savedFile(sb).thorDir === fakeDir && savedFile(sb).threadBudget === 1, `the other settings are as they were (${savedFile(sb).threadBudget})`)

  console.log('common flags')
  await openSettings(page)
  await flagsField(page).fill('--low-priority --timeout 24') // as saved above, without the white space the draft still had around it
  const saved = await flagsField(page).inputValue()
  check((await page.getByRole('button', { name: /^Add --/ }).count()) === 8, 'eight common flags are offered, each with an Add button')
  check(!(await page.getByRole('button', { name: /^Add .*--wsl/ }).count()), 'and --wsl is not one of them')
  await snap(page, 'flags-common')
  await addButton(page, SHIM).click()
  check((await flagsField(page).inputValue()) === `${saved}\n${SHIM}`, 'Add puts THOR 10’s --printshim, as --log-object, on a line of its own after what is there')
  await waitFor(() => page.evaluate(() => document.activeElement?.tagName === 'TEXTAREA'), { timeout: 5000, interval: 100, label: 'the focus in the text' })
  check(true, 'and the focus is in the text, not on a button that has gone')
  check((await page.getByText('Added', { exact: true }).count()) === 1 && (await addButton(page, SHIM).count()) === 0, 'the flag says Added now, and cannot be added twice')
  for (const f of COMMON.slice(1)) await addButton(page, f).click()
  check((await flagsField(page).inputValue()) === `${saved}\n${COMMON.join('\n')}`, 'the others follow, one line each')
  await answer(page, 'THOR accepts these flags.')
  const sixteen = await tokens(page)
  check(sixteen.length === 16 && sixteen[4] === 'shim cache entry:all' && sixteen[6] === 'low' && sixteen[11] === '0' && sixteen[13] === '256MB' && sixteen[15] === '--memory-dumps', `the text is sixteen arguments, the value with spaces one of them (${sixteen.join(' | ')})`)
  check((await page.getByText('Added', { exact: true }).count()) === 8, 'and all eight are marked Added')
  await flagsField(page).fill('--x "never closed')
  await page.locator('.field__error', { hasText: 'is never closed' }).waitFor()
  check((await addButton(page, '--timestamp-utc').isDisabled()) === true, 'while a quote is never closed nothing is added after it')
  await page.getByRole('button', { name: 'Discard' }).click()
  check((await flagsField(page).inputValue()) === saved, 'Discard takes it all back')

  console.log('New scan')
  await go(page, '#/new')
  await page.getByText('Custom flags from').waitFor()
  const notice = await page.locator('.flagnotice').innerText()
  check(/Settings are added to this scan/.test(notice) && /--low-priority/.test(notice) && /24/.test(notice), 'the form says which custom flags this scan gets')
  await page.locator('.flagnotice').scrollIntoViewIfNeeded()
  await snap(page, 'flags-new-scan')

  console.log('a scan with them')
  await startScan(page)
  const id = await runIdFromPage(page)
  await finished(page, id)
  const run = (await page.evaluate(() => window.lab.runs())).find((r) => r.config.id === id)
  check(JSON.stringify(run.config.customFlags) === JSON.stringify(['--low-priority', '--timeout', '24']), 'the scan keeps them in its configuration, split into arguments')
  const given = JSON.parse(fs.readFileSync(path.join(run.config.outputDir, 'args.json'), 'utf8'))
  check(given.slice(-4).join(' ') === '--silent --low-priority --timeout 24', `THOR was started with them at the end (${given.slice(-4).join(' ')})`)
  await go(page, `#/scans/${id}/config`)
  await page.locator('.codeblock').first().waitFor()
  check(/--silent --low-priority --timeout 24$/.test((await page.locator('.codeblock').first().innerText()).trim().replace(/\s+/g, ' ')), 'the effective command ends with them')
  check((await page.getByText('Custom flags', { exact: true }).count()) === 1, 'the Configuration tab has a row for them')
  await snap(page, 'flags-configuration')

  console.log('changing the setting later does not change the scan that is made')
  await openSettings(page)
  await flagsField(page).fill('--no-html')
  await answer(page, 'THOR accepts these flags.')
  await save(page)
  await go(page, `#/scans/${id}/config`)
  await page.locator('.codeblock').first().waitFor()
  check(/--low-priority --timeout 24$/.test((await page.locator('.codeblock').first().innerText()).trim().replace(/\s+/g, ' ')), 'a scan that has run keeps its flags in its command')

  console.log('flags THOR does not accept stop a scan before it starts')
  await openSettings(page)
  await flagsField(page).fill('--bogus-flag')
  await answer(page, 'THOR does not accept these flags.')
  await save(page)
  await go(page, '#/new')
  const banner = page.locator('.banner--error', { hasText: 'The custom flags in Settings cannot be used' })
  await banner.waitFor({ timeout: 15000 })
  check(/unknown flag: --bogus-flag/.test(await banner.innerText()), 'New scan says so before anything is started, with THOR’s words')
  await snap(page, 'flags-new-scan-refused')
  await page.getByLabel('Source host name or evidence label').fill('WKS-FLAGS')
  await page.getByLabel('Evidence directory', { exact: true }).fill(evidence)
  const before = (await page.evaluate(() => window.lab.runs())).length
  // Start is at the bottom of a long form and the banner at the top: a refused start brings the banner into view.
  const scrollDown = () =>
    page.evaluate(() => {
      let el = document.querySelector('.page')
      while (el && !(el.scrollHeight > el.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowY))) el = el.parentElement
      if (el) el.scrollTop = el.scrollHeight
      return !!el
    })
  const inView = () => banner.evaluate((el) => el.getBoundingClientRect().top >= 0 && el.getBoundingClientRect().bottom <= window.innerHeight)
  check(await scrollDown(), 'the form is scrolled to its end, where Start is')
  await sleep(300)
  check(!(await inView()), 'and the banner at the top is out of sight')
  await page.getByRole('button', { name: 'Start scan' }).click()
  await sleep(2500)
  check(await inView(), 'a refused Start brings the banner into view')
  check((await page.evaluate(() => location.hash)) === '#/new', 'Start does not start a scan')
  check((await page.evaluate(() => window.lab.runs())).length === before, 'and no scan is made')
  const started = await page.evaluate(async (d) => window.lab.start(d), { sourceHostname: 'WKS-FLAGS', roots: [evidence], mappings: [], targetOs: 'auto', excludePaths: [] })
  check(!started.summary && started.issues.some((i) => i.field === 'customFlags' && /unknown flag: --bogus-flag/.test(i.message)), 'the main process refuses it as well, whatever the page does')

  console.log('a settings file with something else than text')
  await closeApp(app, page)
  fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ ...savedFile(sb), customFlags: ['--low-priority'] }))
  ;({ app, page } = await launch(sb, { env: { FAKE_MS: '1500', FAKE_BAD_FLAGS: '--bogus-flag' } }))
  await openSettings(page)
  check((await flagsField(page).inputValue()) === '', 'a hand-edited file with a list instead of text starts with no flags')

  console.log('saved flags after a restart')
  await closeApp(app, page)
  fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ ...savedFile(sb), customFlags: '--no-html --timeout 24' }))
  ;({ app, page } = await launch(sb, { env: { FAKE_MS: '1500', FAKE_BAD_FLAGS: '--bogus-flag' } }))
  await openSettings(page)
  check((await flagsField(page).inputValue()) === '--no-html --timeout 24', 'Settings shows the saved flags when the application is started')
  await answer(page, 'THOR accepts these flags.')
  check(!(await page.getByRole('button', { name: 'Save changes' }).count()), 'without a change to save')
  await go(page, '#/new')
  await page.getByText('Custom flags from').waitFor()
  check(true, 'and New scan says that they are added')
  assertClean(page, 'part 1')
} finally {
  await closeApp(app, page)
}

const REAL = process.env.THOR_DIR ?? path.join(os.homedir(), 'Downloads', 'thor11-macos-tp')
if (!fs.existsSync(REAL) || process.env.SKIP_REAL) {
  console.log(`Part 2 skipped: no THOR folder at ${REAL}`)
} else {
  console.log(`Part 2: real THOR (${path.basename(REAL)})`)
  const real = makeSandbox({ seedRealRun: false, settings: { thorDir: REAL, threadBudget: 2, maxConcurrent: 1 } })
  ;({ app, page } = await launch(real))
  try {
    const info = await page.evaluate(() => window.lab.thorInfo(true))
    check(info.ok, `THOR ${info.version} is usable in the folder`)
    await openSettings(page)
    await flagsField(page).fill('--low-priority --timeout 24 --no-html --no-csv -x 60')
    await answer(page, 'THOR accepts these flags.')
    check(true, 'THOR accepts flags it knows')
    await snap(page, 'flags-real-accepted')
    await flagsField(page).fill('--low-priority --bogus-flag')
    await answer(page, 'THOR does not accept these flags.')
    check((await page.locator('.flagcheck').first().innerText()).includes('unknown flag: --bogus-flag'), 'THOR names the flag it does not know')
    await flagsField(page).fill('--timeout abc')
    await answer(page, 'THOR does not accept these flags.')
    check(/invalid argument "abc" for "--timeout"/.test(await page.locator('.flagcheck').first().innerText()), 'THOR says what is wrong with a value')
    await flagsField(page).fill('--timeout')
    await answer(page, 'THOR does not accept these flags.')
    check(/flag needs an argument: --timeout/.test(await page.locator('.flagcheck').first().innerText()), 'and when a value is missing')
    await flagsField(page).fill('--exclude-component DeepDive B')
    await answer(page, 'THOR does not accept these flags.')
    check(/Positional arguments specified, but THOR only uses flags: \[B\]/.test(await page.locator('.flagcheck').first().innerText()), 'and when an argument belongs to no flag')

    await flagsField(page).fill('--low-priority --timeout 24 --no-html --no-csv')
    for (const f of COMMON) await addButton(page, f).click()
    await answer(page, 'THOR accepts these flags.')
    check((await tokens(page)).length === 18, 'THOR accepts what the common flags add to the text, too')
    await snap(page, 'flags-real-common')
    await save(page)
    if (info.licenseUsable === false) {
      console.log('  (no usable license: the real scan is skipped)')
    } else {
      await startScan(page)
      const id = await runIdFromPage(page)
      await finished(page, id)
      const run = (await page.evaluate(() => window.lab.runs())).find((r) => r.config.id === id)
      check(run.state === 'Completed' || run.state === 'Completed with issues', `the real scan ran to its end (${run.state})`)
      check(run.launch.args.slice(-17).join(' ') === '--silent --low-priority --timeout 24 --no-html --no-csv --log-object shim cache entry:all --sigma-threshold low --timestamp-utc --truncate 0 --alert-reason-limit 0 --cross-platform-paths --memory-dumps', 'THOR got the flags at the end of its command line')
      // The file size limit is the limit of the scan: passed once, where THOR UI puts it, and recorded as the limit of the scan.
      check(run.launch.args.filter((a) => a === '--file-size-limit').length === 1 && run.launch.args[run.launch.args.indexOf('--file-size-limit') + 1] === '256MB' && run.config.fileSizeLimit === '256MB', 'and the file size limit of 256 MB once, as the limit of the scan')
      // --timestamp-utc (rc.2): the text log is in UTC; the JSON log keeps the local time, with its offset, which THOR UI reads and shows.
      const first = new Date(JSON.parse(fs.readFileSync(path.join(run.config.outputDir, 'thor.jsonl'), 'utf8').split('\n')[0]).meta.time)
      const text = /^\w{3} +\d+ (\d\d):(\d\d):\d\d/.exec(fs.readFileSync(path.join(run.config.outputDir, 'thor.log'), 'utf8').split('\n')[0])
      check(!!text && Number(text[1]) === first.getUTCHours() && Number(text[2]) === first.getUTCMinutes(), `and wrote the time of its text log in UTC (${text?.[0]})`)
      check(fs.existsSync(path.join(run.config.outputDir, 'thor.jsonl')) && !fs.existsSync(path.join(run.config.outputDir, 'thor.html')) && !fs.existsSync(path.join(run.config.outputDir, 'thor.csv')), 'and left out the HTML report and the CSV, as asked, with the JSON log read as always')
      check(run.reportPath === undefined, 'so the scan has no report to open, and says so by not offering one')
    }
    assertClean(page, 'part 2')
  } finally {
    await closeApp(app, page)
  }
}
fs.rmSync(base, { recursive: true, force: true })
fs.rmSync(fakeDir, { recursive: true, force: true })
console.log('ok')
