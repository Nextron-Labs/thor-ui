// The Findings list keeps the reader's place (audit wave 3.3: M-15, M-16, M-31, M-32, L-72, L-73, L-81), in the app, with the simulated
// scanner (tests/helpers/fake-thor.cjs) and a finished scan in a sandbox; no real THOR.
//  - M-15: the audit's reproduction: the sixth row, Escape, M, a second later M: no finding is left marked (it used to mark two).
//  - M-31: "Show new findings" while scrolled down keeps the first row in view where it was.
//  - M-32: leaving the scan and coming back finds the level, search, sort, open finding and scroll position as they were.
//  - M-16: a message with Undo stays; an Alert that arrives and that a filter hides at once is said in a banner that stays.
//  - L-72, L-73, L-81: Hidden counts findings; Reset view; Escape in a field; no Filter out on labels; a filter that hides nothing in a
//    finished scan is not kept; references can be copied; a right-click menu; the active row stays drawn; the menus of the workflow
//    editor take the arrow keys and close when the focus leaves them.
import fs from 'node:fs'
import path from 'node:path'
import { assertClean, closeApp, go, launch, makeSandbox, setSize, showOnVirtualDisplay, sleep, standInThorFolder, waitFor } from './e2e-lib.mjs'
import { writeFixtureRun } from './triage-fixture.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}
const finding = (n, { level = 'Warning', score = 60, rule = 'SUSP_Generic', name = `file${n}.bin` } = {}) => ({
  type: 'THOR assessment',
  meta: { time: `2026-10-12T13:${String(10 + Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}.000000+02:00`, level, module: 'Filescan', scan_id: 'S-list', hostname: 'WKS-LIST' },
  message: level === 'Alert' ? 'Malicious file found' : 'Suspicious file found',
  score,
  subject: { type: 'file', path: `C:\\Users\\bob\\Documents\\${name}`, exists: 'yes' },
  reasons: [{ type: 'reason', summary: `Rule ${rule}`, signature: { score, rule_name: rule, kind: 'YARA Rule', reference: [`https://example.invalid/${rule}`] }, matched: [] }],
  reason_count: 1,
  log_version: 'v3.0.0'
})

const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: '', maxConcurrent: 1, threadBudget: 2 } })
const thorDir = standInThorFolder(path.join(sb.base, 'simthor'))
fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(sb.user, 'settings.json'), 'utf8')), thorDir }))
// A finished scan of 40 findings: Alerts, Warnings, Notices.
const done = writeFixtureRun(sb.results, {
  name: 'WKS-DONE',
  id: 'dn12cd34',
  findings: Array.from({ length: 40 }, (_, i) => finding(i, { level: i < 8 ? 'Alert' : i < 24 ? 'Warning' : 'Notice', score: 99 - i, name: `doc${i}.exe` }))
})
// A scan that reports 360 findings, the scores mixed, so new ones sort in above the rows in view; late Alerts of one rule.
const live = Array.from({ length: 360 }, (_, i) =>
  i >= 300 && i % 10 === 0 ? finding(i, { level: 'Alert', score: 95, rule: 'LATE_ALERT', name: `late${i}.exe` }) : finding(i, { score: 40 + ((i * 37) % 59), name: `live${i}.bin` })
)
const evidence = path.join(sb.base, 'evidence')
fs.mkdirSync(evidence)
// In a file: as JSON the 360 findings are about 190 KB, more than Linux takes in one environment variable (128 KB, spawn E2BIG).
const liveFile = path.join(sb.base, 'live-findings.json')
fs.writeFileSync(liveFile, JSON.stringify(live))

const rows = (page) => page.locator('.frow:not(.frow--loading)')
const names = async (page) => (await rows(page).locator('.l1.name').allInnerTexts()).map((t) => t.trim())
const firstInView = (page) =>
  page.evaluate(() => {
    const el = document.querySelector('.fgrid__scroll')
    const head = 32
    const top = el.getBoundingClientRect().top + head + 2
    const row = [...document.querySelectorAll('.frow:not(.frow--loading)')].find((r) => r.getBoundingClientRect().bottom > top + 10)
    return { name: row?.querySelector('.l1.name')?.textContent?.trim(), scrollTop: el.scrollTop, offset: row ? Math.round(row.getBoundingClientRect().top - top) : null }
  })
const marked = (page, id) => page.evaluate((id) => window.lab.triage(id).then((s) => s.relevant), id)

let ok = false
const { app, page } = await launch(sb, { env: { FAKE_FINDINGS_FILE: liveFile, FAKE_FINDING_MS: '35', FAKE_MS: '60000', FAKE_COMMAND_DELAY: '300' } })
try {
  await showOnVirtualDisplay(app, page)
  await setSize(app, 1500, 900)

  console.log('M twice on the same row (M-15, the audit reproduction)')
  await go(page, `#/scans/${done.id}`)
  await page.waitForSelector('.frow:not(.frow--loading)')
  await sleep(400)
  const sixth = (await names(page))[5]
  await rows(page).nth(5).click()
  await page.locator('.dpanel').waitFor()
  await page.keyboard.press('Escape')
  await sleep(300)
  check((await page.locator('.dpanel').count()) === 0, 'Escape closes the details; the list keeps the keyboard')
  await page.keyboard.press('m')
  await sleep(1000)
  check((await names(page))[5] === sixth && (await rows(page).nth(5).getAttribute('data-relevant')) === 'true', `M marks ${sixth}, which stays in its row`)
  await page.keyboard.press('m')
  await sleep(600)
  check((await marked(page, done.id)) === 0, 'M a second later takes the mark off the same finding: none is marked (it used to mark two)')
  await rows(page).nth(2).hover()
  await rows(page).nth(2).locator('.markbtn').dblclick()
  await sleep(600)
  check((await marked(page, done.id)) === 1, 'a double click on a star marks one finding, once')
  await rows(page).nth(2).locator('.markbtn').click()
  await sleep(500)
  check((await marked(page, done.id)) === 0, 'and a click takes it off again')

  console.log('Hidden counts findings; Reset view (L-72); a filter that hides nothing is not kept (L-73)')
  await page.getByRole('button', { name: /^Hidden/ }).click()
  const box = page.locator('#exclusion-filters').getByRole('textbox', { name: 'Text to hide' })
  await box.fill('zzqqxx-nothing')
  await box.press('Enter')
  await sleep(500)
  check(/nothing to hide, so no filter was set/.test(await page.locator('#exclusion-filters [role=alert]').innerText()), 'in a finished scan a filter that hides nothing is refused, and the field says why')
  await box.fill('doc3')
  await box.press('Enter') // doc3.exe, doc30.exe ... doc39.exe
  await sleep(600)
  check((await page.locator('.xbtn .n').innerText()).trim() === '11', 'the Hidden button counts the findings it hides (11), like the chips beside it')
  check(/^1 Alert, 0|1 Alert|Warning|Notice/.test(await page.locator('.xchip__n').first().innerText()), `the filter's findings are counted by level in words (${await page.locator('.xchip__n').first().innerText()})`)
  await sleep(5000)
  check((await page.locator('.fnotice .banner').count()) === 1, 'the message with Undo is still there after 5 seconds (M-16)')
  await page.locator('.fnotice .banner').getByRole('button', { name: 'Undo' }).click()
  await sleep(400)
  await page.getByRole('searchbox', { name: 'Search findings' }).fill('doc1')
  await sleep(600)
  check(await page.getByRole('button', { name: 'Reset view' }).isVisible(), 'a search offers Reset view (it no longer says Clear filters, beside the filters that hide)')
  await page.getByRole('button', { name: 'Reset view' }).click()
  await sleep(500)

  console.log('Escape in a field, Filter out, references, the right-click menu (L-73)')
  await rows(page).first().click()
  await page.getByRole('tab', { name: /Reasons/ }).click()
  const reasonsSearch = page.getByRole('searchbox', { name: 'Search reasons' })
  await reasonsSearch.fill('rule')
  await reasonsSearch.press('Escape')
  await sleep(200)
  check((await page.locator('.dpanel').count()) === 1, 'Escape in Search reasons does not close the details')
  await reasonsSearch.focus()
  await reasonsSearch.fill('')
  await reasonsSearch.press('Escape')
  await sleep(200)
  check((await page.locator('.dpanel').count()) === 1 && (await page.evaluate(() => document.activeElement?.classList.contains('dpanel'))), 'an empty field: Escape leaves it, for the details')
  check((await page.locator('.reason__refs li').count()) === 1 && (await page.locator('.reason__refs').getByRole('button', { name: 'Copy reference' }).count()) === 1, 'a reference has its own Copy')
  await page.getByRole('tab', { name: 'Object' }).click()
  await sleep(200)
  await page.evaluate(() => {
    const dt = document.querySelector('.dpanel__body dt')
    const r = document.createRange()
    r.selectNodeContents(dt)
    window.getSelection().removeAllRanges()
    window.getSelection().addRange(r)
  })
  await sleep(500)
  check((await page.locator('.selmenu').count()) === 0, 'a label of the details ("Path") offers no Filter out: no finding holds it')
  await page.evaluate(() => window.getSelection().removeAllRanges())
  check((await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.listenerCount('context-menu'))) > 0, 'a right click opens a menu (Cut, Copy, Paste in fields)')
  const status = await page.locator('.dpanel__said').textContent()
  check(/Details of doc\d+\.exe open beside the list/.test(status), `opening the details beside the list is said ("${status}")`)
  await page.keyboard.press('Escape')
  await sleep(300)

  console.log('open details move along with the arrow keys')
  const nameAt = (i) => page.locator(`.frow[aria-rowindex="${i + 2}"] .l1.name`).innerText().then((t) => t.trim())
  const shown = () => page.locator('.dpanel__title').innerText().then((t) => t.trim())
  const openRow = () => page.locator('.frow[aria-selected="true"]').getAttribute('aria-rowindex').then((r) => Number(r) - 2)
  const grid = page.locator('.fgrid__scroll')
  await grid.evaluate((el) => (el.scrollTop = 0))
  await sleep(200)
  await page.locator('.frow[aria-rowindex="2"]').click()
  await page.getByRole('tab', { name: /Reasons/ }).click()
  await page.evaluate(() => {
    // Whether the details ever say "Loading" while they move along: the finding before stays until the next one is there.
    window.__flashes = 0
    const panel = document.querySelector('.dpanel')
    new MutationObserver(() => /Loading/.test(panel.textContent) && window.__flashes++).observe(panel, { childList: true, subtree: true, characterData: true })
  })
  await grid.focus()
  await page.keyboard.press('ArrowDown')
  await sleep(300)
  check((await openRow()) === 1 && (await shown()) === (await nameAt(1)), `Down shows the next finding in the details (${await shown()})`)
  check((await page.getByRole('tab', { name: /Reasons/ }).getAttribute('aria-selected')) === 'true', 'in the tab that was open (Reasons)')
  // The pointer still rests on the row that was clicked: it must not look like a second place (grey, with its star) beside the cursor.
  const look = (i) => page.locator(`.frow[aria-rowindex="${i + 2}"]`).evaluate((r) => `${getComputedStyle(r).backgroundColor} star ${getComputedStyle(r.querySelector('.markbtn')).opacity}`)
  const plainRow = await page.evaluate(() => {
    const r = [...document.querySelectorAll('.frow:not(.frow--loading):not([data-relevant]):not([aria-selected="true"])')].find((x) => x.getAttribute('aria-rowindex') !== '2')
    return Number(r.getAttribute('aria-rowindex')) - 2
  })
  await sleep(200)
  const plainLook = await look(plainRow)
  check((await look(0)) === plainLook, `the clicked row under the resting pointer looks like any other row while the keys move (${await look(0)}; row ${plainRow}: ${plainLook})`)
  const clicked = await page.locator('.frow[aria-rowindex="2"]').boundingBox()
  await page.mouse.move(clicked.x + clicked.width / 2 + 6, clicked.y + clicked.height / 2)
  await sleep(300)
  check((await look(0)) !== plainLook && (await look(0)).endsWith('star 1'), `the pointer moves: the row under it shows it again (${await look(0)})`)
  await grid.focus()
  await page.keyboard.press('ArrowUp')
  await sleep(300)
  check((await openRow()) === 0 && (await shown()) === (await nameAt(0)), 'Up shows the one before')
  check((await page.evaluate(() => window.__flashes)) === 0, `on the way the details never flash "Loading" (${await page.evaluate(() => window.__flashes)} times)`)
  await page.locator('.dpanel [role="tab"]', { hasText: 'Analyst note' }).click()
  await sleep(300)
  const flashesBefore = await page.evaluate(() => window.__flashes) // opening the note tab reads the note: that may say so
  await grid.focus()
  await page.keyboard.press('ArrowDown')
  await sleep(300)
  await page.keyboard.press('ArrowUp')
  await sleep(300)
  check((await page.evaluate(() => window.__flashes)) === flashesBefore, `nor in the note, which changes with its finding (${(await page.evaluate(() => window.__flashes)) - flashesBefore} times)`)
  await page.getByRole('tab', { name: /Reasons/ }).click()
  await sleep(300)
  // A click is not the cursor moving: right after it the details never show the finding before, so what is read at once (by a person, a
  // test or a screenshot) is the clicked finding or "Loading…".
  const beforeClick = await shown()
  await page.locator('.frow[aria-rowindex="5"]').click()
  const atClick = await shown()
  check(atClick !== beforeClick, `right after a click on another row the details no longer show the finding before ("${atClick}", was "${beforeClick}")`)
  await sleep(300)
  check((await shown()) === (await nameAt(3)), `and then the clicked one (${await shown()})`)
  await grid.focus()
  await page.keyboard.press('Home')
  await sleep(300)
  // A key held down: the first press, then repeats. The details wait for the key to be let go.
  await page.keyboard.down('ArrowDown')
  await page.keyboard.down('ArrowDown')
  await page.keyboard.down('ArrowDown')
  await page.keyboard.down('ArrowDown')
  check((await openRow()) === 1, `while the key is held, the details stay on the finding of the first press (row ${await openRow()})`)
  await page.keyboard.up('ArrowDown')
  await sleep(400)
  check((await openRow()) === 4 && (await shown()) === (await nameAt(4)), `let go, they show the finding the cursor stopped on (row ${await openRow()})`)
  await page.keyboard.press('End')
  await sleep(600)
  const lastRow = Number(await grid.getAttribute('aria-rowcount')) - 2
  check((await openRow()) === lastRow, `End shows the last finding (row ${await openRow()} of ${lastRow})`)
  await page.keyboard.press('Home')
  await sleep(400)
  await page.keyboard.press('Escape')
  await sleep(300)
  await page.keyboard.press('ArrowDown')
  await sleep(300)
  check((await page.locator('.dpanel').count()) === 0, 'with the details closed, Down moves the cursor and opens nothing')
  await page.keyboard.press('Home')

  console.log('the active row stays drawn when the list is scrolled away from it (L-81)')
  await setSize(app, 1500, 600)
  await page.locator('.fgrid__scroll').focus()
  await page.keyboard.press('Home')
  const activeSeq = await page.evaluate(() => document.querySelector('.fgrid__scroll').getAttribute('aria-activedescendant'))
  await page.locator('.fgrid__scroll').evaluate((el) => (el.scrollTop = el.scrollHeight))
  await sleep(500)
  check(await page.evaluate((id) => !!document.getElementById(id), activeSeq), 'the active row is still in the page, as the grid says')
  check((await page.locator('.fgrid__scroll').getAttribute('data-has-active')) === 'false', 'and the grid itself carries the focus ring while the row is out of view')
  await setSize(app, 1500, 900)

  console.log('leaving the scan and coming back (M-32)')
  await page.locator('.fbar').getByRole('button', { name: /^Warnings/ }).click()
  await page.getByRole('searchbox', { name: 'Search findings' }).fill('doc')
  await sleep(500)
  await page.getByRole('button', { name: 'Sort by Score' }).click()
  await sleep(500)
  // The name from the row: the details say "Loading…" until the record is read, which takes a while on a slow runner.
  const open = (await rows(page).nth(3).locator('.l1.name').innerText()).trim()
  const title = async () => ((await page.locator('.dpanel__title').count()) ? (await page.locator('.dpanel__title').innerText()).trim() : '')
  await rows(page).nth(3).click()
  await waitFor(async () => (await title()) === open, { timeout: 15000, interval: 200, label: `the details of ${open}` })
  await go(page, '#/scans')
  await sleep(500)
  await go(page, `#/scans/${done.id}`)
  await page.waitForSelector('.frow:not(.frow--loading)')
  await sleep(600)
  check((await page.locator('.fbar').getByRole('button', { name: /^Warnings/ }).getAttribute('aria-pressed')) === 'true', 'the level is as it was')
  check((await page.getByRole('searchbox', { name: 'Search findings' }).inputValue()) === 'doc', 'the search is as it was')
  check((await page.getByRole('columnheader', { name: /Score/ }).getAttribute('aria-sort')) !== 'none', 'the sort is as it was')
  const reopened = await waitFor(async () => ((await title()) === open ? open : ''), { timeout: 15000, interval: 200, label: 'the details' }).catch(() => title())
  check(reopened === open, `the finding that was open is open (${open}${reopened === open ? '' : `; the details show ${reopened || 'nothing'}`})`)
  await page.getByRole('button', { name: 'Reset view' }).click()
  await page.keyboard.press('Escape')
  await sleep(400)
  await setSize(app, 1500, 600)
  await page.locator('.fgrid__scroll').evaluate((el) => (el.scrollTop = 700))
  await sleep(500)
  const left = await firstInView(page)
  await go(page, '#/settings')
  await sleep(400)
  await go(page, `#/scans/${done.id}`)
  await page.waitForSelector('.frow:not(.frow--loading)')
  // The place is restored once the list has said where the finding is (an answer from the main process): slow on a 2-core runner.
  const back = await waitFor(async () => {
    const b = await firstInView(page)
    return b.name === left.name && Math.abs(b.scrollTop - left.scrollTop) <= 2 ? b : null
  }, { timeout: 8000, interval: 200, label: 'the place' }).catch(() => firstInView(page))
  check(back.name === left.name && Math.abs(back.scrollTop - left.scrollTop) <= 2, `the list is scrolled to where it was (${left.name} at ${left.scrollTop} px → ${back.name} at ${back.scrollTop} px)`)
  await setSize(app, 1500, 900)

  console.log('a running scan: Show new findings keeps the place (M-31), a hidden Alert that arrives is said (M-16)')
  const r = await page.evaluate((e) => window.lab.start({ sourceHostname: 'WKS-LIVE', roots: [e], mappings: [], targetOs: 'auto', excludePaths: [] }), evidence)
  const liveId = r.summary.config.id
  await go(page, `#/scans/${liveId}`)
  await page.waitForSelector('.frow:not(.frow--loading)', { timeout: 30000 })
  await page.getByRole('button', { name: /^Hidden/ }).click()
  await page.locator('#exclusion-filters').getByRole('textbox', { name: 'Text to hide' }).fill('LATE_ALERT')
  await page.locator('#exclusion-filters').getByRole('textbox', { name: 'Text to hide' }).press('Enter')
  await sleep(300)
  await page.getByRole('button', { name: /^Hidden/ }).click()
  await waitFor(async () => (await page.evaluate((id) => window.lab.runs().then((x) => x.find((y) => y.config.id === id).counts.Warning), liveId)) >= 160, { timeout: 30000, interval: 300, label: '160 findings' })
  await page.getByRole('button', { name: 'Show new findings' }).click().catch(() => undefined)
  await sleep(800)
  await page.locator('.fgrid__scroll').evaluate((el) => (el.scrollTop = 3000))
  await sleep(600)
  await page.locator('.fgrid__scroll').hover()
  await page.mouse.wheel(0, 10)
  const before = await firstInView(page)
  await page.getByRole('button', { name: 'Show new findings' }).waitFor({ timeout: 20000 })
  await sleep(1500) // more arrive, several sort in above the rows in view
  const before2 = await firstInView(page)
  await page.getByRole('button', { name: 'Show new findings' }).click()
  await sleep(300)
  const after = await waitFor(async () => {
    const a = await firstInView(page)
    return a.name === before2.name && Math.abs(a.offset - before2.offset) <= 2 ? a : null
  }, { timeout: 8000, interval: 200, label: 'the place after Show new findings' }).catch(() => firstInView(page))
  check(after.scrollTop > 1000, `the list is not thrown back to the top (scrolled ${before2.scrollTop} before, ${after.scrollTop} after)`)
  check(after.name === before2.name && Math.abs(after.offset - before2.offset) <= 2, `the first row in view is the same finding, where it was (${before2.name} → ${after.name})`)
  void before
  await waitFor(async () => (await page.locator('.fnew .banner', { hasText: 'that arrived since it was set' }).count()) === 1, { timeout: 30000, interval: 300, label: 'the banner about hidden Alerts' })
  const said = await page.locator('.fnew .banner', { hasText: 'that arrived since it was set' }).innerText()
  check(/A filter hid \d+ Alerts? that arrived since it was set/.test(said), `an Alert that a filter hid as it arrived is said ("${said.split('\n')[0]}")`)
  await sleep(4000)
  check((await page.locator('.fnew .banner', { hasText: 'that arrived since it was set' }).count()) === 1, 'and it stays')
  await page.locator('.fnew .banner', { hasText: 'that arrived since it was set' }).getByRole('button', { name: 'Review' }).click()
  const reviewed = await waitFor(async () => {
    const n = await names(page)
    return n.length > 0 && n.every((x) => x.startsWith('late')) ? n : null
  }, { timeout: 8000, interval: 200, label: 'the hidden findings' }).catch(() => names(page))
  check(reviewed.length > 0 && reviewed.every((n) => n.startsWith('late')), `Review lists what the filter hides (${reviewed.slice(0, 3).join(', ')})`)
  await page.evaluate((id) => window.lab.cancel(id), liveId)

  console.log('the menus of the workflow editor (L-81)')
  await go(page, '#/workflows/new')
  await page.getByRole('button', { name: 'Add step', exact: true }).first().click()
  await sleep(200)
  const first = await page.evaluate(() => document.activeElement?.textContent)
  await page.keyboard.press('ArrowDown')
  const second = await page.evaluate(() => document.activeElement?.textContent)
  check(first && second && first !== second && (await page.evaluate(() => document.activeElement?.classList.contains('wf-menu__item'))), 'the arrow keys move between the steps of Add step')
  await page.keyboard.press('End')
  await page.keyboard.press('Tab')
  await sleep(200)
  check((await page.locator('.wf-menu').count()) === 0, 'Tab out of the menu closes it')

  assertClean(page, 'findings list')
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
