// One real THOR scan of a Windows user-profile folder inside a mounted image, run through the real app (isolated user data).
// Prints the results folder; the screenshot is taken from a copy of it by capture-reasons.mjs, so the scan runs only once.
//   SCAN_ROOTS=/mnt/image/thor-test SCAN_MOUNT=/mnt/image node scripts/scan-for-reasons.mjs
import os from 'node:os'
import { closeApp, launch, makeSandbox, runById, setSize, sleep, waitFor } from './e2e-lib.mjs'

if (!process.env.SCAN_ROOTS || !process.env.SCAN_MOUNT) {
  console.error('Name the evidence: SCAN_ROOTS=<folders, comma separated> SCAN_MOUNT=<where the image is mounted> node scripts/scan-for-reasons.mjs')
  process.exit(2)
}
const roots = process.env.SCAN_ROOTS.split(',')
const mount = process.env.SCAN_MOUNT
const cores = os.availableParallelism()
const sb = makeSandbox({ seedRealRun: false, settings: { threadBudget: Math.min(8, cores), maxConcurrent: 1 } })
console.log('sandbox', sb.base)
const { app, page } = await launch(sb)
try {
  await setSize(app, 1366, 768)
  const r = await page.evaluate(
    (d) => window.lab.start(d),
    { sourceHostname: 'WINWKS1', roots, mappings: [{ current: mount, original: 'C:\\' }], targetOs: 'auto', excludePaths: [], auditTrail: false }
  )
  const id = r.summary.config.id
  console.log('started', id)
  let last = ''
  await waitFor(
    async () => {
      const run = await runById(page, id)
      const line = `${run.state} ${run.progress?.percent ?? '-'}% alerts=${run.counts.Alert} warnings=${run.counts.Warning} notices=${run.counts.Notice}`
      if (line !== last) console.log(new Date().toISOString().slice(11, 19), line)
      last = line
      return ['Completed', 'Completed with issues', 'Failed', 'Cancelled', 'Interrupted'].includes(run.state)
    },
    { timeout: 40 * 60 * 1000, interval: 5000, label: 'scan to end' }
  )
  const run = await runById(page, id)
  console.log('done', run.state, JSON.stringify(run.counts), 'issues', run.issueCount, 'dir', run.config.outputDir)
  await sleep(500)
} finally {
  await closeApp(app, page)
}
