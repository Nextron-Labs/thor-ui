'use strict'
// SIMULATED scanner (not THOR) that only models how THOR checks its license against the flags it is started with, as observed on
// THOR Lite 11.0.0-rc.1 and a Forensic Lab license: a flag the license does not cover makes THOR log "License file found ... valid:
// false" with a reason, then "No valid license file found", and exit 1 within a moment. FAKE_LICENSE selects the license:
//   lab   (default) covers everything
//   lite  refuses --lab, --overwrite-hostname and --path-remap; the audit trail is not part of the edition
//   hostname  refuses only --lab and --path-remap (a made-up license that allows the host name rewrite)
//   none  refuses every start (an expired license)
//   missing  no license file at all: THOR only says that none is valid
//   busy  another THOR instance holds the scan lock
//   startup-error, error-finish, crash, unfinished, many-errors  THOR itself is broken, the license is not the reason
// Every start is appended to FAKE_CALLS_FILE (one JSON array of arguments per line), so tests can count how often THOR was asked.
// FAKE_DELAY_MS makes every start wait that long before it answers, so a check can still be running when the test does something else.
const fs = require('node:fs')

const args = process.argv.slice(2)
const has = (f) => args.includes(f)
const val = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined)

if (has('--version')) {
  console.log('THOR 11.0.0-fake')
  process.exit(0)
}
if (process.env.FAKE_CALLS_FILE) fs.appendFileSync(process.env.FAKE_CALLS_FILE, JSON.stringify(args) + '\n')
if (process.env.FAKE_DELAY_MS) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.FAKE_DELAY_MS))

const json = val('--json')
const log = (obj) => fs.appendFileSync(json, JSON.stringify(obj) + '\n')
const message = (level, module, text, fields) => log({ type: 'THOR message', meta: { level, module, time: new Date().toISOString() }, message: text, ...(fields ? { fields } : {}) })
const rejectLicense = (reason) => {
  message('Info', 'Init', 'License file found', { file: { path: 'fake.lic', owner: 'test', type: process.env.FAKE_LICENSE ?? 'lab', starts: '2026/01/01', expires: '2027/01/01', valid: false, reason } })
  message('Error', 'Init', 'No valid license file found', { hostname: 'test-host' })
  process.exit(1)
}

const license = process.env.FAKE_LICENSE ?? 'lab'
if (license === 'startup-error' || license === 'error-finish') {
  message('Error', 'Init', 'Signature database could not be opened')
  if (license === 'error-finish') message('Info', 'Report', 'Thor Scan finished')
  process.exit(license === 'error-finish' ? 0 : 3)
}
if (license === 'crash' || license === 'unfinished') {
  message('Info', 'Init', 'Starting up')
  if (license === 'crash') console.error('Scanner initialization crashed')
  process.exit(license === 'crash' ? 3 : 0)
}
if (license === 'missing') {
  message('Error', 'Init', 'No valid license file found', { hostname: 'test-host' })
  process.exit(1)
}
if (license === 'many-errors') {
  // As a THOR without its signatures: the same error once per component, then more of them.
  for (let i = 0; i < 14; i++) message('Error', 'Init', 'Feature scanner has no corresponding YARA rule')
  for (let i = 1; i <= 7; i++) message('Error', 'Init', `Component ${i} failed`)
  process.exit(1)
}
if (license === 'busy') {
  message('Error', 'Init', 'THOR already running', {})
  process.exit(1)
}
if (license === 'none') rejectLicense('The license has expired.')
const refuses = (flag, what) => {
  if (has(flag) && (license === 'lite' || (license === 'hostname' && flag !== '--overwrite-hostname'))) {
    rejectLicense(`The current license type doesn't allow ${what}. Only the Forensic Lab license supports this feature. Visit the online manual for more information.`)
  }
}
refuses('--lab', 'lab mode scans')
refuses('--overwrite-hostname', 'setting the hostname')
refuses('--path-remap', 'virtual mapping')

if (license === 'lite') message('Info', 'Init', 'Disabled components', { reason: 'Component is not available in THOR Lite', modules: ['DeepDive'], features: ['AuditTrail', 'Amcache'] })
message('Info', 'Report', 'Thor Scan finished')
process.exit(0)
