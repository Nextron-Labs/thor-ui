// Hiding findings by text and marking them relevant, against the log of a REAL earlier scan (THOR 11, lab mode, a mounted Windows image):
// every record is exactly as THOR wrote it. The scan's folder is copied into an isolated sandbox first (scripts/e2e-lib.mjs); the original
// is only read. What the application hides is compared with a count made straight from the log, here, by a different route.
//   REAL_RUN="$HOME/Documents/THOR Lab Results/<folder of a finished scan>" node scripts/e2e-triage-real.mjs
//   (SHOTS=<folder> keeps screenshots there)
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertClean, closeApp, go, launch, makeSandbox, REAL_RUN, setSize, sleep } from './e2e-lib.mjs'

let checks = 0
const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  checks++
  console.log(`  ok  ${what}`)
}
if (!process.env.REAL_RUN || !fs.existsSync(path.join(REAL_RUN, 'thor.jsonl'))) {
  console.error('Set REAL_RUN to the results folder of a finished scan.')
  process.exit(2)
}
const shotsDir = process.env.SHOTS
if (shotsDir) fs.mkdirSync(shotsDir, { recursive: true })
const snap = async (page, name) => shotsDir && (await page.screenshot({ path: path.join(shotsDir, `${name}.png`) }))
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

// The first-start dialog opens without a THOR folder that has a license; nothing is scanned here, so a stand-in folder will do.
const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-simthor-'))
const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'helpers', 'fake-thor.cjs')
for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(fakeDir, n), `#!/bin/sh\nFAKE_MS=50 exec node ${JSON.stringify(fake)} "$@"\n`, { mode: 0o755 })
fs.writeFileSync(path.join(fakeDir, 'thor-lab-example.lic'), 'stand-in license file')

const sb = makeSandbox({ settings: { thorDir: fakeDir } })
const dirName = fs.readdirSync(sb.results)[0]
const runDir = path.join(sb.results, dirName)
const manifest = JSON.parse(fs.readFileSync(path.join(runDir, 'run.json'), 'utf8'))
const id = manifest.config.id
const logFile = path.join(runDir, 'thor.jsonl')
const logHash = sha(logFile)

/** The findings of the log, read here without the application. */
const records = []
for (const line of fs.readFileSync(logFile, 'utf8').split('\n')) {
  if (!line.includes('"THOR assessment"')) continue
  const o = JSON.parse(line)
  if (['Alert', 'Warning', 'Notice'].includes(o.meta?.level)) records.push(o)
}
const ruleNames = (o) => (o.reasons ?? []).map((r) => r.signature?.rule_name ?? '')
console.log(`the scan: ${records.length} findings, ${(fs.statSync(logFile).size / 1e6).toFixed(1)} MB log`)

const rows = (page) => page.locator('.frow:not(.frow--loading)')
const settled = (page, ms = 400) => sleep(ms)
async function selectText(page, locator) {
  await locator.scrollIntoViewIfNeeded()
  const box = await locator.boundingBox()
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + 1, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 1, y, { steps: 10 })
  await page.mouse.up()
  await settled(page, 250)
}
const hiddenCount = async (page) => Number((await page.locator('.xbtn .n').innerText()).replace(/\D/g, ''))
const ipc = (page, fn, ...args) => page.evaluate(fn, ...args)

let { app, page } = await launch(sb)
try {
  await setSize(app, 1500, 900)
  await go(page, `#/scans/${id}`)
  await page.waitForSelector('.frow', { timeout: 30000 })
  await settled(page, 600)
  const search = page.getByRole('searchbox', { name: 'Search findings' })
  const banner = page.locator('.fnotice .banner')
  const menu = page.locator('.selmenu')

  console.log('the list of a real scan')
  const total = Number((await page.locator('.fbar__count').innerText()).replace(/\D/g, ''))
  check(total === records.length, `the application lists ${total} findings, as many as the log holds`)
  const sortMs = await ipc(page, async (id) => {
    const t = performance.now()
    await window.lab.findings(id, { sort: 'object', dir: 'desc', offset: 0, limit: 100 })
    return performance.now() - t
  }, id)
  console.log(`      first sort of ${total} findings, as a page request: ${sortMs.toFixed(0)} ms`)

  console.log('select the name of a rule, then Filter out')
  const NOISY = 'WinSxS Executable File Creation By Non-System Process'
  const expected = records.filter((o) => ruleNames(o).some((n) => n.toLowerCase().includes(NOISY.toLowerCase()))).length
  const levelsOf = (list) => ['Alert', 'Warning', 'Notice'].map((l) => [l, list.filter((o) => o.meta.level === l).length]).filter(([, n]) => n > 0)
  const withRule = records.filter((o) => ruleNames(o).some((n) => n.toLowerCase().includes(NOISY.toLowerCase())))
  await search.fill(NOISY)
  await settled(page, 800)
  // Some findings have the rule as a second reason only: their row shows another rule. Take one whose main rule it is.
  const rule = rows(page).filter({ has: page.locator('.rule', { hasText: new RegExp(`^${NOISY}$`) }) }).first().locator('.rule')
  const shownRule = (await rule.innerText()).trim()
  check(shownRule === NOISY, `the row shows "${shownRule}" as its rule`)
  await selectText(page, rule)
  await menu.waitFor({ timeout: 5000 })
  await snap(page, 'real-01-selection')
  const t0 = Date.now()
  await menu.getByRole('button', { name: 'Filter out' }).click()
  await banner.waitFor()
  await banner.hover() // the message waits while the pointer is on it: it would go after three seconds
  const note = await banner.innerText()
  const hid = Number(/Hid ([\d,]+) finding/.exec(note)?.[1]?.replace(/,/g, ''))
  console.log(`      "${note.replace(/\s+/g, ' ').slice(0, 100)}…" after ${Date.now() - t0} ms`)
  check(hid >= expected && hid - expected <= Math.ceil(expected * 0.02), `it hid ${hid} findings; the log has ${expected} with that rule: the text is also in the summaries of a few others`)
  const levels = levelsOf(withRule)
  check(levels.every(([l]) => note.includes(l)), `it says by level what was hidden (${levels.map(([l, n]) => `${n.toLocaleString()} ${l}`).join(', ')} in the log)`)
  console.log(`      the notice: "${note.replace(/\s+/g, ' ').slice(0, 170)}"`)
  // Some of what the rule's name catches belongs to findings whose main reason is another rule: the case that makes a text filter risky.
  const mainRule = (o) => {
    let best
    for (const r of o.reasons ?? []) if (!best || (r.signature?.score ?? 0) > (best.signature?.score ?? 0)) best = r
    return best?.signature?.rule_name ?? ''
  }
  const secondary = withRule.filter((o) => !mainRule(o).toLowerCase().includes(NOISY.toLowerCase()))
  console.log(`      of those, ${secondary.length} have another rule as their main reason (${levelsOf(secondary).map(([l, n]) => `${n} ${l}`).join(', ') || 'none'}): ${[...new Set(secondary.map(mainRule))].slice(0, 3).join(', ')}`)

  console.log('look at what the filter hides, and keep what matters')
  await banner.getByRole('button', { name: 'Review' }).click()
  await settled(page, 1200)
  const listed = await page.locator('.fbar__count').innerText()
  check(listed.trim() === `${hid.toLocaleString()} of ${total.toLocaleString()} shown`, `the list shows exactly the ${hid} findings it hides (${listed.trim()})`)
  if (secondary.length > 0) {
    const firstRule = (await rows(page).first().locator('.rule').innerText()).trim()
    check(firstRule !== NOISY, `the first of them is not about that rule at all: "${firstRule}" (a ${secondary[0].meta.level}), so it is easy to see what else the filter hides`)
    await rows(page).first().hover()
    await rows(page).first().locator('.markbtn').click()
    await settled(page, 700)
    check((await rows(page).first().getAttribute('data-relevant')) === 'true', 'it is marked relevant from there')
    await snap(page, 'real-01b-review')
  }
  await page.getByRole('button', { name: 'Back to the list' }).click()
  await settled(page, 800)
  if (secondary.length > 0) check((await rows(page).first().getAttribute('data-relevant')) === 'true', 'back in the list, the one that was kept comes first')
  await search.fill('')
  await settled(page, 800)
  const kept = secondary.length > 0 ? 1 : 0
  const shown = await page.locator('.fbar__count').innerText()
  check(shown.trim() === `${(total - hid + kept).toLocaleString()} of ${total.toLocaleString()} shown`, `the list says ${shown.trim()}`)

  console.log('a hash from the details hides every copy of that file')
  const withHash = records.find((o) => o.subject?.hashes?.sha256 && records.filter((p) => p.subject?.hashes?.sha256 === o.subject.hashes.sha256).length > 1)
  if (withHash) {
    const sha256 = withHash.subject.hashes.sha256
    const copies = records.filter((o) => o.subject?.hashes?.sha256 === sha256).length
    const t1 = Date.now()
    const r = await ipc(page, ([id, text]) => window.lab.addFilter(id, text), [id, sha256])
    console.log(`      a filter on a hash, over ${total} findings: ${Date.now() - t1} ms (round trip through the application)`)
    check(r.ok && r.filter.hides === copies, `the hash of one file is in ${copies} findings, and the filter finds exactly those (${r.filter?.hides})`)
    await ipc(page, ([id, fid]) => window.lab.removeFilter(id, fid), [id, r.filter.id])
  } else {
    console.log('      (no hash occurs twice in this scan)')
  }

  console.log('mark findings, and restart')
  const first = await ipc(page, (id) => window.lab.findings(id, { offset: 0, limit: 5, sort: 'score', dir: 'asc' }), id)
  const lowest = first.rows.find((r) => !r.relevant) // what is relevant already comes first, so the lowest rated of the others is next
  await ipc(page, ([id, seq]) => window.lab.setRelevant(id, seq, true), [id, lowest.seq])
  const top = await ipc(page, (id) => window.lab.findings(id, { offset: 0, limit: 5, sort: 'score', dir: 'desc' }), id)
  const marked = kept + 1
  check(top.relevant === marked && top.rows.slice(0, marked).every((r) => r.relevant) && top.rows.slice(0, marked).some((r) => r.seq === lowest.seq), `the finding with a low score (${lowest.score}) is among the first ${marked} even when the list is sorted by score, highest first`)
  check(top.rows[marked].score >= lowest.score && !top.rows[marked].relevant, 'and the rest follows in the order of the sort')
  const triageFile = path.join(runDir, 'triage.json')
  const saved = JSON.parse(fs.readFileSync(triageFile, 'utf8'))
  check(saved.filters.length === 1 && saved.relevant.length === marked, `triage.json has the filter and the ${marked} marks (${fs.statSync(triageFile).size} bytes)`)
  check(sha(logFile) === logHash, 'the log of the scan is exactly as it was')
  await closeApp(app, page)
  ;({ app, page } = await launch(sb))
  await setSize(app, 1500, 900)
  const t2 = Date.now()
  await go(page, `#/scans/${id}`)
  await page.waitForSelector('.frow', { timeout: 30000 })
  console.log(`      the scan is open again ${Date.now() - t2} ms after the route changed`)
  await settled(page, 600)
  check((await hiddenCount(page)) === 1, 'the Hidden button shows the filter')
  check((await page.locator('.fbar__count').innerText()).trim() === `${(total - hid + kept).toLocaleString()} of ${total.toLocaleString()} shown`, 'the list is narrowed the same way')
  check((await rows(page).first().getAttribute('data-relevant')) === 'true' && (await page.locator('.frow[data-relevant="true"]').count()) === marked && (await rows(page).nth(marked - 1).getAttribute('data-relevant')) === 'true', 'and the relevant findings are the first rows')
  await snap(page, 'real-02-restored')

  assertClean(page, 'a real scan')
  console.log(`done: ${checks} checks`)
} catch (e) {
  console.error(e.message)
  await snap(page, 'real-failure').catch(() => undefined)
  process.exitCode = 1
} finally {
  await closeApp(app, page)
  fs.rmSync(fakeDir, { recursive: true, force: true })
  fs.rmSync(sb.base, { recursive: true, force: true })
}
