// docs/screenshots/03-finding-reasons.png: the Findings list of a real scan with the Reasons tab of one finding open.
// Needs the results folder of a finished real scan (REAL_RUN, copied into an isolated sandbox, never touched). The scan used for the
// published image: THOR 11 (Lab) over C:\thor-test (the THOR test samples) of a mounted Windows image (path mapping /mnt/image -> C:\).
//   REAL_RUN=<results folder> [FIND=suspicious_script.ps1] [NTH=0] [OUT=<png>] node scripts/capture-reasons.mjs
import path from 'node:path'
import { closeApp, go, launch, makeSandbox, root, setSize, sleep } from './e2e-lib.mjs'

const find = process.env.FIND ?? 'suspicious_script.ps1'
const nth = Number(process.env.NTH ?? 0)
const out = process.env.OUT ?? path.join(root, 'docs', 'screenshots', '03-finding-reasons.png')
const sb = makeSandbox()
const { app, page } = await launch(sb)
try {
  await setSize(app, 1366, 768)
  await page.waitForSelector('table tbody tr')
  const id = await page.evaluate(() => document.querySelector('table tbody tr a.cell-name').getAttribute('href').split('/').pop())
  await go(page, `#/scans/${id}`)
  await page.waitForSelector('.frow')
  const rows = page.locator('.frow')
  const texts = await rows.allInnerTexts()
  texts.slice(0, 12).forEach((t, i) => console.log(i, t.replace(/\s+/g, ' ').slice(0, 140)))
  const row = rows.filter({ hasText: find }).nth(nth)
  // The list only renders the rows near the viewport: scroll down until the wanted one exists.
  for (let i = 0; i < 40 && !(await row.count()); i++) {
    await rows.last().scrollIntoViewIfNeeded()
    await sleep(150)
  }
  await row.locator('.reasoncount').click()
  await page.waitForSelector('.reason')
  await sleep(500)
  // The drawer narrows the list; keep the selected row in view, away from the edge when there is room.
  await row.evaluate((el) => {
    el.scrollIntoView({ block: 'center', behavior: 'instant' })
    // Snap to whole rows so no half row is cut off under the column headings.
    let box = el.parentElement
    while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement
    const head = box && [...box.querySelectorAll('*')].find((e) => getComputedStyle(e).position === 'sticky')
    const headBottom = head ? head.getBoundingClientRect().bottom : box?.getBoundingClientRect().top
    const first = box && [...box.querySelectorAll('.frow')].find((r) => r.getBoundingClientRect().bottom > headBottom + 1)
    if (first) box.scrollBy({ top: first.getBoundingClientRect().top - headBottom, behavior: 'instant' })
  })
  await sleep(500)
  await page.screenshot({ path: out })
  console.log('wrote', out)
} finally {
  await closeApp(app, page)
}
