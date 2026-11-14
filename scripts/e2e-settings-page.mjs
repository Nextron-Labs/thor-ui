// Settings (audit wave 4.2: M-14, M-24, M-25, M-28, L-48, L-50, L-52, L-69), in the built app with the simulated scanner
// (tests/helpers/fake-thor.cjs); no real THOR.
//  - M-25: without a THOR folder settings can be saved; what blocks saving is said, and Save shows the field.
//  - L-69: numbers are put in range when the field is left, not while typing; "03" is the 3 that is saved; Upgrade asks first.
//  - M-24: leaving Settings with unsaved changes asks: Keep editing, Discard changes, Save and leave.
//  - M-28: closing the window or reloading the page with unsaved changes (Settings, the workflow editor) asks first.
//  - L-50: the THOR folder can be checked again; another one while scans are queued asks first.
//  - M-14: another results folder is refused while scans are queued or running, and otherwise confirmed and listed at once.
//  - L-48: the CPU floor of THOR is said where it raises the limit.  L-52: a notification the system refused is said in Settings.
import fs from 'node:fs'
import path from 'node:path'
import { closeApp, FAKE_THOR, go, launch, makeSandbox, setSize, sleep, standInThorFolder, waitFor } from './e2e-lib.mjs'
import { writeFixtureRun } from './triage-fixture.mjs'

// SOFT=1 goes on after a failed check (to see every reproduction on a build without the fixes); the run still fails.
let soft = 0
const check = (cond, what) => {
  if (!cond && process.env.SOFT === '1') return void (soft++, console.log(`  FAILED  ${what}`))
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}
const unix = process.platform !== 'win32'
/**
 * A THOR folder with the simulated scanner. Its scans take a minute (they are to stay queued and running); its license checks, which THOR
 * UI runs as small scans too, take a moment, as in e2e-triage: a check that took a minute would hold up the other questions to the folder.
 */
const thorFolder = (dir) => {
  if (!unix) return standInThorFolder(dir)
  fs.mkdirSync(dir, { recursive: true })
  const wrapper = `#!/bin/sh\ncase "$*" in\n  *thorlab-probe-*) FAKE_MS=50 exec node ${JSON.stringify(FAKE_THOR)} "$@" ;;\nesac\nexec node ${JSON.stringify(FAKE_THOR)} "$@"\n`
  for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(dir, n), wrapper, { mode: 0o755 })
  fs.writeFileSync(path.join(dir, 'thor-lab-example.lic'), 'stand-in license file')
  return dir
}

const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: '', maxConcurrent: 2, threadBudget: 1 } })
const stored = () => JSON.parse(fs.readFileSync(path.join(sb.user, 'settings.json'), 'utf8'))
const other = path.join(sb.base, 'results-b')
writeFixtureRun(other, { name: 'WKS-B1', id: 'bb000001' })
writeFixtureRun(other, { name: 'WKS-B2', id: 'bb000002' })
writeFixtureRun(sb.results, { name: 'WKS-A1', id: 'aa000001' })
const evidence = path.join(sb.base, 'evidence')
fs.mkdirSync(evidence)

/** Answers the next open dialogs of the main process with these paths. */
const answerDialogs = (app, answers) =>
  app.evaluate(({ dialog }, list) => {
    const queue = [...list]
    dialog.showOpenDialog = async () => {
      const next = queue.shift()
      return next ? { canceled: false, filePaths: [next] } : { canceled: true, filePaths: [] }
    }
  }, answers)
/** Answers the main process's message boxes with `response` and records what they said. */
const answerMessages = (app, response) =>
  app.evaluate(({ dialog }, r) => {
    globalThis.__messages = []
    dialog.showMessageBox = async (...a) => {
      const o = a.length > 1 ? a[1] : a[0]
      globalThis.__messages.push(o.message)
      return { response: r, checkboxChecked: false }
    }
    dialog.showMessageBoxSync = (...a) => {
      const o = a.length > 1 ? a[1] : a[0]
      globalThis.__messages.push(o.message)
      return r
    }
  }, response)
const messages = (app) => app.evaluate(() => globalThis.__messages ?? [])

const field = (page, label) => page.getByLabel(label, { exact: true })
/** What the line under the THOR folder says, once it says `re` (within 10 s); false when it does not. Not a text selector over the page:
 * the whole page's text matches far too easily. */
const thorSays = (re) =>
  waitFor(async () => re.test(await page.locator('.section').first().locator('p[role=status]').innerText().catch(() => '')), { timeout: 10000, interval: 100, label: String(re) }).then(
    () => true,
    () => false
  )
const savebar = (page) => page.locator('.savebar')
const leaveDialog = (page) => page.getByRole('alertdialog', { name: 'Leave Settings without saving?' })

let ok = false
const { app, page } = await launch(sb, { env: { FAKE_MS: '60000', FAKE_COMMAND_DELAY: '200' } })
try {
  await setSize(app, 1300, 900)
  await page.waitForSelector('.dialog--setup')
  await page.getByRole('button', { name: 'Set up later' }).click()

  console.log('without a THOR folder (M-25)')
  await go(page, '#/settings')
  await field(page, 'Maximum concurrent scans').fill('3')
  const save = savebar(page).getByRole('button', { name: 'Save changes' })
  check(await save.isEnabled(), 'Save is not switched off because no THOR folder is set')
  await save.click()
  await waitFor(() => stored().maxConcurrent === 3, { timeout: 5000, interval: 100, label: 'the setting saved' }).catch(() => undefined)
  check(stored().maxConcurrent === 3, 'and it saves')
  await field(page, 'CPU budget (threads)').fill('x')
  const bar = await savebar(page).innerText()
  check(/Not saved yet: CPU budget/.test(bar), `the bar says what keeps it from saving ("${bar.split('\n')[0]}")`)
  await save.click()
  check(await page.evaluate(() => document.activeElement?.getAttribute('aria-invalid') === 'true' && /CPU budget/.test(document.querySelector(`label[for="${document.activeElement.id}"]`)?.textContent ?? '')), 'and Save takes the keyboard to that field')
  await savebar(page).getByRole('button', { name: 'Discard' }).click()

  console.log('numbers (L-69)')
  await field(page, 'Maximum concurrent scans').fill('65')
  check(/Not saved yet: Maximum concurrent scans: enter a whole number from 1 to 64/.test(await savebar(page).innerText()), 'more than 64 scans at a time is refused')
  await field(page, 'Maximum concurrent scans').fill('03')
  await field(page, 'Maximum concurrent scans').blur()
  await sleep(200)
  check((await field(page, 'Maximum concurrent scans').inputValue()) === '3', '"03" becomes 3 when the field is left')
  check((await savebar(page).getByRole('button', { name: 'Save changes' }).count()) === 0, 'and that is the saved value: nothing to save')
  const supported = await page.evaluate(() => window.lab.capabilities().then((c) => c.notifications !== false))
  if (supported) {
    await page.getByLabel('Enable desktop notifications').check()
    const disk = field(page, 'Low disk threshold (GiB)')
    await disk.fill('')
    await disk.pressSequentially('2')
    check((await disk.inputValue()) === '2', `typing 2 into the cleared threshold gives 2, not 12 (${await disk.inputValue()})`)
    await disk.fill('0')
    await disk.blur()
    check((await disk.inputValue()) === '1', 'a number out of range is put in range when the field is left')
    await savebar(page).getByRole('button', { name: 'Discard' }).click()
  } else console.log('  --  notifications are not supported here: the thresholds are switched off')

  console.log('leaving with unsaved changes (M-24)')
  await field(page, 'Maximum concurrent scans').fill('5')
  await page.locator('.appnav').getByRole('link', { name: 'Scans' }).click()
  await leaveDialog(page).waitFor({ timeout: 3000 }).catch(() => undefined)
  check((await leaveDialog(page).count()) === 1, 'going to Scans asks first')
  await leaveDialog(page).getByRole('button', { name: 'Keep editing' }).click()
  check((await field(page, 'Maximum concurrent scans').inputValue()) === '5', 'Keep editing stays, with the change')
  await page.locator('.appnav').getByRole('link', { name: 'Scans' }).click()
  await leaveDialog(page).getByRole('button', { name: 'Discard changes' }).click()
  await page.waitForSelector('h1:has-text("Scans")')
  check(true, 'Discard changes goes')
  await go(page, '#/settings')
  check((await field(page, 'Maximum concurrent scans').inputValue()) === '3', 'and nothing was saved')
  await field(page, 'Maximum concurrent scans').fill('4')
  await page.locator('.appnav').getByRole('link', { name: 'Scans' }).click()
  await leaveDialog(page).getByRole('button', { name: 'Save and leave' }).click()
  await page.waitForSelector('h1:has-text("Scans")')
  check(stored().maxConcurrent === 4, 'Save and leave saves, and goes')

  console.log('closing or reloading with unsaved changes (M-28)')
  await go(page, '#/settings')
  await field(page, 'Maximum concurrent scans').fill('6')
  await sleep(200)
  await answerMessages(app, 0)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await sleep(600)
  const asked = await messages(app)
  check(asked.some((m) => /^Settings have unsaved changes/.test(m)), `closing the window asks first ("${asked[0] ?? 'nothing'}")`)
  check(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length === 1), 'Keep editing keeps the window')
  await page.evaluate(() => (window.__stillHere = true))
  await answerMessages(app, 0)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.reload())
  await sleep(800)
  check(await page.evaluate(() => window.__stillHere === true).catch(() => false), 'a reload asks too, and Keep editing keeps the page with its changes')
  await savebar(page).getByRole('button', { name: 'Discard' }).click()
  await go(page, '#/workflows/new')
  await page.getByLabel('Name', { exact: true }).fill('Unsaved triage')
  await sleep(200)
  await answerMessages(app, 0)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await sleep(600)
  const askedFlow = await messages(app)
  check(askedFlow.some((m) => m.includes('“Unsaved triage” has unsaved changes')), `so does a workflow in the editor ("${askedFlow[0] ?? 'nothing'}")`)
  await page.locator('.appnav').getByRole('link', { name: 'Scans' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click()

  console.log('the THOR folder (L-50)')
  const thorA = thorFolder(path.join(sb.base, 'thor-a'))
  const thorB = thorFolder(path.join(sb.base, 'thor-b'))
  await go(page, '#/settings')
  await answerDialogs(app, [thorA])
  await page.locator('.section').first().getByRole('button', { name: 'Choose…' }).click()
  await page.waitForSelector('text=is ready', { timeout: 20000 })
  const again = page.getByRole('button', { name: 'Check folder again', exact: true })
  check((await again.count()) === 1, 'the THOR folder has "Check folder again"')
  if (unix) {
    // The license check that choosing the folder started has ended: what follows is about the program alone.
    await page.waitForSelector('text=License accepted for this workstation', { timeout: 20000 })
    for (const n of ['thor-macosx', 'thor-linux-64']) fs.chmodSync(path.join(thorA, n), 0o644)
    await again.click()
    check(await thorSays(/^Checked again: (THOR did not start|No THOR)/), 'it finds out that THOR no longer starts')
    for (const n of ['thor-macosx', 'thor-linux-64']) fs.chmodSync(path.join(thorA, n), 0o755)
    await answerDialogs(app, [thorA])
    await page.locator('.section').first().getByRole('button', { name: 'Choose…' }).click()
    check(await thorSays(/^Checked again: THOR \S+ starts\.$/), 'choosing the same folder again checks it again')
    await page.waitForSelector('text=License accepted for this workstation', { timeout: 20000 }).catch(() => undefined)
    check((await page.getByText('License accepted for this workstation').count()) === 1, 'and the license is checked again with it')
  }

  console.log('queued scans (L-50, M-14)')
  await savebar(page).count() // nothing pending
  await page.evaluate(() => window.lab.getSettings().then((s) => window.lab.setSettings({ ...s, maxConcurrent: 1 })))
  const start = async () => {
    const r = await page.evaluate((e) => window.lab.start({ sourceHostname: 'WKS-Q', roots: [e], mappings: [], targetOs: 'auto', excludePaths: [] }), evidence)
    if (!r.summary) throw new Error(`the scan did not start: ${JSON.stringify(r).slice(0, 300)}`)
    return r.summary.config.id
  }
  const ids = [await start(), await start()]
  await waitFor(async () => (await page.evaluate(() => window.lab.runs())).some((r) => r.state === 'Queued'), { timeout: 20000, interval: 200, label: 'a queued scan' })
  await go(page, '#/scans')
  await go(page, '#/settings')
  await answerDialogs(app, [thorB])
  await page.locator('.section').first().getByRole('button', { name: 'Choose…' }).click()
  const thorQuestion = page.getByRole('alertdialog', { name: 'Use another THOR folder?' })
  await thorQuestion.waitFor({ timeout: 3000 }).catch(() => undefined)
  check((await thorQuestion.count()) === 1 && /A scan is queued/.test(await thorQuestion.innerText()), 'another THOR folder while a scan is queued asks first')
  await thorQuestion.getByRole('button', { name: 'Cancel' }).click()
  check(stored().thorDir === thorA, 'Cancel keeps the folder')
  await answerDialogs(app, [other])
  await page.locator('.section').nth(1).getByRole('button', { name: 'Choose…' }).click()
  await savebar(page).getByRole('button', { name: 'Save changes' }).click()
  const resultsQuestion = page.getByRole('alertdialog', { name: 'Use another results folder?' })
  await resultsQuestion.waitFor({ timeout: 3000 }).catch(() => undefined)
  check((await resultsQuestion.count()) === 1 && /queued or running/.test(await resultsQuestion.innerText()), 'another results folder is refused while scans are queued or running, and the dialog says so')
  check(await resultsQuestion.getByRole('button', { name: 'Use this folder' }).isDisabled(), 'it cannot be confirmed')
  await resultsQuestion.getByRole('button', { name: 'Cancel' }).click()
  const refused = await page.evaluate((o) => window.lab.getSettings().then((s) => window.lab.setSettings({ ...s, resultsDir: o })).then(() => 'saved', (e) => String(e.message)), other)
  check(/queued or running/.test(refused), 'the main process refuses it too')
  for (const id of ids) await page.evaluate((i) => window.lab.cancel(i), id)
  await waitFor(async () => (await page.evaluate(() => window.lab.runs())).every((r) => !['Queued', 'Starting', 'Running', 'Finalizing', 'Cancelling'].includes(r.state)), { timeout: 30000, interval: 300, label: 'the scans cancelled' })

  console.log('another results folder (M-14)')
  await savebar(page).getByRole('button', { name: 'Save changes' }).click()
  await resultsQuestion.waitFor({ timeout: 3000 })
  const said = (await resultsQuestion.innerText()).replace(/\s+/g, ' ')
  check(said.includes(other) && /stay in .* on disk/.test(said), `the consequence is said first ("${said.slice(0, 200)}…")`)
  await resultsQuestion.getByRole('button', { name: 'Use this folder' }).click()
  await page.waitForSelector('text=Settings saved', { timeout: 15000 })
  await go(page, '#/scans')
  await sleep(500)
  const listed = await page.evaluate(() => window.lab.runs().then((r) => r.map((x) => x.config.sourceHostname).sort()))
  check(JSON.stringify(listed) === JSON.stringify(['WKS-B1', 'WKS-B2']), `the Scans page lists the new folder's scans at once (${listed.join(', ')})`)
  check((await page.locator('.scanrow, tr', { hasText: 'WKS-B1' }).count()) >= 1, 'and shows them')

  console.log('the CPU floor (L-48)')
  await go(page, '#/settings')
  const cores = await page.evaluate(() => window.lab.capabilities().then((c) => c.cpuCores))
  await field(page, 'CPU budget (threads)').fill('1')
  const help = await page.locator('.field', { has: field(page, 'CPU budget (threads)') }).locator('.field__help').innerText()
  if (100 / cores < 15) check(/cannot be held below 15%/.test(help), `with 1 of ${cores} cores the help says THOR is held to 15 % ("…${help.slice(-110)}")`)
  else check(!/cannot be held below/.test(help), `with 1 of ${cores} cores the budget itself applies, and nothing more is said`)
  await savebar(page).getByRole('button', { name: 'Discard' }).click().catch(() => undefined)

  if (unix) {
    console.log('Upgrade asks first (L-69)')
    const marker = path.join(sb.base, 'util-ran')
    fs.writeFileSync(path.join(thorA, 'thor-util'), `#!/bin/sh\ntouch ${JSON.stringify(marker)}\necho done\n`, { mode: 0o755 })
    await page.getByRole('button', { name: 'Check folder again', exact: true }).click()
    await thorSays(/^Checked again: THOR \S+ starts\.$/)
    await page.getByRole('button', { name: /^Upgrade THOR and signatures/ }).click()
    const upgrade = page.getByRole('alertdialog', { name: 'Upgrade THOR?' })
    await upgrade.waitFor({ timeout: 3000 }).catch(() => undefined)
    check((await upgrade.count()) === 1 && /tech preview|development release/.test(await upgrade.innerText()), 'Upgrade asks first, and names the channel')
    await upgrade.getByRole('button', { name: 'Cancel' }).click()
    await sleep(500)
    check(!fs.existsSync(marker), 'Cancel runs nothing')
  }

  console.log('a notification the system refused (L-52)')
  if (supported) {
    await app.evaluate(({ Notification }) => {
      Notification.prototype.show = function () {
        setTimeout(() => this.emit('failed', {}, 'Refused by the stand-in'), 20)
      }
    })
    const r = await page.evaluate(() => window.lab.testNotification())
    check(!r.ok, 'the stand-in refuses the notification')
    await go(page, '#/scans')
    await go(page, '#/settings')
    await page.getByLabel('Enable desktop notifications').check()
    await page.getByText('The last notification was not shown').waitFor({ timeout: 5000 }).catch(() => undefined)
    check((await page.getByText('Refused by the stand-in').count()) >= 1, 'Settings says the last notification was not shown, and why')
    await savebar(page).getByRole('button', { name: 'Discard' }).click()
  } else console.log('  --  notifications are not supported here')

  ok = soft === 0
} catch (e) {
  console.error(e.message)
  await page.screenshot({ path: path.join(sb.base, 'failure.png') }).catch(() => undefined)
  console.error(`screenshot: ${path.join(sb.base, 'failure.png')}`)
} finally {
  await closeApp(app, page).catch(() => undefined)
  if (ok) fs.rmSync(sb.base, { recursive: true, force: true })
}
console.log(ok ? 'PASSED' : 'FAILED')
process.exit(ok ? 0 : 1)
