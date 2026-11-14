// Exclusions and evidence paths, end to end in the built app against a stand-in scanner (tests/helpers/fake-thor.cjs; no real THOR needed):
// a pattern that matches the evidence directory is refused before the start, the command shows the patterns as they were typed, a folder
// name with a comma reaches THOR quoted, and a file scan that looked at nothing is reported as a scan issue.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assertClean, closeApp, go, launch, makeSandbox, root, sleep, waitFor } from './e2e-lib.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}

const fake = path.join(root, 'tests', 'helpers', 'fake-thor.cjs')
const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-simthor-'))
for (const n of ['thor-macosx', 'thor-linux-64']) fs.writeFileSync(path.join(fakeDir, n), `#!/bin/sh\nexec node ${JSON.stringify(fake)} "$@"\n`, { mode: 0o755 })
fs.writeFileSync(path.join(fakeDir, 'thor-lab-example.lic'), 'stand-in license file') // without one the first-start dialog opens
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'thorlab-excl-'))
// A folder that is mounted under a path with "Users" in it (as an image mounted below /Users/analyst is), and one with a comma in its name.
const underUsers = path.join(base, 'Users', 'case1')
const withComma = path.join(base, 'Case 12, laptop')
for (const d of [underUsers, withComma]) fs.mkdirSync(d, { recursive: true })

const field = (page, label, opts) => page.getByLabel(label, opts)
const open = async (page) => {
  await go(page, '#/new')
  await field(page, 'Source host name or evidence label').waitFor()
}
const advancedOpen = async (page) => (await page.getByRole('button', { name: 'Advanced' }).getAttribute('aria-expanded')) === 'true'
const setForm = async (page, { root: dir, excludes }) => {
  await field(page, 'Source host name or evidence label').fill('WKS-EX')
  await field(page, 'Evidence directory', { exact: true }).fill(dir)
  if (!(await advancedOpen(page))) await page.getByRole('button', { name: 'Advanced' }).click()
  await field(page, 'Exclude paths').fill(excludes)
}
const startAndWaitForRun = async (page) => {
  await page.getByRole('button', { name: 'Start scan' }).click()
  await waitFor(async () => /#\/scans\//.test(await page.evaluate(() => location.hash)), { timeout: 60000, label: 'the run page' })
  return page.evaluate(() => location.hash.split('/')[2])
}
const finished = (page, id) =>
  waitFor(async () => (await page.evaluate(() => window.lab.runs())).find((r) => r.config.id === id)?.state?.startsWith('Completed'), { timeout: 60000, interval: 500, label: 'the scan to complete' })

console.log('patterns and paths')
let { app, page } = await launch(makeSandbox({ seedRealRun: false, settings: { thorDir: fakeDir, threadBudget: 4, maxConcurrent: 2 } }), { env: { FAKE_MS: '2500', FAKE_COMMAND_DELAY: '300' } })
try {
  await page.evaluate(() => window.lab.thorInfo(true)) // the license check, once, so that the start is quick
  await open(page)

  await setForm(page, { root: underUsers, excludes: '\\\\Windows\\\\\n\\\\Users' })
  await page.getByRole('button', { name: 'Start scan' }).click()
  const error = field(page, 'Exclude paths').locator('xpath=ancestor::div[contains(@class,"field")][1]').locator('.field__error')
  await error.waitFor({ timeout: 20000 })
  const text = await error.innerText()
  check(/\\\\Users matches the evidence directory/.test(text) && text.includes(underUsers), 'a pattern that matches the evidence directory is refused, with the pattern and the directory named')
  check(!/Windows/.test(text), 'and only that pattern is named, not \\\\Windows\\\\ which matches nothing but what is inside')
  check(/skip everything in it/.test(text) && /not against the original location/.test(text), 'the message says what would happen and what THOR matches against')
  check((await page.evaluate(() => location.hash)) === '#/new', 'no scan was started')
  check((await page.locator('.formactions__msg').innerText()).includes('1 problem needs'), 'the form counts it as a problem')
  check((await page.evaluate(() => window.lab.runs())).length === 0, 'and nothing is in the list of scans')

  console.log('closed Advanced section opens for the problem')
  await page.getByRole('button', { name: 'Advanced' }).click() // close it again
  check(!(await advancedOpen(page)), 'Advanced is closed')
  await page.getByRole('button', { name: 'Start scan' }).click()
  await sleep(1500)
  check(await advancedOpen(page), 'Start opens it, because the exclusions are in there')

  console.log('the corrected patterns')
  await field(page, 'Exclude paths').fill('\\\\Windows\\\\\n\\\\Program Files')
  const id = await startAndWaitForRun(page)
  check(true, `the scan starts (${id})`)
  await finished(page, id)
  await go(page, `#/scans/${id}/config`)
  await page.locator('.codeblock').first().waitFor()
  const command = await page.locator('.codeblock').first().innerText()
  check(process.platform === 'win32' || command.includes("--exclude-path '\\\\Windows\\\\' --exclude-path '\\\\Program Files'"), 'the command shows the patterns as typed, in single quotes, not doubled and not bare')
  const argsFile = (await page.evaluate((i) => window.lab.runs().then((rs) => rs.find((r) => r.config.id === i).config.outputDir), id)) + '/args.json'
  const given = JSON.parse(fs.readFileSync(argsFile, 'utf8'))
  check(given.filter((a, i) => given[i - 1] === '--exclude-path').join(' | ') === '\\\\Windows\\\\ | \\\\Program Files', 'and THOR was given exactly those patterns')

  console.log('a folder with a comma in its name')
  await open(page)
  // The host name and the evidence of the last scan are not kept after a start (audit M-13): both are entered again.
  await field(page, 'Source host name or evidence label').fill('WKS-EX')
  await field(page, 'Evidence directory', { exact: true }).fill(withComma)
  const id2 = await startAndWaitForRun(page)
  await finished(page, id2)
  const given2 = JSON.parse(fs.readFileSync((await page.evaluate((i) => window.lab.runs().then((rs) => rs.find((r) => r.config.id === i).config.outputDir), id2)) + '/args.json', 'utf8'))
  const pathArg = given2[given2.indexOf('--path') + 1]
  check(pathArg === `"${withComma}"`, 'THOR is given the path quoted, so that it does not read it as two paths')
  await go(page, `#/scans/${id2}/config`)
  await page.locator('.codeblock').first().waitFor()
  check(process.platform === 'win32' || (await page.locator('.codeblock').first().innerText()).includes(`--path '"${withComma}"'`), 'and the command shows it that way')
  assertClean(page, 'the patterns and paths')
} finally {
  await closeApp(app, page)
}

console.log('a file scan that looked at nothing')
for (const [scanned, reported] of [['0', true], ['1', true], ['40', false]]) {
  ;({ app, page } = await launch(makeSandbox({ seedRealRun: false, settings: { thorDir: fakeDir, threadBudget: 4, maxConcurrent: 2 } }), { env: { FAKE_MS: '2500', FAKE_COMMAND_DELAY: '300', FAKE_SCANNED: scanned } }))
  try {
    await page.evaluate(() => window.lab.thorInfo(true))
    await open(page)
    await setForm(page, { root: withComma, excludes: '\\\\Windows\\\\' })
    const id = await startAndWaitForRun(page)
    await finished(page, id)
    await go(page, `#/scans/${id}/issues`)
    await sleep(800)
    const shown = (await page.getByText('Nothing in the evidence was scanned').count()) > 0
    check(shown === reported, `THOR scanned ${scanned} element(s): ${reported ? 'the issue "Nothing in the evidence was scanned" is listed' : 'no such issue'}`)
    if (reported) {
      await page.getByRole('button', { name: 'Details' }).first().click()
      const detail = await page.locator('.igroup__items').first().innerText()
      check(/no more than the evidence directory itself/.test(detail) && detail.includes('\\\\Windows\\\\'), 'its details name the usual causes and the exclusion of the scan')
      const state = (await page.evaluate(() => window.lab.runs()))[0].state
      check(state === 'Completed with issues', `the scan is shown as ${state}`)
    }
    assertClean(page, `after ${scanned} elements`)
  } finally {
    await closeApp(app, page)
  }
}
fs.rmSync(base, { recursive: true, force: true })
console.log('ok')
