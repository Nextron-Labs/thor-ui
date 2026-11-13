'use strict'
// SIMULATED scanner (not THOR): writes a THOR-like JSON log, and, when started with --command-pipe, plays THOR's side of the command
// channel (see fake-command-server.cjs). Every argument and every command it receives is recorded in the output directory so the
// tests can check what the application asked for. Environment: FAKE_MS (how long the "scan" takes), FAKE_COMMAND_DELAY (ms until it
// dials the command pipe, as THOR does after initializing), FAKE_NO_COMMAND (behave like a build that does not know --command-pipe),
// FAKE_FINDINGS (JSON: "THOR assessment" records that the scan reports one after the other, FAKE_FINDING_MS apart, 250 by default;
// FAKE_FINDINGS_FILE names a file with that JSON instead, for lists longer than Linux takes in one environment variable, 128 KB),
// FAKE_TASKS (JSON: stacks of tasks that Status reports as the workers' work; CancelTask flags a task and what depends on it, and
// THOR drops the stack a moment later. A task with `element: null` is one of THOR's own, like "Walking files under /ev": the command
// channel sends `null` for it and only the progress stream has its words, which are the task's `text`). FAKE_BAD_FLAGS (comma separated)
// are flags it does not know and FAKE_BAD_ARGS (comma separated) are arguments that belong to no flag: like THOR it reads all its flags
// before it acts on any (so `--version <flags>` refuses them too), prints its flag list, then "Usage Error" with the problem, and exits 1.
const fs = require('node:fs')
const path = require('node:path')
const { startFakeThorCommand, startFakeThorServer } = require('./fake-command-server.cjs')

const args = process.argv.slice(2)
// The license check runs in a folder of its own (thorlab-probe-*) and ends at once, whatever FAKE_MS says about the scan.
if (args.some((a) => a.includes('thorlab-probe-'))) process.env.FAKE_MS = '50'
// FAKE_CALLS: a file that gets one line per start, with the arguments (tests count how often THOR was asked).
if (process.env.FAKE_CALLS) require('node:fs').appendFileSync(process.env.FAKE_CALLS, args.join(' ') + '\n')
const has = (f) => args.includes(f)
const val = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined)

const list = (name) => (process.env[name] ?? '').split(',').filter(Boolean)
const badFlag = list('FAKE_BAD_FLAGS').find((f) => args.some((a) => a === f || a.startsWith(`${f}=`)))
const badArg = list('FAKE_BAD_ARGS').find((a) => has(a))
if (badFlag || badArg) {
  console.log('> Scan Options ----------------------------------------------------------------')
  console.log(' -p, --path <path1,path2,...>                  Specify a file or directory to scan.')
  if (badFlag) {
    console.log('> Usage Error -----------------------------------------------------------------')
    console.log('Thor could not parse the command line flags and arguments provided.')
    console.log(`Got: "./thor-macosx ${args.join(' ')}"`)
    console.log(`Problem: unknown flag: ${badFlag}`)
  } else {
    console.log(`Positional arguments specified, but THOR only uses flags: [${badArg}]`)
  }
  process.exit(1)
}

if (has('--version')) {
  if (has('--progress-output') && process.env.FAKE_NO_PROGRESS) {
    console.log('Usage Error: unknown flag --progress-output')
    process.exit(1)
  }
  if (has('--command-pipe') && process.env.FAKE_NO_COMMAND) {
    console.log('Usage Error: unknown flag --command-pipe')
    process.exit(1)
  }
  console.log('THOR 11.0.0-fake')
  process.exit(0)
}

const json = val('--json')
const out = val('--output-directory')
const pipe = val('--command-pipe')
fs.writeFileSync(path.join(out, 'args.json'), JSON.stringify(args))
const log = (level, module, message, fields) => fs.appendFileSync(json, JSON.stringify({ type: 'THOR message', meta: { level, module, time: new Date().toISOString() }, message, ...(fields ? { fields } : {}) }) + '\n')
log('Info', 'Init', 'start')

// Findings that arrive while the scan runs, as THOR reports them: one line of the log each.
if (process.env.FAKE_FINDINGS || process.env.FAKE_FINDINGS_FILE) {
  const findings = JSON.parse(process.env.FAKE_FINDINGS_FILE ? fs.readFileSync(process.env.FAKE_FINDINGS_FILE, 'utf8') : process.env.FAKE_FINDINGS)
  let next = 0
  const timer = setInterval(() => {
    if (next >= findings.length) return clearInterval(timer)
    fs.appendFileSync(json, JSON.stringify(findings[next++]) + '\n')
  }, Number(process.env.FAKE_FINDING_MS ?? 250))
}

let stacks = process.env.FAKE_TASKS ? JSON.parse(process.env.FAKE_TASKS) : []
const find = (id) => stacks.findIndex((s) => s.some((t) => t.id === id))
if (pipe && process.env.FAKE_PIPE_ERROR) {
  // What THOR logs when it cannot set the channel up (for example a version of it the application does not speak); it never serves.
  log('Error', 'CommandListener', 'Failed to initialize command pipe')
} else if (pipe) {
  // The first version of the channel gets key and certificate and dials; the second gets only the client certificate and listens.
  const startCommand = process.env.ENVPASS_CLIENT_CERT ? startFakeThorServer : startFakeThorCommand
  startCommand({
    socketPath: pipe,
    env: process.env,
    delayMs: Number(process.env.FAKE_COMMAND_DELAY ?? 150),
    status: () => ({ modules: ['Filescan'], currentModule: 'Filescan', moduleStart: 1791816456, moduleProgress: 0.2, workerTasks: stacks }),
    knownTask: (id) => find(id) >= 0,
    onCall: (call) => {
      fs.appendFileSync(path.join(out, 'calls.log'), JSON.stringify(call) + '\n')
      if (call.method === 'CancelTask' && find(call.id) >= 0) {
        const stack = stacks[find(call.id)]
        for (const t of stack.slice(stack.findIndex((x) => x.id === call.id))) t.canceled = true // the task and what depends on it
        setTimeout(() => (stacks = stacks.filter((s) => s !== stack)), 400) // THOR drops it as soon as the work has stopped
      }
      if (call.method === 'Stop') {
        log('Info', 'CommandListener', 'Stop requested via command pipe')
        log('Info', 'Filescan', 'Stored current position for resume. Use --resume in addition to the current command line options to resume later.')
        setTimeout(() => process.exit(1), 30)
      }
    }
  })
}

// THOR's progress stream (--progress-output): a JSON record about once a second, each followed by a blank line. A worker is its stack:
// the element, then "<element> (<step>)", then the entry inside it, and so on. Tasks about the same element come in pairs.
const progressFile = val('--progress-output')
if (progressFile) {
  const line = (s, i) => {
    const t = s[i]
    if (!t.element) return t.text ?? '' // a task of THOR's own is written as its action
    return i > 0 && s[i - 1].element?.path === t.element.path ? `${t.element.path} (${process.env.FAKE_STEP ?? 'scan with file YARA rules'})` : t.element.path
  }
  const write = () => {
    const workers = stacks.map((s) => ({
      Element: line(s, 0),
      Start: s[0].start,
      StackTrace: s.map((t, i) => ({ Element: line(s, i), Start: t.start }))
    }))
    fs.appendFileSync(progressFile, JSON.stringify({ CurrentModuleIndex: 1, TotalModuleCount: 1, CurrentModuleName: 'Filescan', ModuleStart: 1791816456, ModuleProgressTotal: 1000, ModuleProgressCurrent: 100, WorkerTasks: workers, RecentCpuWaitPercentage: 0 }) + '\n\n')
  }
  write()
  setInterval(write, 1000)
}

process.on('SIGINT', () => {
  log('Error', 'SignalHandler', 'Non-interactive mode, exiting.')
  process.exit(1)
})
setTimeout(() => {
  // What THOR logs when the file scan is over: how many elements it looked at (FAKE_SCANNED).
  if (process.env.FAKE_SCANNED !== undefined) log('Info', 'Filescan', 'Finished module', { scanned_elements: Number(process.env.FAKE_SCANNED) })
  // FAKE_HTML=1: the HTML report THOR writes at the end (--html), so that report steps have something to publish.
  if (process.env.FAKE_HTML === '1' && val('--html')) fs.writeFileSync(val('--html'), '<html><body>SIMULATED THOR report</body></html>\n')
  log('Info', 'Report', 'Thor Scan finished')
  process.exit(Number(process.env.FAKE_EXIT ?? 0))
}, Number(process.env.FAKE_MS ?? 1500))
