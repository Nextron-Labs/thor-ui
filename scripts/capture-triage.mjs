// docs/screenshots/35-triage-filter-out.png, 36-triage-message.png, 37-triage-hidden-and-relevant.png and 38-triage-details.png: hiding findings by text and marking findings relevant,
// in the list of a REAL scan (THOR 11, lab mode, a mounted Windows image). The scan's folder is copied into an isolated sandbox first and is
// never touched. Both images show what the application does with THOR's own records; nothing in them is simulated.
//   REAL_RUN="<results folder of a finished scan>" [OUT=<folder>] node scripts/capture-triage.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeApp, go, launch, makeSandbox, REAL_RUN, root, setSize, sleep } from './e2e-lib.mjs'

if (!process.env.REAL_RUN || !fs.existsSync(path.join(REAL_RUN, 'thor.jsonl'))) {
  console.error('Set REAL_RUN to the results folder of a finished scan.')
  process.exit(2)
}
const out = process.env.OUT ?? path.join(root, 'docs', 'screenshots')
const RULE_A = 'WinSCP - Potential Exfiltration Tool IOC' // the installation of an administration tool: noise in this scan
const RULE_B = 'WinSxS Executable File Creation By Non-System Process' // thousands of Notices from the component store

// No THOR runs here; a stand-in folder keeps the first-start dialog from opening.
const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-simthor-'))
const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'helpers', 'fake-thor.cjs')
for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(fakeDir, n), `#!/bin/sh\nFAKE_MS=50 exec node ${JSON.stringify(fake)} "$@"\n`, { mode: 0o755 })
fs.writeFileSync(path.join(fakeDir, 'thor-lab-example.lic'), 'stand-in license file')

const sb = makeSandbox({ settings: { thorDir: fakeDir } })
const runId = JSON.parse(fs.readFileSync(path.join(sb.results, fs.readdirSync(sb.results)[0], 'run.json'), 'utf8')).config.id
const { app, page } = await launch(sb)
const settle = (ms = 500) => sleep(ms)
const rows = page.locator('.frow:not(.frow--loading)')
async function selectText(locator) {
  await locator.scrollIntoViewIfNeeded()
  const box = await locator.boundingBox()
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + 1, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 1, y, { steps: 10 })
  await page.mouse.up()
  await settle(300)
}
const ruleRow = (name) => rows.filter({ has: page.locator('.rule', { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) }).first()
try {
  await setSize(app, 1366, 768)
  await go(page, `#/scans/${runId}`)
  await page.waitForSelector('.frow', { timeout: 30000 })
  const search = page.getByRole('searchbox', { name: 'Search findings' })
  const shot = (name) => page.screenshot({ path: path.join(out, `${name}.png`) })

  // 1. A rule that is noise here, selected in a row: the menu with Copy and Filter out
  await search.fill('WinSCP')
  await settle(900)
  await selectText(ruleRow(RULE_A).locator('.rule'))
  await page.locator('.selmenu').waitFor()
  await shot('35-triage-filter-out')
  await page.locator('.selmenu').getByRole('button', { name: 'Filter out' }).click()
  const message = page.locator('.fnotice .banner')
  await message.waitFor()

  // 2. The message about it. It goes by itself after three seconds, unless the pointer is on it; with the search cleared the list shows what is left.
  await message.hover()
  await search.fill('')
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur()) // no focus ring around the search box
  await settle(900)
  await shot('36-triage-message')
  await message.getByRole('button', { name: 'Dismiss' }).click()
  await message.waitFor({ state: 'detached' })

  // 3. A second noisy rule. It also catches findings that are about something else: look at what it hides and keep those.
  await search.fill(RULE_B)
  await settle(900)
  await selectText(ruleRow(RULE_B).locator('.rule'))
  await page.locator('.selmenu').getByRole('button', { name: 'Filter out' }).click()
  await page.locator('.fnotice .banner').waitFor()
  await page.locator('.fnotice .banner').getByRole('button', { name: 'Review' }).click()
  await settle(1500)
  const first = rows.first()
  await first.hover()
  await first.locator('.markbtn').click()
  await settle(500)
  await page.getByRole('button', { name: 'Back to the list' }).click()
  await search.fill('')
  await settle(900)
  await page.getByRole('button', { name: /^Hidden/ }).click()
  await page.mouse.move(1150, 150) // empty header space: no row is hovered
  await message.waitFor({ state: 'detached', timeout: 5000 }).catch(() => undefined) // no message in the picture
  await page.locator('.xbtn[data-ringing]').waitFor({ state: 'detached', timeout: 4000 }).catch(() => undefined) // and the bell has stopped
  await settle(800)
  await shot('37-triage-hidden-and-relevant')

  // 4. The details of the relevant finding: THOR's rating are tags, what the reader can do are buttons
  await page.getByRole('button', { name: /^Hidden/ }).click()
  await rows.first().locator('.name').click()
  await page.locator('.dpanel').waitFor()
  await page.mouse.move(1150, 150)
  await settle(800)
  await shot('38-triage-details')
  console.log('wrote', ['35-triage-filter-out', '36-triage-message', '37-triage-hidden-and-relevant', '38-triage-details'].map((n) => path.join(out, `${n}.png`)).join(' '))
} finally {
  await closeApp(app, page)
  fs.rmSync(fakeDir, { recursive: true, force: true })
  fs.rmSync(sb.base, { recursive: true, force: true })
}
