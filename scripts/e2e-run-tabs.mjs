// The tabs of a scan, Search and switched-off buttons (audit wave 4.4: M-36, M-58, L-54, L-70, L-71), in the built app with the simulated
// scanner (tests/helpers/fake-thor.cjs) and finished scans written into a sandbox; no real THOR. macOS and Linux (the stand-in THOR is a
// shell wrapper that keeps its license checks short).
//  - M-36: 2,000 warnings about different files: the count is 2,000, all of them can be shown and copied.
//  - L-54: the command of a queued scan is read again when it starts; Diagnostics lists the progress stream and the analyst notes; a scan
//    cancelled in the queue does not claim to have kept findings.
//  - L-70: a hit in a hash says which hash; a result opens its scan at the finding; deleted scans leave the choice of scans.
//  - L-71: after an export, Show in folder.  M-58: a switched-off button with a reason is reachable and says why.
import fs from 'node:fs'
import path from 'node:path'
import { closeApp, FAKE_THOR, go, launch, makeSandbox, setSize, showOnVirtualDisplay, sleep, waitFor } from './e2e-lib.mjs'
import { fixtureFindings, writeFixtureRun } from './triage-fixture.mjs'

if (process.platform === 'win32') {
  console.log('skipped: the stand-in THOR is a shell wrapper')
  process.exit(0)
}
const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}
// SOFT=1: a section that fails is reported and the next one runs (to see every reproduction on a build without the fixes).
let failures = 0
const section = async (name, fn) => {
  console.log(name)
  if (process.env.SOFT !== '1') return fn()
  try {
    await fn()
  } catch (e) {
    failures++
    console.log(`  ${String(e.message).split('\n')[0].slice(0, 200)}`)
    await page.keyboard.press('Escape').catch(() => undefined)
  }
}

const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: '', maxConcurrent: 1, threadBudget: 2 } })
const thorDir = path.join(sb.base, 'thor')
fs.mkdirSync(thorDir)
const wrapper = `#!/bin/sh\ncase "$*" in\n  *thorlab-probe-*) FAKE_MS=50 exec node ${JSON.stringify(FAKE_THOR)} "$@" ;;\nesac\nexec node ${JSON.stringify(FAKE_THOR)} "$@"\n`
for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(thorDir, n), wrapper, { mode: 0o755 })
fs.writeFileSync(path.join(thorDir, 'thor-lab-example.lic'), 'stand-in license file')
fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(sb.user, 'settings.json'), 'utf8')), thorDir }))

// A finished scan with findings and 2,000 warnings, each about another file.
const warnings = Array.from({ length: 2000 }, (_, i) => ({
  type: 'THOR message',
  meta: { time: `2026-10-12T13:49:${String(i % 60).padStart(2, '0')}.000000+02:00`, level: 'Warning', module: 'Filescan', scan_id: 'S-triage', hostname: 'WKS-ISSUES' },
  message: `Cannot read file /mnt/image/data/file${i}.bin: permission denied`,
  fields: {},
  log_version: 'v3.0.0'
}))
const issues = writeFixtureRun(sb.results, { name: 'WKS-ISSUES', id: 'is000001', findings: [...fixtureFindings(), ...warnings] })
const gone = writeFixtureRun(sb.results, { name: 'WKS-GONE', id: 'go000001' })
const evidence = path.join(sb.base, 'evidence')
fs.mkdirSync(evidence)
// A finding with a hash of its own, far down a list sorted by level (a Notice), so that opening it has to scroll.
const hashed = fixtureFindings().filter((f) => f.subject?.hashes?.sha256 && f.meta.level === 'Notice').pop()
const sha = hashed.subject.hashes.sha256

let ok = false
const { app, page } = await launch(sb, { env: { FAKE_MS: '60000', FAKE_COMMAND_DELAY: '200' } })
try {
  // The path list and the findings list draw what is scrolled into view: a hidden window on xvfb does not always report scrolling.
  await showOnVirtualDisplay(app, page)
  await setSize(app, 1400, 900)

  await section('Scan issues: every affected object (M-36)', async () => {
    await go(page, `#/scans/${issues.id}/issues`)
    const group = page.locator('.igroup', { hasText: 'Cannot read file' })
    await group.waitFor({ timeout: 20000 })
    await group.getByRole('button', { name: 'Details' }).click()
    const head = await group.locator('.overline', { hasText: 'Affected objects' }).innerText()
    check(/\(2,000\)/.test(head), `the count is the real one (${head})`)
    await group.getByRole('button', { name: 'Show all 2,000' }).click()
    const list = group.locator('.issuepaths')
    await list.waitFor({ timeout: 5000 })
    await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight
      el.dispatchEvent(new Event('scroll'))
    })
    await waitFor(async () => (await list.getByText('/mnt/image/data/file1999.bin').count()) === 1, { timeout: 5000, interval: 100, label: 'the last path' }).catch(() => undefined)
    check((await list.getByText('/mnt/image/data/file1999.bin').count()) === 1, 'Show all lists them all: the last one is there at the end of the list')
    check((await list.locator('[role=listitem]').count()) < 60, 'and only the rows in view are drawn')
    await group.getByRole('button', { name: 'Copy all paths' }).click()
    await group.getByText('Copied 2,000 paths').waitFor({ timeout: 5000 }).catch(() => undefined)
    const copied = await app.evaluate(({ clipboard }) => clipboard.readText())
    check(copied.split('\n').length === 2000 && copied.includes('/mnt/image/data/file1234.bin'), `Copy all paths copies all 2,000, one per line (${copied.split('\n').length})`)
  })
  await section('Search (L-70)', async () => {
    await go(page, '#/search')
    await page.getByLabel('Search text').fill(sha.slice(0, 16))
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await page.locator('.search-results tbody tr').first().waitFor({ timeout: 15000 })
    const firstRow = await page.locator('.search-results tbody tr').first().innerText()
    check(firstRow.includes(`Found in the hash ${sha}`), 'a hit in a hash says which hash')
    await setSize(app, 1400, 560)
    const link = page.locator('.search-results tbody tr').first().locator('a').first()
    const href = await link.getAttribute('href')
    const seq = Number(/finding=(\d+)/.exec(href)?.[1])
    await link.click()
    await page.locator('.dpanel').waitFor({ timeout: 10000 })
    await waitFor(async () => (await page.locator('.fgrid__scroll').getAttribute('aria-activedescendant')) !== null, { timeout: 5000, interval: 100, label: 'the active row' }).catch(() => undefined)
    const active = await page.evaluate(() => {
      const el = document.querySelector('.fgrid__scroll')
      const row = document.getElementById(el?.getAttribute('aria-activedescendant') ?? '')
      if (!el || !row) return null
      const a = el.getBoundingClientRect()
      const r = row.getBoundingClientRect()
      return { id: row.id, inView: r.top >= a.top && r.bottom <= a.bottom }
    })
    const scrolled = await page.locator('.fgrid__scroll').evaluate((el) => el.scrollTop)
    check(!!active && active.id === `frow-${seq}` && active.inView && scrolled > 0, `the scan opens at the finding, scrolled to it, with the cursor on it (${JSON.stringify(active)}, finding ${seq}, scrolled ${scrolled} px)`)
    await setSize(app, 1400, 900)
    await go(page, '#/search')
    await page.getByLabel('Search selected scans only').check()
    await page.getByLabel(/^WKS-ISSUES/).check()
    await page.getByLabel(/^WKS-GONE/).check()
    check(/· 12 Oct|· Oct 12|2026/.test(await page.locator('.search-scope').innerText()), 'each scan to choose says when it was made')
    await go(page, '#/scans')
    await page.getByRole('button', { name: 'Delete scan WKS-GONE' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: /^Delete/ }).click()
    await page.getByRole('button', { name: 'Delete scan WKS-GONE' }).waitFor({ state: 'detached', timeout: 10000 })
    await go(page, '#/search')
    await page.getByLabel('Search text').fill('updater')
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await waitFor(async () => /^14 matches/.test(await page.locator('.search-summary').innerText().catch(() => '')), { timeout: 15000, interval: 100, label: 'the new result' }).catch(() => undefined)
    const summary = await page.locator('.search-summary').innerText()
    check(/in 1 searched scan/.test(summary), `a scan deleted after it was chosen leaves the choice (${summary.split('.')[0]})`)
    check((await page.getByText('Options changed. Press Search').count()) === 0, 'and the result does not claim that the options changed since')
  })
  await section('Export handover (L-71)', async () => {
    await go(page, `#/scans/${issues.id}`)
    await page.waitForSelector('.frow:not(.frow--loading)')
    await page.locator('.frow:not(.frow--loading)').first().locator('button[aria-label*="relevant" i]').first().click()
    const dest = path.join(sb.base, 'handover-test.html')
    await app.evaluate(({ dialog, shell }, d) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: d })
      globalThis.__shown = []
      shell.showItemInFolder = (f) => void globalThis.__shown.push(f)
    }, dest)
    await page.getByRole('button', { name: 'Export handover' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Choose file and export' }).click()
    const reveal = page.getByRole('alertdialog').getByRole('button', { name: 'Show in folder' })
    await reveal.waitFor({ timeout: 10000 }).catch(() => undefined)
    check((await reveal.count()) === 1 && fs.existsSync(dest), 'after the export, Show in folder is offered')
    await reveal.click()
    await sleep(200)
    check((await app.evaluate(() => globalThis.__shown))[0] === dest, 'and shows the file in its folder')
    await page.keyboard.press('Escape')
  })
  await section('A queued scan, and one cancelled in the queue (L-54)', async () => {
    const start = async () => {
      const r = await page.evaluate((e) => window.lab.start({ sourceHostname: 'WKS-Q', roots: [e], mappings: [], targetOs: 'auto', excludePaths: [] }), evidence)
      if (!r.summary) throw new Error(`the scan did not start: ${JSON.stringify(r).slice(0, 300)}`)
      return r.summary.config.id
    }
    const first = await start()
    const second = await start()
    const third = await start()
    await waitFor(async () => (await page.evaluate((id) => window.lab.runs().then((r) => r.find((x) => x.config.id === id)?.state), second)) === 'Queued', { timeout: 20000, interval: 200, label: 'the second scan queued' })
    await page.evaluate((id) => window.lab.cancel(id), third)
    await go(page, `#/scans/${third}`)
    const note = await page.getByText('Cancelled while it was queued').count()
    check(note === 1, 'a scan cancelled in the queue says that THOR did not start, not that its findings are kept')
    await go(page, `#/scans/${second}/config`)
    const command = page.locator('.codeblock').first()
    await command.waitFor({ timeout: 10000 })
    const before = await command.innerText()
    await page.evaluate((id) => window.lab.cancel(id), first)
    await waitFor(async () => (await page.evaluate((id) => window.lab.runs().then((r) => r.find((x) => x.config.id === id)?.state), second)) === 'Running', { timeout: 30000, interval: 200, label: 'the second scan running' })
    await waitFor(async () => (await command.innerText()) !== before, { timeout: 10000, interval: 200, label: 'the command read again' }).catch(() => undefined)
    check((await command.innerText()) !== before, 'once it has started, the Configuration tab shows the command THOR was given, not the preview')
    await go(page, `#/scans/${second}/diagnostics`)
    await page.locator('.filetable').waitFor({ timeout: 10000 })
    const files = await page.locator('.filetable').innerText()
    check(files.includes('Analyst notes') && files.includes('Progress stream'), 'Diagnostics lists the analyst notes and the progress stream')
    await page.evaluate((id) => window.lab.cancel(id), second)
  })
  await section('a switched-off button says why (M-58)', async () => {
    await go(page, '#/settings')
    await page.getByLabel('Custom THOR flags').first().fill('--alert-reason-limit "unclosed')
    const add = page.locator('.flagsuggest').getByRole('button').first()
    check((await add.getAttribute('aria-disabled')) === 'true' && (await add.getAttribute('disabled')) === null, 'a suggested flag is switched off, but not out of reach')
    check((await add.getAttribute('title')) === 'Correct the text above first.', 'and it says why')
    await add.focus()
    check(await add.evaluate((el) => document.activeElement === el), 'the keyboard can reach it')
    const flagsBefore = await page.getByLabel('Custom THOR flags').first().inputValue()
    await add.click({ force: true })
    check((await page.getByLabel('Custom THOR flags').first().inputValue()) === flagsBefore, 'and a click does nothing')
  })
  ok = failures === 0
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
