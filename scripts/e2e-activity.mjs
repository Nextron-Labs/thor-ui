// The Activity tab of a running scan, against a SIMULATED scanner (tests/helpers/fake-thor.cjs): the list of threads comes last, so the
// charts above it keep their place while it changes length, and what THOR does that is not about a file (reading the directory tree,
// collecting information on files, opening an archive) is called what THOR calls it, has no Skip, and is not "Unknown element".
// Needs the built app (npm run build). Nothing here is a THOR result; the same rows were seen with a real THOR (see the pull request).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertClean, closeApp, go, launch, makeSandbox, runById, setSize, sleep, waitFor } from './e2e-lib.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'helpers', 'fake-thor.cjs')
const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-simthor-'))
// The license check starts THOR in a folder of its own (thorlab-probe-*) and waits for it to finish: that run ends at once, the scan does not.
const wrapper = `#!/bin/sh\ncase "$*" in\n  *thorlab-probe-*) FAKE_MS=50 FAKE_TASKS= exec node ${JSON.stringify(fake)} "$@" ;;\nesac\nexec node ${JSON.stringify(fake)} "$@"\n`
for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(fakeDir, n), wrapper, { mode: 0o755 })
fs.writeFileSync(path.join(fakeDir, 'thor-lab-example.lic'), 'stand-in license file') // without one the first-run setup dialog opens
const evidence = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-evidence-'))

const now = Math.floor(Date.now() / 1000)
const file = (p, extra = {}) => ({ type: 'file', path: p, exists: 'yes', ...extra })
const own = (id, start, text) => ({ id, start, element: null, text }) // a task of THOR's own: no element over the command channel, words in the progress file
const stacks = [
  // the walk through the directory tree has been going for 20 minutes: a task for the walk and one for each directory it is in
  [own('walk-0', now - 1200, 'Walking files under /ev'), own('walk-1', now - 1200, '/ev'), own('walk-2', now - 3, '/ev/Windows/System32')],
  // two threads collecting information in the same second
  [own('info-0', now - 1, 'gathering information on /ev/a.exe')],
  [own('info-1', now - 1, 'gathering information on /ev/b.exe')],
  // a thread opening an archive: the task of its own is inside the archive's
  [
    { id: 'zip-0', start: now - 2, element: file('/ev/big.zip', { magic_header: 'ZIP' }) },
    { id: 'zip-1', start: now - 2, element: file('/ev/big.zip', { magic_header: 'ZIP' }) },
    own('zip-2', now - 1, 'Opening archive')
  ],
  // a file that has been on one thread for 20 minutes
  [
    { id: 'hang-0', start: now - 1200, element: file('/ev/dump.bin', { size: 2_300_000_000 }) },
    { id: 'hang-1', start: now - 1200, element: file('/ev/dump.bin', { size: 2_300_000_000 }) }
  ]
]

const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: fakeDir, threadBudget: 5, maxConcurrent: 1 } })
const { app, page } = await launch(sb, { env: { FAKE_TASKS: JSON.stringify(stacks), FAKE_MS: '900000', FAKE_COMMAND_DELAY: '300' } })
let id
try {
  await setSize(app, 1366, 900)
  const r = await page.evaluate((e) => window.lab.start({ sourceHostname: 'WKS-OWN', roots: [e], mappings: [], targetOs: 'auto', threads: 5, excludePaths: [] }), evidence)
  id = r.summary.config.id
  await waitFor(async () => (await runById(page, id)).resources?.control === 'connected', { label: 'connected', timeout: 30000 })
  await go(page, `#/scans/${id}/activity`)
  const rows = page.locator('table.workers tbody tr')
  await waitFor(async () => (await rows.count()) === 5, { label: 'five threads', timeout: 20000 })
  await sleep(2500) // the progress file has been read by now, which is where THOR's own words come from

  console.log('the list of threads is last')
  const top = (name) => page.getByRole('heading', { name }).evaluate((el) => el.getBoundingClientRect().top)
  check((await top('Memory and CPU over time')) < (await top('What the threads are doing')), 'the charts are above the list of threads')
  check((await top('Threads and CPU')) < (await top('What the threads are doing')), 'and so is the summary of threads and CPU')
  check((await page.locator('.tabcols > section').last().locator('#workers-h').count()) === 1, 'the list of threads is the last section of the tab')

  console.log('what the rows say')
  const text = (await rows.allInnerTexts()).map((t) => t.replace(/\s*\n+\s*/g, ' | '))
  console.log(text.map((t) => `      ${t}`).join('\n'))
  const row = (re) => rows.filter({ hasText: re })
  check(!/unknown element/i.test(await page.locator('body').innerText()), 'nowhere on the page does it say "Unknown element"')
  check((await row(/Walking files under \/ev/).count()) === 1 && (await row(/Walking files under \/ev/).innerText()).includes('Internal task, not a file'), 'the walk is called what THOR calls it, and said to be an internal task, not a file')
  check((await row(/Gathering information on …/).count()) === 2, 'two threads collecting information at the same moment are "Gathering information on …"')
  check((await row(/Opening archive/).innerText()).includes('In /ev/big.zip'), 'opening an archive says which archive')
  check((await page.locator('#workers-h').locator('xpath=..').innerText()).includes('4 of 5 threads busy, and the directory walk'), 'the walk is not counted as one of the 5 scan threads: "4 of 5 threads busy, and the directory walk"')

  console.log('what can be skipped')
  const skip = (name) => rows.getByRole('button', { name })
  check((await row(/Walking files under/).getByRole('button').count()) === 0, 'the walk has no Skip: cancelling it would end the walk and leave the rest of the tree unscanned')
  check((await row(/Gathering information on/).getByRole('button').count()) === 0, 'neither has collecting information')
  check((await rows.getByRole('button', { name: /^Skip / }).count()) === 2, 'only the two threads with an element have a Skip')
  check((await skip('Skip /ev/big.zip').count()) === 1 && (await skip('Skip /ev/dump.bin').count()) === 1, 'the thread opening an archive skips the archive; the other skips the file')
  check((await rows.locator('.badge--warning', { hasText: 'Hanging?' }).count()) === 1 && (await row(/dump\.bin/).locator('.badge--warning', { hasText: 'Hanging?' }).count()) === 1, 'after 20 minutes only the file is "Hanging?": the walk takes as long as the tree is long')
  check((await page.locator('table.workers tbody tr.row--hanging').count()) === 1, 'and only its row is marked')

  console.log('skipping the archive')
  await skip('Skip /ev/big.zip').click()
  await sleep(400)
  check((await page.locator('.skipscope__opt').count()) === 0, 'the dialog offers one choice, so it does not ask what to skip')
  const dialog = await page.locator('[role=alertdialog]').innerText()
  check(dialog.includes('/ev/big.zip'), 'it names the archive')
  await page.getByRole('button', { name: 'Skip element' }).click()
  await waitFor(async () => (await page.locator('.banner').count()) > 0, { label: 'outcome', timeout: 10000 })
  const run = await runById(page, id)
  const asked = fs.readFileSync(path.join(run.config.outputDir, 'calls.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((c) => c.method === 'CancelTask')
  check(asked.length === 1 && asked[0].id === 'zip-0', 'THOR was asked to cancel the archive, once, and nothing else')
  assertClean(page, 'the Activity tab')
  console.log('done')
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
} finally {
  await closeApp(app, page)
  fs.rmSync(fakeDir, { recursive: true, force: true })
  fs.rmSync(evidence, { recursive: true, force: true })
}
