import crypto from 'node:crypto'
import path from 'node:path'
import { checkFlagsText, takeFileSizeLimit, thorSaid } from '../shared/customFlags'
import { excludeIssues } from '../shared/excludes'
import { rewritesHostname } from '../shared/mode'
import { parseRoot } from '../shared/scanForm'
import { clampThreads } from '../shared/resources'
import { parseSize } from '../shared/sizelimit'
import type { RunConfig, ScanDraft, ScanOrigin, Settings, SourceHealth, ValidationIssue } from '../shared/types'
import { resolveReal } from './paths'
import { inferTargetOs, validateScope } from './pathmap'
import { sourceAvailable, sourceProbe } from './sourceHealth'
import { checkCustomFlags, licenseProbe } from './thor'
import { literalEnv } from './thorEnv'
import { cpuCores } from './usage'
import { utilRunning } from './util'

export interface PreparedScan {
  config: RunConfig
  /** What keeps the scan from starting; empty when it can start. */
  issues: ValidationIssue[]
  /** The scan cannot start yet for a reason that passes by itself (thor-util at work, the license check busy). */
  wait?: string
}

/**
 * Checks a scan before it is created and builds its configuration: the sources must be there, the results must not land in the evidence,
 * exclusions must leave something to scan, THOR must accept the custom flags, and the license must cover what is asked for. The New scan
 * form and workflow scan steps both go through here, so a workflow scan is held to the same rules as any other.
 */
/** A line break in a path, a pattern or a host name: THOR's lists and its command line would cut the value there (audit L-16). */
const BREAK = /[\r\n]/

/**
 * `checkSource`: how an evidence directory is looked at. While the New scan form is being typed in, the answer of a few seconds ago is good
 * enough (see scan:validate): each look starts a process, and the form asks again 250 ms after every key (audit L-42). Start looks again.
 */
export async function prepareScan(draft: ScanDraft, settings: Settings, opts: { origin?: ScanOrigin; checkSource?: (path: string) => Promise<SourceHealth> } = {}): Promise<PreparedScan> {
  // THOR's :NOWALK suffix (only the files directly in a directory) is kept apart from the path, which the checks below look at.
  const roots = draft.roots.map(parseRoot)
  const id = crypto.randomBytes(4).toString('hex')
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const safeHost = draft.sourceHostname.replace(/[^\w.-]+/g, '_').slice(0, 40) || 'evidence'
  const outputDir = path.join(settings.resultsDir, `${safeHost}_${stamp}_${id}`)
  const check = opts.checkSource ?? ((p: string) => sourceProbe.check(p))
  const sources = await Promise.all(roots.map((r) => check(r.path)))
  const issues = validateScope({
    roots,
    mappings: draft.mappings,
    outputDir,
    sourceHostname: draft.sourceHostname,
    realRoots: sources.map((s) => s.identity?.realPath ?? s.path),
    realOutputDir: path.join(resolveReal(settings.resultsDir), path.basename(outputDir))
  })
  sources.forEach((source, index) => {
    if (!sourceAvailable(source)) issues.push({ field: 'roots', index, message: `Source unavailable: ${source.path}. ${source.detail ?? ''}` })
  })
  roots.forEach((r, index) => {
    if (BREAK.test(r.path)) issues.push({ field: 'roots', index, message: 'This path contains a line break. THOR would cut it there; enter the path on one line.' })
  })
  draft.mappings.forEach((m, index) => {
    if (BREAK.test(m.current) || BREAK.test(m.original)) issues.push({ field: 'mappings', index, message: 'This location contains a line break. THOR would cut it there; enter it on one line.' })
  })
  draft.excludePaths.forEach((p, index) => {
    if (BREAK.test(p)) issues.push({ field: 'excludes', index, message: 'This pattern contains a line break; THOR would read it as two.' })
  })
  if (BREAK.test(draft.sourceHostname)) issues.push({ field: 'sourceHostname', message: 'The host name contains a line break. Enter it on one line.' })
  // THOR expands $NAME (on Windows %NAME%) in these values. THOR UI keeps them as they are where it can (thorEnv.ts); this is where it cannot.
  const kept = (value: string) => literalEnv([value], process.env).refused[0]
  roots.forEach((r, index) => {
    const no = kept(r.path)
    if (no) issues.push({ field: 'roots', index, message: `THOR would not scan ${r.path}: it ${no.why}. Scan the folder above it instead.` })
  })
  const resultsNo = kept(outputDir)
  if (resultsNo) issues.push({ field: 'outputDir', message: `THOR would not write to ${settings.resultsDir}: it ${resultsNo.why}. Choose another results folder in Settings.` })
  // An exclusion that matches the evidence directory itself leaves THOR nothing to scan, and it says nothing about that.
  issues.push(...excludeIssues(draft.excludePaths, sources.map((s) => ({ path: s.path, real: s.identity?.realPath ?? s.path }))))
  // The custom flags (Settings → Advanced): THOR UI refuses the ones it sets itself, and THOR, which reads all its flags before it acts on
  // any, says whether it understands the rest. One flag it refuses would fail every scan, so that is found here and not in a failed run.
  const flags = checkFlagsText(settings.customFlags ?? '')
  for (const message of flags.problems) issues.push({ field: 'customFlags', message: `Custom flags in Settings: ${message}` })
  if (!flags.problems.length && flags.args.length && settings.thorDir && !utilRunning()) {
    const check = await checkCustomFlags(settings.thorDir, flags.args)
    if (check.status === 'rejected') issues.push({ field: 'customFlags', message: `THOR does not accept the custom flags in Settings → Advanced. ${thorSaid(check.message ?? '')}${check.hint ? ` ${check.hint}` : ''}` })
  }
  // The file size limit of this scan: a size THOR reads (200MB, 1GB, a number of bytes; 0 for none), and THOR has to accept it. Anything else
  // reached THOR as it was typed and failed the scan only when it started, maybe hours later from the queue (audit M-26).
  const sizeLimit = draft.fileSizeLimit?.trim()
  if (sizeLimit) {
    const bytes = parseSize(sizeLimit)
    if (bytes === undefined || bytes < 0) {
      issues.push({ field: 'fileSizeLimit', message: `“${sizeLimit}” is not a size THOR UI can read. Enter a size such as 200MB, 1GB or a number of bytes; 0 means no limit.` })
    } else if (settings.thorDir && !utilRunning()) {
      const said = await checkCustomFlags(settings.thorDir, ['--file-size-limit', sizeLimit])
      if (said.status === 'rejected') issues.push({ field: 'fileSizeLimit', message: `THOR does not accept the file size limit “${sizeLimit}”. ${thorSaid(said.message ?? '')}` })
    }
  }
  // A thread count chosen for this scan is used as given; without one, the scan gets the CPU budget. More threads than cores can
  // help on slow storage, so this only guards against nonsense.
  const manual = draft.threads
  if (manual !== undefined && !(Number.isInteger(manual) && manual >= 1 && manual <= 256)) {
    issues.push({ field: 'threads', message: 'Use a whole number from 1 to 256, or leave it empty to use the CPU budget' })
  }
  // What the license covers decides how THOR is started. The answer is cached, so only the first scan after a new license waits for it.
  // While thor-util replaces the program and the signatures THOR is not started at all.
  const updating = utilRunning()
  const license = settings.thorDir && !updating ? await licenseProbe(settings.thorDir) : undefined
  const caps = license?.capabilities
  const mode = license?.scanMode
  // Both of these pass by themselves: a workflow waits for them instead of failing its scan step.
  const wait = updating ? 'thor-util is updating THOR.' : license?.busy ? 'Another THOR scan is running, so the license cannot be checked right now.' : undefined
  if (updating) {
    issues.push({ field: 'license', message: 'thor-util is updating THOR. Start the scan when it has finished.' })
  } else if (!license || license.busy) {
    issues.push({ field: 'license', message: license?.busy ? 'Another THOR scan is running, so the license cannot be checked right now. Try again when it has finished.' : 'Choose the THOR folder in Settings first.' })
  } else if (!license.usable || !mode || !caps) {
    // THOR can fail for a reason that is not the license (a broken installation): then its own words say what, not "import a license".
    const [first, ...more] = license.problems ?? []
    issues.push({
      field: 'license',
      message: first
        ? `THOR could not complete its license check. It reported “${first}”${more.length ? ` and ${more.length} more` : ''}. See Settings.`
        : 'THOR has no usable license on this computer. Import one in Settings.'
    })
  } else if (draft.mappings.length > 0 && !caps.pathRemap) {
    issues.push({ field: 'mappings', message: `Original locations need a Forensic Lab license. ${caps.reasons.pathRemap ?? ''}`.trim() })
  }
  // A file size limit among the custom flags is the limit of the scan, so the record and the Configuration tab show what THOR is given; the
  // one typed on the New scan page, for this scan alone, wins over it.
  const custom = flags.args.length && !flags.problems.length ? takeFileSizeLimit(flags.args) : { args: [] as string[], limit: undefined }
  const config: RunConfig = {
    id,
    mode,
    rewriteHostname: caps?.hostname,
    evidenceLabel: draft.sourceHostname,
    sourceHostname: draft.sourceHostname.trim(),
    roots,
    sourceBaseline: sources,
    mappings: draft.mappings,
    targetOs: draft.targetOs === 'auto' ? inferTargetOs(draft.mappings) : draft.targetOs,
    threads: manual === undefined ? clampThreads(settings.threadBudget, cpuCores()) : Math.max(1, Math.floor(manual) || 1),
    threadsAuto: manual === undefined,
    fileSizeLimit: draft.fileSizeLimit || custom.limit || undefined,
    excludePaths: draft.excludePaths.filter(Boolean),
    // Kept with the scan, split into arguments: a scan that waits in the queue still starts with what was set when it was created.
    customFlags: custom.args.length ? custom.args : undefined,
    // The audit trail is part of some editions only (THOR Lite has none).
    auditTrail: (draft.auditTrail ?? settings.auditTrail) && caps?.auditTrail !== false,
    outputDir,
    createdAt: new Date().toISOString(),
    ...(opts.origin ? { origin: opts.origin } : {})
  }
  // The host name only reaches THOR when it is told to write it into the results (lab mode, or a license that allows it).
  const hostNo = rewritesHostname(config) && kept(config.sourceHostname)
  if (hostNo) issues.push({ field: 'sourceHostname', message: `THOR would not use the host name “${config.sourceHostname}”: it ${hostNo.why}. Choose another host name.` })
  return { config, issues, ...(wait ? { wait } : {}) }
}
