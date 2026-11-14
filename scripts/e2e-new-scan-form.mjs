// New scan (audit wave 4.3: M-13, M-26, L-31, L-47, L-51, L-68), in the built app with the simulated scanner (tests/helpers/fake-thor.cjs);
// no real THOR. macOS and Linux (the stand-in THOR is a shell wrapper that keeps its license checks short).
//  - M-13: after a start the next scan begins without the last host name and evidence; the rest is kept.
//  - M-26: a file size limit THOR UI cannot read is refused at its field, before the scan exists.
//  - L-51: an error is shown on the row it is about, the keyboard goes to it, quotes of "Copy as path" are taken off.
//  - L-47: the same directory twice (through a link) is refused.  L-68: Clear form can be undone; Open says when a folder is gone.
//  - L-31: little free space for the results is said on New scan, and in the window while a scan writes there.
import fs from 'node:fs'
import path from 'node:path'
import { closeApp, FAKE_THOR, go, launch, makeSandbox, setSize, showOnVirtualDisplay, sleep, waitFor } from './e2e-lib.mjs'
import { writeFixtureRun } from './triage-fixture.mjs'

if (process.platform === 'win32') {
  console.log('skipped: the stand-in THOR is a shell wrapper')
  process.exit(0)
}
const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: '', maxConcurrent: 2, threadBudget: 2 } })
const thorDir = path.join(sb.base, 'thor')
fs.mkdirSync(thorDir)
const wrapper = `#!/bin/sh\ncase "$*" in\n  *thorlab-probe-*) FAKE_MS=50 exec node ${JSON.stringify(FAKE_THOR)} "$@" ;;\nesac\nexec node ${JSON.stringify(FAKE_THOR)} "$@"\n`
for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(thorDir, n), wrapper, { mode: 0o755 })
fs.writeFileSync(path.join(thorDir, 'thor-lab-example.lic'), 'stand-in license file')
const setSettings = (over) => fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(sb.user, 'settings.json'), 'utf8')), ...over }))
setSettings({ thorDir })
const evidence = path.join(sb.base, 'evidence')
fs.mkdirSync(evidence)
const link = path.join(sb.base, 'evidence-link')
fs.symlinkSync(evidence, link)
const gone = writeFixtureRun(sb.results, { name: 'WKS-GONE', id: 'go000001' })

const field = (page, label) => page.getByLabel(label, { exact: true })
const start = (page) => page.getByRole('button', { name: /^Start scan/ }).click()

let ok = false
const { app, page } = await launch(sb, { env: { FAKE_MS: '60000', FAKE_COMMAND_DELAY: '200' } })
try {
  await showOnVirtualDisplay(app, page)
  await setSize(app, 1300, 900)

  console.log('after a start (M-13)')
  await go(page, '#/new')
  await field(page, 'Source host name or evidence label').fill('WKS-ONE')
  await field(page, 'Evidence directory').fill(evidence)
  await page.getByRole('button', { name: /^Advanced/ }).click()
  await page.getByLabel('File size limit').fill('100MB')
  await start(page)
  await page.waitForURL(/#\/scans\/[0-9a-f]+/, { timeout: 30000 })
  const first = /#\/scans\/([0-9a-f]+)/.exec(page.url())[1]
  await go(page, '#/new')
  await field(page, 'Source host name or evidence label').waitFor()
  check((await field(page, 'Source host name or evidence label').inputValue()) === '' && (await field(page, 'Evidence directory').inputValue()) === '', 'the next scan does not start with the last host name and evidence directory')
  check((await page.getByLabel('File size limit').inputValue()) === '100MB', 'the other entries are kept')
  check((await page.getByText('the host name and the evidence are cleared after each start').count()) === 1, 'and the page says so')
  await page.evaluate((id) => window.lab.cancel(id), first)

  console.log('a file size limit that cannot be read (M-26, L-51)')
  await field(page, 'Source host name or evidence label').fill('WKS-TWO')
  await field(page, 'Evidence directory').fill(evidence)
  await page.getByLabel('File size limit').fill('abc')
  await start(page)
  const sizeError = page.locator('.field', { has: page.getByLabel('File size limit') }).locator('.field__error')
  await sizeError.waitFor({ timeout: 15000 }).catch(() => undefined)
  check((await sizeError.count()) === 1 && /“abc” is not a size/.test(await sizeError.innerText()), 'it is refused at its own field, before the scan exists')
  await sleep(200)
  check(await page.getByLabel('File size limit').evaluate((el) => document.activeElement === el), 'and the keyboard is taken there')
  check(!(await page.evaluate(() => window.lab.runs().then((r) => r.some((x) => x.config.sourceHostname === 'WKS-TWO')))), 'no scan was created')
  await page.getByLabel('File size limit').fill('')

  console.log('errors on their own row, and pasted quotes (L-51)')
  await field(page, 'Evidence directory').fill('')
  await page.getByRole('button', { name: 'Add another directory' }).click()
  await field(page, 'Evidence directory 2').fill(path.join(sb.base, 'no-such-directory'))
  await start(page)
  const row = (n) => page.locator('.field', { has: field(page, `Evidence directory ${n}`) }).locator('.field__error')
  await row(2).waitFor({ timeout: 15000 }).catch(() => undefined)
  check((await row(2).count()) === 1 && (await row(1).count()) === 0, 'the missing directory is said on its own row (2), not on the empty row above it')
  await page.getByRole('button', { name: 'Remove evidence directory 2' }).click()
  await field(page, 'Evidence directory').fill(`"${evidence}"`)
  await field(page, 'Source host name or evidence label').focus()
  check((await field(page, 'Evidence directory').inputValue()) === evidence, 'the quotes of "Copy as path" are taken off')

  console.log('the same directory twice (L-47)')
  await page.getByRole('button', { name: 'Add another directory' }).click()
  await field(page, 'Evidence directory 2').fill(link)
  await start(page)
  await row(2).waitFor({ timeout: 15000 }).catch(() => undefined)
  check((await row(2).count()) === 1 && /same directory as/.test(await row(2).innerText()), `a link to a directory in the list is refused (${(await row(2).innerText().catch(() => '')).slice(0, 120)})`)
  await page.getByRole('button', { name: 'Remove evidence directory 2' }).click()

  console.log('Clear form can be undone (L-68)')
  await page.getByRole('button', { name: 'Clear form' }).click()
  check((await field(page, 'Source host name or evidence label').inputValue()) === '', 'Clear form clears')
  await page.getByRole('button', { name: 'Undo' }).click()
  check((await field(page, 'Source host name or evidence label').inputValue()) === 'WKS-TWO' && (await field(page, 'Evidence directory').inputValue()) === evidence, 'Undo brings everything back')

  console.log('little free space (L-31)')
  await page.evaluate(() => window.lab.getSettings().then((s) => window.lab.setSettings({ ...s, notifications: { ...(s.notifications ?? {}), lowDiskGiB: 10000 } })))
  await page.reload()
  await go(page, '#/new')
  await page.getByText('Little free space for the results').waitFor({ timeout: 10000 }).catch(() => undefined)
  check((await page.getByText('Little free space for the results').count()) === 1, 'New scan says so before a scan is started')
  await field(page, 'Source host name or evidence label').fill('WKS-THREE')
  await field(page, 'Evidence directory').fill(evidence)
  await start(page)
  await page.waitForURL(/#\/scans\/[0-9a-f]+/, { timeout: 30000 })
  const third = /#\/scans\/([0-9a-f]+)/.exec(page.url())[1]
  await page.getByText('The results drive is running out of space').waitFor({ timeout: 45000 }).catch(() => undefined)
  check((await page.getByText('The results drive is running out of space').count()) === 1, 'and the window says so while a scan writes there, without desktop notifications')
  await page.evaluate((id) => window.lab.cancel(id), third)

  console.log('Open, when the folder is gone (L-68)')
  fs.rmSync(gone.dir, { recursive: true, force: true })
  await app.evaluate(({ dialog }) => {
    globalThis.__said = []
    dialog.showMessageBox = async (...a) => {
      const o = a.length > 1 ? a[1] : a[0]
      globalThis.__said.push(o.detail ?? o.message)
      return { response: 0, checkboxChecked: false }
    }
  })
  await go(page, `#/scans/${gone.id}`)
  await page.getByRole('button', { name: 'Open results folder' }).click()
  await sleep(500)
  const said = await app.evaluate(() => globalThis.__said)
  check(said.length === 1 && /is not there/.test(said[0]), `Open says that the folder is not there (${said[0] ?? 'nothing'})`)

  ok = true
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
