// Evidence text as it is stored (audit M-03, L-87): a file named invoice + RLO + fdp.exe is listed with the mark ⟨RLO⟩, not as
// "invoiceexe.pdf"; zero-width and control characters are marks too; the search finds what is shown; the details, the raw record and the
// handover show the marks; a long path in another script is shortened to the space it has, by its real width. A finished scan in a
// sandbox; no THOR is started.
import fs from 'node:fs'
import path from 'node:path'
import { assertClean, closeApp, go, launch, makeSandbox, setSize, showOnVirtualDisplay, sleep, standInThorFolder } from './e2e-lib.mjs'
import { writeFixtureRun } from './triage-fixture.mjs'

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`)
  console.log(`  ok  ${what}`)
}
// The characters are built from their codes, so that none of them sits in this file.
const ch = (cp) => String.fromCodePoint(cp)
const mark = (s) => `${ch(0x27e8)}${s}${ch(0x27e9)}`
const RAW_HIDDEN = new RegExp('[' + [[0x00, 0x08], [0x0b, 0x0c], [0x0e, 0x1f], [0x7f, 0x9f], [0x200b, 0x200f], [0x202a, 0x202e], [0x2066, 0x2069]].map(([a, b]) => `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`).join('') + ']', 'u')

const disguised = `invoice${ch(0x202e)}fdp.exe`
const cjkDir = 'C:\\Users\\bob\\文档\\非常长的项目文件夹名称用于测试路径缩短\\季度财务报告和审计材料\\第二阶段的补充文件夹'
const records = [
  { file: `C:\\Users\\bob\\Downloads\\${disguised}`, rule: 'SUSP_RLO_Filename', matched: `PK${ch(3)}${ch(4)}` },
  { file: `C:\\Users\\bob\\Documents\\report${ch(0x200b)}.pdf`, rule: 'SUSP_Hidden_Char', matched: `e${ch(0)}v${ch(0)}i${ch(0)}l` },
  { file: `${cjkDir}\\报告.exe`, rule: 'SUSP_Long_Path', matched: 'x' },
  { file: 'C:\\Users\\bob\\Рабочий стол\\очень длинное имя папки для проверки\\ещё одна папка\\отчёт.exe', rule: 'SUSP_Cyrillic', matched: 'y' }
].map((r, n) => ({
  type: 'THOR assessment',
  meta: { time: `2026-10-12T13:49:0${n}.000000+02:00`, level: 'Alert', module: 'Filescan', scan_id: 'S-evidence', hostname: 'WKS-EVIDENCE' },
  message: 'Malicious file found',
  score: 90 - n,
  subject: { type: 'file', path: r.file, exists: 'yes', extension: 'exe' },
  reasons: [{ type: 'reason', summary: `Rule ${r.rule}`, signature: { score: 90 - n, rule_name: r.rule, kind: 'YARA Rule' }, matched: [{ field: '/content', offset: 0, data: { data: r.matched, encoding: 'plain' } }] }],
  reason_count: 1,
  log_version: 'v3.0.0'
}))

const sb = makeSandbox({ seedRealRun: false, settings: { thorDir: '' } })
// A THOR folder with a license keeps the first-run setup away; nothing is scanned.
const thorDir = standInThorFolder(path.join(sb.base, 'simthor'))
fs.writeFileSync(path.join(sb.user, 'settings.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(sb.user, 'settings.json'), 'utf8')), thorDir }))
const run = writeFixtureRun(sb.results, { name: 'WKS-EVIDENCE', id: 'ev12cd34', findings: records })
const rows = (page) => page.locator('.frow:not(.frow--loading)')
const names = async (page) => (await rows(page).locator('.l1.name').allInnerTexts()).map((t) => t.trim())
const search = async (page, text) => {
  await page.fill('input[aria-label="Search findings"]', text)
  await sleep(700)
  return names(page)
}

let ok = false
const { app, page } = await launch(sb)
try {
  await showOnVirtualDisplay(app, page) // paths are fitted to the width the page lays them out in
  await setSize(app, 1280, 860)
  await go(page, `#/scans/${run.id}`)
  await page.waitForSelector('.frow:not(.frow--loading)')
  await sleep(500)

  console.log('the list')
  const listed = await names(page)
  check(listed.includes(`invoice${mark('RLO')}fdp.exe`), `the disguised file is listed with its mark (${listed[0]})`)
  check(listed.includes(`report${mark('ZWSP')}.pdf`), 'a zero-width space is a mark')
  const text = await page.evaluate(() => document.querySelector('main').textContent)
  check(!RAW_HIDDEN.test(text), 'no hidden character is on the page raw')
  check((await page.locator('.frow .flag--hidch').count()) === 2, 'the two rows with hidden characters carry the mark before their name')
  const tip = await page.locator('.frow .flag--hidch').first().getAttribute('title')
  check(/reading direction/.test(tip), 'the mark of the disguised file says that its reading direction is changed')

  console.log('paths in other scripts fit their space')
  const fits = await page.evaluate(() =>
    [...document.querySelectorAll('.frow .l2--path .mt')].map((el) => {
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.font = getComputedStyle(el).font
      return { text: el.textContent, fits: el.scrollWidth <= el.clientWidth + 1, title: el.getAttribute('title'), width: el.clientWidth, drawn: el.scrollWidth, canvas: Math.round(ctx.measureText(el.getAttribute('title')).width), font: ctx.font }
    })
  )
  // Whether a path needs shortening depends on how wide this system draws it: without a font for CJK (a Linux CI runner) the CJK
  // characters are drawn narrow and the path fits whole. What must hold everywhere: a path wider than its cell is shortened in the middle
  // and keeps its end, and no path is wider than its cell.
  const tooWide = fits.filter((f) => f.canvas > f.width)
  check(tooWide.length > 0, `at least one path is wider than its cell here (${tooWide.map((f) => f.title.split('\\').pop()).join(', ')})`)
  const cut = tooWide.filter((f) => f.text.includes('…') && f.text.endsWith(f.title.split('\\').pop()))
  if (cut.length !== tooWide.length) console.log(`  (what was measured: ${JSON.stringify(fits)})`)
  check(cut.length === tooWide.length, `each of them is shortened in the middle and keeps its end (${tooWide.map((f) => f.text).join(' | ')})`)
  const cjk = fits.find((f) => f.title === cjkDir) // the second line of a row is the folder
  check(cjk && (cjk.text.includes('…') ? cjk.text.endsWith('第二阶段的补充文件夹') : cjk.canvas <= cjk.width), `the CJK path is shortened by its drawn width, or fits whole (${cjk?.text})`)
  check(fits.every((f) => f.fits), `no path is wider than its cell (${fits.filter((f) => !f.fits).map((f) => f.text).join(' | ')})`)
  await setSize(app, 1000, 860)
  await sleep(400)
  const narrow = await page.evaluate(() => [...document.querySelectorAll('.frow .l2--path .mt')].every((el) => el.scrollWidth <= el.clientWidth + 1))
  check(narrow, 'nor in a narrower window')
  await setSize(app, 1280, 860)
  // Text drawn wider than the canvas measures it (here: letter spacing, which the canvas does not know; on a system without a font for
  // a script, boxes) is shortened further until it fits.
  await go(page, '#/scans')
  await page.addStyleTag({ content: '.frow .l2--path .mt { letter-spacing: 4px }' })
  await go(page, `#/scans/${run.id}`)
  await page.waitForSelector('.frow:not(.frow--loading)')
  await sleep(400)
  const spaced = await page.evaluate(() => [...document.querySelectorAll('.frow .l2--path .mt')].map((el) => ({ fits: el.scrollWidth <= el.clientWidth + 1, text: el.textContent })))
  check(spaced.every((f) => f.fits) && spaced.some((f) => f.text.includes('…')), `text drawn wider than measured is shortened until it fits (${spaced.filter((f) => !f.fits).map((f) => f.text).join(' | ')})`)

  console.log('the search finds what is shown')
  check((await search(page, 'exe.pdf')).length === 0, 'searching "exe.pdf" (the disguise) finds nothing')
  check((await search(page, 'fdp.exe')).length === 1, 'searching "fdp.exe" (the stored text) finds the file')
  check((await search(page, mark('RLO'))).length === 1, 'searching the mark finds the file')
  check((await search(page, '')).length === 4, 'all four are back')

  console.log('the details')
  await rows(page).first().click()
  await page.waitForSelector('.dpanel__title')
  await sleep(300)
  const title = (await page.locator('.dpanel__title').innerText()).trim()
  check(title === `invoice${mark('RLO')}fdp.exe`, `the title shows the mark (${title})`)
  check(/reading direction/.test(await page.locator('.dpanel__head').innerText()), 'the details say that the name holds a character that changes the reading direction')
  const panel = await page.evaluate(() => document.querySelector('.dpanel').textContent)
  check(!RAW_HIDDEN.test(panel), 'no hidden character is in the details raw')
  await page.getByRole('tab', { name: /Reasons/ }).click()
  await sleep(500)
  check((await page.locator('.matched code').first().innerText()).includes(`PK${mark('ETX')}${mark('EOT')}`), 'the matched bytes show their control characters as marks')
  await page.getByRole('tab', { name: 'Raw JSON' }).click()
  await page.waitForSelector('pre.rawjson')
  const raw = await page.locator('pre.rawjson').innerText()
  check(raw.includes('invoice\\u202efdp.exe') && !RAW_HIDDEN.test(raw), 'the raw record has JSON escapes in place of the hidden characters')
  check(/JSON escapes/.test(await page.locator('.dpanel__body').innerText()), 'and says so')

  console.log('the handover')
  const seq = (await page.evaluate(() => window.lab.findings('ev12cd34', { offset: 0, limit: 10 }))).rows.find((r) => r.name.includes('fdp'))?.seq
  await page.evaluate(([id, seq]) => window.lab.setRelevant(id, seq, true), [run.id, seq])
  const out = path.join(sb.base, 'handover-ev.html')
  // The save dialog answers with a file in the sandbox.
  await app.evaluate(({ dialog }, out) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: out })
  }, out)
  const exported = await page.evaluate((id) => window.lab.exportHandover(id, 'html'), run.id)
  check(exported.ok && fs.existsSync(out), `the handover is exported (${exported.error ?? 'ok'})`)
  const html = fs.readFileSync(out, 'utf8')
  check(html.includes(`invoice${mark('RLO')}fdp.exe`) && !RAW_HIDDEN.test(html), 'the handover shows the mark and no hidden character')

  assertClean(page, 'evidence text')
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
