// A simple stand-in for THOR (no command channel), for tests/runner.test.ts; it runs wherever node runs. It answers --version only when it
// knows every flag it is given, the way THOR rejects unknown flags: --command-pipe never, --progress-output only with FAKE_PROGRESS. A scan
// writes a few records to --json (one Notice in two writes, as a record split across reads) and progress records to --progress-output.
// Environment: FAKE_LOCK (refuse as "THOR already running"), FAKE_TICKS (progress steps, 3), FAKE_HOLD (leave a helper that keeps the output
// open for 6 s), FAKE_SCANNED (scanned_elements in "Finished module"), FAKE_NOFINISH (no completion message), FAKE_EXIT (exit code).
const fs = require('node:fs')
const { spawn } = require('node:child_process')

const args = process.argv.slice(2)
const has = (f) => args.includes(f)
const value = (f) => (args.indexOf(f) >= 0 ? args[args.indexOf(f) + 1] : undefined)

if (has('--version')) {
  if (has('--command-pipe') || (has('--progress-output') && !process.env.FAKE_PROGRESS)) {
    console.log('Usage Error')
    process.exit(1)
  }
  console.log('THOR 11.0.0-fake')
  process.exit(0)
}

const json = value('--json')
const host = value('--overwrite-hostname') ?? ''
const progress = value('--progress-output')
const append = (line) => fs.appendFileSync(json, line)
const record = (o) => append(JSON.stringify(o) + '\n')
const prog = (o) => progress && fs.appendFileSync(progress, JSON.stringify(o) + '\n\n')

if (process.env.FAKE_LOCK) {
  fs.writeFileSync(json, JSON.stringify({ type: 'THOR message', meta: { level: 'Error', module: 'Init', time: 't' }, message: 'THOR already running' }) + '\n')
  process.exit(1)
}
process.on('SIGINT', () => {
  record({ type: 'THOR message', meta: { level: 'Error', module: 'SignalHandler', time: 't' }, message: 'Non-interactive mode, exiting.' })
  process.exit(1)
})

prog({ CurrentModuleIndex: 0, TotalModuleCount: 0, CurrentModuleName: 'Initializing', ModuleStart: 1791816424, ModuleProgressTotal: 0, ModuleProgressCurrent: 0, WorkerTasks: [], RecentCpuWaitPercentage: 0.0 })
fs.writeFileSync(json, JSON.stringify({ type: 'THOR message', meta: { level: 'Info', module: 'Init', time: 't' }, message: 'start' }) + '\n')
record({ type: 'THOR message', meta: { level: 'Warning', module: 'Filescan', time: 't' }, message: 'Could not read file' })
record({ type: 'THOR assessment', meta: { level: 'Alert', module: 'Filescan', time: 't', hostname: host }, message: 'm', score: 90, subject: { path: '/a' }, reasons: [{ signature: { rule_name: 'R1' } }, { signature: { rule_name: 'R2' } }], reason_count: 2 })
prog({ CurrentModuleIndex: 1, TotalModuleCount: 1, CurrentModuleName: 'Filescan', ModuleStart: 1791816430, ModuleProgressTotal: 10, ModuleProgressCurrent: 0, WorkerTasks: [{ Element: '/ev/big.zip', Start: 1791816430, StackTrace: [{ Element: '/ev/big.zip', Start: 1791816430 }, { Element: '/ev/big.zip (parse ZIP archive)', Start: 1791816431 }] }], RecentCpuWaitPercentage: 0.0 })

// Each step waits 0.2 s, then reports; the scan ends right after the last report.
const ticks = Number(process.env.FAKE_TICKS ?? 3)
let i = 0
const tick = () => {
  i++
  prog({ CurrentModuleIndex: 1, TotalModuleCount: 1, CurrentModuleName: 'Filescan', ModuleStart: 1791816430, ModuleProgressTotal: 10, ModuleProgressCurrent: Math.min(i, 8), WorkerTasks: [], RecentCpuWaitPercentage: 0.0 })
  if (i >= ticks) finish()
  else setTimeout(tick, 200)
}
if (ticks > 0) setTimeout(tick, 200)
else finish()

function finish() {
  append('{"type":"THOR assessment","meta":{"level":"Notice","module":"Filescan","time":"t"},"message":"n"')
  append('}\n')
  // A helper that keeps THOR's output open after THOR itself has exited.
  if (process.env.FAKE_HOLD) spawn(process.execPath, ['-e', 'setTimeout(() => {}, 6000)'], { stdio: ['ignore', 'inherit', 'inherit'] }).unref()
  if (process.env.FAKE_SCANNED) record({ type: 'THOR message', meta: { level: 'Info', module: 'Filescan', time: 't' }, message: 'Finished module', fields: { scanned_elements: Number(process.env.FAKE_SCANNED) } })
  if (!process.env.FAKE_NOFINISH) record({ type: 'THOR message', meta: { level: 'Info', module: 'Report', time: 't' }, message: 'Thor Scan finished' })
  process.exit(Number(process.env.FAKE_EXIT ?? 0))
}
