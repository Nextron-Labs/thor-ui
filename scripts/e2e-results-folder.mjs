// Scan folders whose run.json cannot be used, in the real app (no THOR needed): a record cut short, the run.json of another program (which
// used to keep the window from opening at all) and a copy of a scan folder. The window opens, the good scan is listed, the Scans page says
// which folders were left out and why, and nothing in any of them is written. Needs the built app (npm run build).
import fs from 'node:fs'
import path from 'node:path'
import { closeApp, launch, makeSandbox } from './e2e-lib.mjs'
import { writeFixtureRun } from './triage-fixture.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

const sb = makeSandbox({ seedRealRun: false })
const good = writeFixtureRun(sb.results, { name: 'WKS-GOOD', id: 'aa11bb22' }).dir
const cut = writeFixtureRun(sb.results, { name: 'WKS-CUT', id: 'cc33dd44' }).dir
const cutText = fs.readFileSync(path.join(cut, 'run.json'), 'utf8')
fs.writeFileSync(path.join(cut, 'run.json'), cutText.slice(0, Math.floor(cutText.length / 2)))
const foreign = path.join(sb.results, 'A-foreign')
fs.mkdirSync(foreign)
fs.writeFileSync(path.join(foreign, 'run.json'), '{"config":{"id":"zz"}}')
const copy = `${good} copy`
fs.cpSync(good, copy, { recursive: true })
const snapshot = () => Object.fromEntries([good, cut, foreign, copy].map((d) => [d, fs.readFileSync(path.join(d, 'run.json'), 'utf8')]))
const before = snapshot()

let ok = false
let app, page
try {
  ;({ app, page } = await launch(sb))
  check(true, 'the window opened')
  const runs = await page.evaluate(() => window.lab.runs())
  check(runs.length === 1 && runs[0].config.id === 'aa11bb22', `the good scan is listed (${runs.map((r) => r.config.id).join(', ')})`)
  const unreadable = await page.evaluate(() => window.lab.unreadableRuns())
  check(unreadable.length === 3, `three folders are reported: ${unreadable.map((u) => `${path.basename(u.dir)}: ${u.reason}`).join(' | ')}`)
  await page.waitForSelector('.unreadable-scans, .banner details', { timeout: 10000 })
  const text = await page.evaluate(() => document.querySelector('.page')?.textContent ?? '')
  check(/3 scan folders in the results folder could not be listed/.test(text), 'the Scans page says so')
  check(/cut short or not valid JSON/.test(text) && /no creation time/.test(text) && /same scan id \(aa11bb22\)/.test(text), 'with the reason of each')
  const after = snapshot()
  check(Object.keys(before).every((d) => before[d] === after[d]), 'no run.json was written, not even the good one')
  const err = await page.evaluate(() => window.lab.openUnreadableRun('/etc'))
  check(err === 'This folder is not available.', 'the page cannot open a folder that is not in the list')
  ok = true
} catch (e) {
  console.error(e.message)
} finally {
  if (app) await closeApp(app, page).catch(() => undefined)
  fs.rmSync(sb.base, { recursive: true, force: true })
}
console.log(ok ? 'PASSED' : 'FAILED')
process.exit(ok ? 0 : 1)
