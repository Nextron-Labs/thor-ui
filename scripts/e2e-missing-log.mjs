// A finished scan whose THOR log is gone (deleted, quarantined by a virus scanner, left out of a copy), in the real app (no THOR needed):
// it must not look clean. The Scans page keeps the counts of its record and shows an error issue and Partial results, the scan page says
// why, and run.json is not rewritten with zeros. Needs the built app (npm run build).
import fs from 'node:fs'
import path from 'node:path'
import { closeApp, go, launch, makeSandbox, sleep } from './e2e-lib.mjs'
import { writeFixtureRun } from './triage-fixture.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

const sb = makeSandbox({ seedRealRun: false })
const { id, dir } = writeFixtureRun(sb.results, { name: 'WKS-NOLOG', id: 'aa22bb33' })
const manifest = path.join(dir, 'run.json')
// What the app recorded when the scan ended: the counts of the log.
const recorded = { Alert: 0, Warning: 0, Notice: 0 }
for (const l of fs.readFileSync(path.join(dir, 'thor.jsonl'), 'utf8').split('\n').filter(Boolean)) {
  const r = JSON.parse(l)
  if (r.type === 'THOR assessment' && r.meta?.level in recorded) recorded[r.meta.level]++
}
fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), counts: recorded }, null, 2))
fs.rmSync(path.join(dir, 'thor.jsonl'))
const before = fs.readFileSync(manifest, 'utf8')

let ok = false
let app, page
try {
  ;({ app, page } = await launch(sb))
  const run = (await page.evaluate(() => window.lab.runs()))[0]
  check(recorded.Alert > 0 && run.counts.Alert === recorded.Alert && run.counts.Warning === recorded.Warning && run.counts.Notice === recorded.Notice, `the counts of the record are kept (${JSON.stringify(run.counts)})`)
  check(run.partial === true && run.issueErrors === 1, 'the scan is marked partial and has an error issue')
  const row = await page.evaluate(() => document.querySelector('.scans tbody tr, .scans [role=row]')?.textContent ?? document.querySelector('.page')?.textContent ?? '')
  check(/Partial results/.test(row) && /1 issue/.test(row), `the Scans page shows it: ${row.replace(/\s+/g, ' ').slice(0, 140)}`)
  await go(page, `#/scans/${id}/issues`)
  await sleep(800)
  const text = await page.evaluate(() => document.querySelector('main')?.textContent ?? '')
  if (!/log of this scan is missing/.test(text)) console.log('   page text:', text.replace(/\s+/g, ' ').slice(0, 600))
  check(/log of this scan is missing/.test(text) && !/Completed without scan issues/.test(text) && /Review scan issues/.test(text), 'the scan page names the missing log, does not call the scan clean and links its issues')
  check(fs.readFileSync(manifest, 'utf8') === before, 'run.json was not rewritten')
  ok = true
} catch (e) {
  console.error(e.message)
} finally {
  if (app) await closeApp(app, page).catch(() => undefined)
  fs.rmSync(sb.base, { recursive: true, force: true })
}
console.log(ok ? 'PASSED' : 'FAILED')
process.exit(ok ? 0 : 1)
