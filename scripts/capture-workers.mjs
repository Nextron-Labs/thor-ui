// The real app against a SIMULATED scanner (tests/helpers/fake-thor.cjs), to show what a stuck thread looks like and how it is skipped:
// real THOR does not get stuck on demand. The simulated scanner reports a stack of workers over THOR's command channel and writes a
// progress stream in THOR's format; one worker has been on one element for 25 minutes, one for 7. Nothing here is a THOR result.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { closeApp, assertClean, audit, go, launch, makeSandbox, root, runById, setSize, shot, sleep, summarizeAudit, waitFor } from './e2e-lib.mjs'

const SHOTS = process.env.SHOTS_PREFIX ?? '_w-'
const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'helpers', 'fake-thor.cjs')
const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-simthor-'))
for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(fakeDir, n), `#!/bin/sh\nexec node ${JSON.stringify(fake)} "$@"\n`, { mode: 0o755 })
fs.writeFileSync(path.join(fakeDir, 'thor-lab-example.lic'), 'stand-in license file') // without one the first-run setup dialog opens
const evidence = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-evidence-'))

const now = Math.floor(Date.now() / 1000)
const file = (p, extra = {}) => ({ type: 'file', path: p, exists: 'yes', ...extra })
const ARCHIVE = 'C:\\Evidence\\Users\\admin\\Backup\\archive.zip'
const DISK = `${ARCHIVE}\\disk.vmdk`
const stacks = [
  [
    { id: 'big-0', start: now - 1500, element: file(ARCHIVE, { size: 43_000_000_000, magic_header: 'ZIP' }) },
    { id: 'big-1', start: now - 1500, element: file(ARCHIVE, { size: 43_000_000_000, magic_header: 'ZIP' }) },
    { id: 'big-2', start: now - 1260, element: file(DISK, { size: 41_000_000_000, unpack_source: ['ZIP'] }) },
    { id: 'big-3', start: now - 1260, element: file(DISK, { size: 41_000_000_000, unpack_source: ['ZIP'] }) }
  ],
  [{ id: 'slow-0', start: now - 420, element: file('C:\\Evidence\\Windows\\Temp\\dump.bin', { size: 2_300_000_000 }) }],
  [{ id: 'ok-0', start: now - 12, element: file('C:\\Evidence\\Windows\\System32\\drivers\\etc\\hosts', { size: 824 }) }],
  [{ id: 'ok-1', start: now - 3, element: file('C:\\Evidence\\Program Files\\Contoso\\app.dll', { size: 3_400_000 }) }]
]

const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: fakeDir, threadBudget: 4, maxConcurrent: 2 } })
const { app, page } = await launch(sb, { env: { FAKE_TASKS: JSON.stringify(stacks), FAKE_MS: '900000', FAKE_COMMAND_DELAY: '300', FAKE_STEP: 'scan with file YARA rules' } })
const out = {}
try {
  await setSize(app, 1366, 820)
  const r = await page.evaluate((e) => window.lab.start({ sourceHostname: 'WKS-STUCK', roots: [e], mappings: [{ current: e, original: 'C:\\' }], targetOs: 'Windows', threads: 4, excludePaths: [] }), evidence)
  const id = r.summary.config.id
  await waitFor(async () => (await runById(page, id)).resources?.control === 'connected', { label: 'connected', timeout: 30000 })
  await go(page, `#/scans/${id}/activity`)
  await waitFor(async () => (await page.locator('table.workers tbody tr').count()) === 4, { label: 'four workers', timeout: 20000 })
  await sleep(1500)
  out.rows = (await page.locator('table.workers tbody tr').allInnerTexts()).map((t) => t.replace(/\n+/g, ' | '))
  out.hangingBadges = await page.locator('table.workers .badge--warning', { hasText: 'Hanging?' }).count()
  out.hangingRowClass = await page.locator('table.workers tbody tr.row--hanging').count()
  out.headerLongest = await page.locator('.runstatus__now').innerText()
  await shot(page, `${SHOTS}activity-hanging`)
  assertClean(page, 'activity with a stuck thread')

  // the table of scans points at it too
  await go(page, '#/scans')
  await waitFor(async () => (await page.getByRole('link', { name: /Possibly hanging/ }).count()) > 0, { label: 'hanging chip on the scans page', timeout: 15000 })
  await sleep(500)
  out.scansChip = await page.getByRole('link', { name: /Possibly hanging/ }).first().getAttribute('aria-label')
  await shot(page, `${SHOTS}scans-hanging`)

  // skip the stuck entry: the dialog offers the entry or the whole archive
  await go(page, `#/scans/${id}/activity`)
  await waitFor(async () => (await page.locator('table.workers tbody tr').count()) > 0, { label: 'table', timeout: 15000 })
  await page.locator('table.workers tbody tr').first().getByRole('button', { name: /^Skip C:/ }).click()
  await sleep(400)
  out.scopes = await page.locator('.skipscope__opt').allInnerTexts()
  out.defaultScope = await page.locator('.skipscope__opt input:checked').evaluate((el) => el.closest('label').innerText.replace(/\n+/g, ' | '))
  await shot(page, `${SHOTS}skip-dialog-scopes`)
  await page.getByRole('button', { name: 'Skip element' }).click()
  await waitFor(async () => (await page.locator('.banner').count()) > 0, { label: 'outcome', timeout: 10000 })
  out.outcome = await page.locator('.banner').first().innerText()
  await sleep(300)
  await shot(page, `${SHOTS}activity-after-skip`)
  assertClean(page, 'after skip')
  const run = await runById(page, id)
  out.stateAfter = run.state
  const record = fs.readFileSync(path.join(run.config.outputDir, 'skipped-elements.jsonl'), 'utf8').trim()
  out.record = JSON.parse(record)
  out.callsLog = fs.readFileSync(path.join(run.config.outputDir, 'calls.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((c) => c.method === 'CancelTask')

  await go(page, `#/scans/${id}/issues`)
  await sleep(700)
  await page.getByRole('button', { name: 'Details' }).first().click()
  await sleep(300)
  out.issueText = (await page.locator('.igroup').first().innerText()).replace(/\n+/g, ' | ')
  await shot(page, `${SHOTS}issues-skipped`)
  const a = summarizeAudit('workers + issues', await audit(page))
  out.contrastFailures = a.failText.length + a.failCtl.length

  // cancel the simulated scan
  await go(page, '#/scans')
  await page.getByRole('button', { name: 'Cancel scan WKS-STUCK' }).click()
  await page.getByRole('button', { name: 'Cancel scan' }).last().click()
  await waitFor(async () => (await runById(page, id)).state === 'Cancelled', { label: 'cancelled', timeout: 30000 })
  console.log(JSON.stringify(out, null, 2))
} catch (e) {
  console.log(JSON.stringify(out, null, 2))
  console.error('FAILED:', e.message)
  process.exitCode = 1
} finally {
  await closeApp(app, page)
  fs.rmSync(fakeDir, { recursive: true, force: true })
  fs.rmSync(evidence, { recursive: true, force: true })
}
