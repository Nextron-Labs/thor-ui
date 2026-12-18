// Matching rules over a REAL scan (THOR 11, lab mode, a mounted Windows image): the counts the tab shows for every rule (findings, by level,
// the findings only that rule matched) are compared with a count of THOR's log made here without the application, and so is what
// deactivating the noisiest rules hides. The scan is copied into a sandbox first and never touched. With OUT set, the tab is saved there
// as 51-matching-rules.png (OUT=docs/screenshots for the documentation): the rule with the most findings deactivated, the details of RULE
// (default: the second rule of the list) open.
//   REAL_RUN=<results folder of a finished scan> [OUT=<folder>] [RULE=<rule name>] node scripts/e2e-matching-rules-real.mjs
import fs from 'node:fs'
import path from 'node:path'
import { closeApp, go, launch, makeSandbox, setSize, sleep, standInThorFolder, THOR_DIR, waitFor } from './e2e-lib.mjs'

const SRC = process.env.REAL_RUN
if (!SRC || !fs.existsSync(path.join(SRC, 'thor.jsonl'))) {
  console.error('Set REAL_RUN to the results folder of a finished scan.')
  process.exit(2)
}
const LEVELS = ['Alert', 'Warning', 'Notice']
let checks = 0
const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  checks++
  console.log(`  ok  ${what}`)
}
const sb = makeSandbox({ seedRealRun: false })
const thorDir = fs.existsSync(path.join(THOR_DIR, 'thor-macosx')) ? THOR_DIR : standInThorFolder(path.join(sb.base, 'thor'))
fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ thorDir, resultsDir: sb.results, maxConcurrent: 1, threadBudget: 4 }))
const dest = path.join(sb.results, path.basename(SRC))
fs.mkdirSync(dest)
fs.copyFileSync(path.join(SRC, 'thor.jsonl'), path.join(dest, 'thor.jsonl'))
const manifest = JSON.parse(fs.readFileSync(path.join(SRC, 'run.json'), 'utf8'))
manifest.config.outputDir = dest
manifest.jsonPath = path.join(dest, 'thor.jsonl')
delete manifest.reportPath
fs.writeFileSync(path.join(dest, 'run.json'), JSON.stringify(manifest, null, 2))
const id = manifest.config.id

/**
 * The log counted without the application: every assessment that is not Info is a finding; its rules are the type and name of each reason
 * (the summary when a reason has no rule name), each once; it can be hidden by rules only when THOR logged all the reasons it counted.
 */
const BREAKS = new RegExp(`[${String.fromCharCode(10, 13, 0x85, 0x2028, 0x2029)}]`, 'g')
const text = (v) => (typeof v === 'string' && v.trim() ? v : undefined)
const findings = []
for (const line of fs.readFileSync(path.join(dest, 'thor.jsonl'), 'utf8').split('\n')) {
  if (!line.includes('"THOR assessment"')) continue
  const o = JSON.parse(line)
  if (o.type !== 'THOR assessment' || o.meta?.level === 'Info') continue
  const level = LEVELS.includes(o.meta?.level) ? o.meta.level : 'Alert'
  const reasons = Array.isArray(o.reasons) ? o.reasons : []
  const count = typeof o.reason_count === 'number' ? o.reason_count : reasons.length
  const keys = new Set()
  let whole = reasons.length >= count
  for (const r of reasons) {
    const name = text(r?.signature?.rule_name) ?? text(r?.summary)
    if (!name) {
      whole = false
      continue
    }
    const kind = (text(r?.signature?.kind) ?? 'Rule').replace(BREAKS, ' ').trim().split('|').join('/')
    keys.add(`${kind}|${name.replace(BREAKS, ' ').trim().slice(0, 300)}`)
  }
  findings.push({ level, keys: [...keys], whole })
}
const expected = new Map()
for (const f of findings) {
  for (const k of f.keys) {
    const r = expected.get(k) ?? { findings: 0, Alert: 0, Warning: 0, Notice: 0, alone: 0 }
    r.findings++
    r[f.level]++
    if (f.keys.length === 1 && f.whole) r.alone++
    expected.set(k, r)
  }
}
const hiddenBy = (off) => findings.filter((f) => f.whole && f.keys.length > 0 && f.keys.every((k) => off.has(k))).length
if (findings.length === 0) {
  console.log('the log has no findings: no rules to compare')
  fs.rmSync(sb.base, { recursive: true, force: true })
  process.exit(0)
}
console.log(`the log: ${findings.length} findings, ${expected.size} rules, ${findings.filter((f) => f.keys.length > 1).length} matched by several rules, ${findings.filter((f) => !f.whole).length} with reasons THOR did not all log`)

const { app, page } = await launch(sb)
try {
  await setSize(app, Number(process.env.WIDTH ?? 1440), Number(process.env.HEIGHT ?? 900))
  await go(page, `#/scans/${id}/rules`)
  await page.locator('.rtable tbody tr').first().waitFor({ timeout: 120000 })
  await sleep(500)

  console.log('the counts')
  const list = await page.evaluate((id) => window.lab.rules(id), id)
  check(list.findings === findings.length, `the tab counts ${list.findings} findings, as many as the log has`)
  check(list.rules.length === expected.size, `and ${list.rules.length} rules`)
  const wrong = list.rules.filter((r) => {
    const e = expected.get(r.key)
    return !e || e.findings !== r.findings || LEVELS.some((l) => e[l] !== r.bySeverity[l]) || e.alone !== r.alone
  })
  check(wrong.length === 0, `every rule's findings, levels and findings only it matched are the log's${wrong.length ? ` (wrong: ${wrong.slice(0, 3).map((r) => r.name).join(', ')})` : ''}`)
  const rows = await page.locator('.rtable tbody tr').evaluateAll((trs) => trs.slice(0, 10).map((tr) => [...tr.querySelectorAll('td')].map((td) => td.innerText.replace(/\s+/g, ' ').trim())))
  const top = [...list.rules].sort((x, y) => y.findings - x.findings || x.name.localeCompare(y.name)).slice(0, 10)
  check(
    rows.every((c, i) => c[0].startsWith(top[i].name) && c[2] === top[i].findings.toLocaleString('en-US') && c[6] === top[i].alone.toLocaleString('en-US')),
    `the first ${rows.length} rows of the table are the rules with the most findings, with their counts`
  )
  for (const r of top.slice(0, 5)) console.log(`    ${r.name} (${r.kind}): ${r.findings} findings, ${LEVELS.map((l) => `${r.bySeverity[l]} ${l}`).join(', ')}; only this rule: ${r.alone}`)

  console.log('deactivating the noisiest rules')
  const noisy = [...list.rules].sort((x, y) => y.alone - x.alone).slice(0, 3)
  for (const r of noisy) {
    await page.getByRole('button', { name: `Hide the matches of ${r.name}`, exact: true }).click()
    await waitFor(async () => (await page.evaluate((id) => window.lab.triage(id), id)).rules.length === noisy.indexOf(r) + 1, { timeout: 10000, label: 'the rule off' })
  }
  const want = hiddenBy(new Set(noisy.map((r) => r.key)))
  const state = await page.evaluate((id) => window.lab.triage(id), id)
  check(state.hidden === want, `${noisy.map((r) => r.name).join(', ')}: they hide ${state.hidden} findings, the log's findings that only they matched (${want})`)
  const together = noisy.reduce((n, r) => n + r.alone, 0)
  console.log(`    (each alone: ${noisy.map((r) => r.alone).join(' + ')} = ${together}; together ${want}, the findings matched only by two of them included)`)
  await page.locator('.tabnav a.tabnav__item', { hasText: 'Findings' }).click()
  await page.locator('.fbar__count:visible').waitFor() // not a row: the rules may hide every finding
  await sleep(800)
  const shown = (await page.locator('.fbar__count:visible').innerText()).trim()
  check(shown === `${(findings.length - want).toLocaleString('en-US')} of ${findings.length.toLocaleString('en-US')} shown`, `the Findings tab lists the others (${shown})`)
  const saved = JSON.parse(fs.readFileSync(path.join(dest, 'triage.json'), 'utf8'))
  check(saved.rules.length === noisy.length, "the rules are saved in the copy's triage.json")
  await page.evaluate(([id, keys]) => window.lab.activateRules(id, keys), [id, noisy.map((r) => r.key)])

  if (process.env.OUT) {
    const first = top[0]
    const shot = list.rules.find((r) => r.name === process.env.RULE) ?? top[1]
    await go(page, `#/scans/${id}/rules`)
    await page.locator('.rtable tbody tr').first().waitFor()
    await page.getByRole('button', { name: `Hide the matches of ${first.name}`, exact: true }).click()
    await page.locator('.rules .fnew .banner').waitFor()
    await page.locator('.rules .fnew .banner').getByRole('button', { name: 'Dismiss' }).click()
    await page.locator('.rtable tbody tr', { has: page.locator('.rname__name', { hasText: shot.name }) }).locator('.rname').click()
    await page.locator('.rpanel .rpanel__effect').waitFor()
    await sleep(600)
    await page.screenshot({ path: path.join(process.env.OUT, '51-matching-rules.png') })
    console.log(`  the screenshot: ${first.name} deactivated, the details of ${shot.name}`)
  }
  check(page.errors.length === 0, 'no errors on the page')
} finally {
  await closeApp(app, page).catch(() => undefined)
}
console.log(`\n${checks} checks passed`)
fs.rmSync(sb.base, { recursive: true, force: true })
