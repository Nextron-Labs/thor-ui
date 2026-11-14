import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Capabilities, LicenseCapabilities, LicenseInfo, PortalLookup, RunSummary, ScanMode, Settings, SetupPick, SetupResult, ThorInfo, UtilAction, UtilResult } from '../../shared/types'
import { offeredFeatures } from '../../shared/mode'
import { cleanError } from './hooks'
import { thorState, utilSummary } from './signatures'

export type LicenseStatus = 'unknown' | 'checking' | 'ok' | 'invalid' | 'unavailable'
export interface LicenseState {
  status: LicenseStatus
  /** Licenses THOR rejected, with its reason (THOR reports nothing for an accepted license). */
  rejected: LicenseInfo[]
  /** THOR could not be used and did not complain about the license (a broken installation, a crash): what it reported. */
  problems: string[]
}

/** thor-util at work in the THOR folder, kept here so it is still shown when the user comes back to Settings. */
export interface UtilState {
  busy?: UtilAction
  /** The last lines thor-util printed while it works. */
  lines: string[]
  result?: { tone: 'success' | 'warning' | 'error'; text: string; output: string }
}

/**
 * The Set up THOR dialog: not decided yet (before the first load), opened by the application at the first start (`auto`: not over
 * Settings, which has the same controls), opened by the person with "Set up THOR…" (`asked`: anywhere), or closed.
 */
export type SetupDialogState = 'unknown' | 'auto' | 'asked' | 'closed'

/** A license file chosen before a THOR folder (setup, step 2), waiting to be copied into the THOR folder chosen after it (audit L-49). */
export interface PendingLicense {
  file: string
  /** What happened when it was copied: shown in the license step. */
  result?: { tone: 'success' | 'error'; text: string }
}

export interface LabStore {
  loaded: boolean
  /** The drive of the results folder is low while scans write to it (audit L-31). */
  lowDisk?: { folder: string; free: number; limit: number }
  setupDialog: SetupDialogState
  setSetupDialog(s: SetupDialogState): void
  /** Opens the Set up THOR dialog (the "Set up THOR…" buttons, audit M-23). */
  openSetup(): void
  pendingLicense?: PendingLicense
  /** Remembers the license file chosen in setup; it is copied into the THOR folder as soon as one works. */
  setPendingLicense(file: string | undefined): void
  /** The first round of questions to the main process failed: why, for the error screen that offers to try again. */
  loadError?: string
  retryLoad(): void
  /** The scans and workflow runs of the results folder are still being read after the start, and how far that has got. */
  restoring: boolean
  restoreProgress?: { done: number; total: number }
  /** What was wrong with settings.json at the start; cleared by a successful save or by the person. */
  settingsProblem?: string
  dismissSettingsProblem(): void
  runs: RunSummary[]
  settings: Settings
  scanner: ThorInfo | null
  license: LicenseState
  capabilities: Capabilities
  saveSettings(s: Settings): Promise<void>
  /** Re-reads the run list from the main process. */
  reloadRuns(): Promise<void>
  refreshScanner(): Promise<ThorInfo>
  /** Checks the license once per session unless forced. */
  ensureLicense(force?: boolean): Promise<void>
  importLicense(): Promise<{ ok: boolean; cancelled?: boolean; error?: string }>
  /** Customer Portal: the license for this workstation, or the contracts one could be issued on. Rejects with a message for the user. */
  portalLookup(key: string): Promise<PortalLookup>
  /** Gets the license (and THOR itself when there is no working THOR folder), then checks both. Rejects with a message for the user. */
  /** `existing` is the license the lookup found, when that is the one being fetched (so the interface can say when it was issued). */
  portalInstall(key: string, pick: SetupPick, existing?: PortalLookup['license']): Promise<SetupResult>
  /** What the last download in this session fetched (for notes such as "the license was already issued"). */
  lastSetup: SetupResult | null
  /** Download the development release of the tech preview (the development channel) instead of the tech preview. Off by default. */
  developmentRelease: boolean
  setDevelopmentRelease(v: boolean): void
  /** Downloads THOR for a license file the user chose. Rejects with a message for the user. */
  downloadForLicense(file: string): Promise<SetupResult>
  util: UtilState
  /** thor-util update (the signatures) or upgrade (THOR and the signatures) in the THOR folder; the outcome is in `util.result`. */
  runUtil(action: UtilAction): Promise<void>
}

const EMPTY_SETTINGS: Settings = { thorDir: '', resultsDir: '', maxConcurrent: 2, threadBudget: 4, auditTrail: false }
const Ctx = createContext<LabStore | null>(null)

export const useLab = () => {
  const v = useContext(Ctx)
  if (!v) throw new Error('LabProvider missing')
  return v
}

/** What the license in the THOR folder covers, as the pages need it. Until THOR has been asked, everything is offered but what THOR Lite lacks (see offeredFeatures). */
export interface LicenseView {
  /** The mode new scans use; undefined while it is not known. */
  mode?: ScanMode
  caps?: LicenseCapabilities
  /** The folder holds THOR Lite. */
  lite: boolean
  /** The host name of the source system can be written into the results. */
  hostname: boolean
  /** The original locations of mounted evidence can be given. */
  pathRemap: boolean
  /** THOR writes an audit trail with this license. */
  auditTrail: boolean
  /** Scans run one after the other (everything but lab mode). */
  oneAtATime: boolean
}

export function useLicenseView(): LicenseView {
  const { scanner } = useLab()
  return { mode: scanner?.scanMode, caps: scanner?.capabilities, lite: !!scanner?.lite, ...offeredFeatures(scanner) }
}

export function LabProvider({ children }: { children: ReactNode }) {
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState<string>()
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [settingsProblem, setSettingsProblem] = useState<string>()
  const [restoring, setRestoring] = useState(true)
  const [restoreProgress, setRestoreProgress] = useState<{ done: number; total: number }>()
  // The end of the reading can come before the answer to the first question: then that answer's "still reading" is out of date.
  const restoredSeen = useRef(false)
  useEffect(() => {
    const offProgress = window.lab.onRestoreProgress(setRestoreProgress)
    const offDone = window.lab.onRestored(() => {
      restoredSeen.current = true
      setRestoring(false)
      void window.lab.runs().then(setRuns, () => undefined)
    })
    return () => {
      offProgress()
      offDone()
    }
  }, [])
  const [runs, setRuns] = useState<RunSummary[]>([])
  const [settings, setSettings] = useState<Settings>(EMPTY_SETTINGS)
  const [scanner, setScanner] = useState<ThorInfo | null>(null)
  const [license, setLicense] = useState<LicenseState>({ status: 'unknown', rejected: [], problems: [] })
  const [capabilities, setCapabilities] = useState<Capabilities>({ defaultThorDir: '', settingsFile: '', cpuCores: 1, appVersion: '', electron: '', platform: '' })
  const [developmentRelease, setDevelopmentRelease] = useState(false)
  const [lastSetup, setLastSetup] = useState<SetupResult | null>(null)
  const [util, setUtil] = useState<UtilState>({ lines: [] })
  const checking = useRef(false)
  // A forced check asked for while another runs: run once more afterwards, so its answer is about what is there now (audit L-67).
  const recheck = useRef(false)
  const [setupDialog, setSetupDialog] = useState<SetupDialogState>('unknown')
  const openSetup = useCallback(() => setSetupDialog('asked'), [])
  const [pendingLicense, setPending] = useState<PendingLicense>()
  const setPendingLicense = useCallback((file: string | undefined) => setPending(file ? { file } : undefined), [])
  // Counts the THOR folders that were saved: THOR is asked about the folder that is saved when the question is asked, so an answer
  // that arrives after another folder was saved is about the old one.
  const folderChanges = useRef(0)
  const ensureLicenseRef = useRef<(force?: boolean) => Promise<void>>(async () => undefined)

  const refreshScanner = useCallback(async () => {
    let info: ThorInfo
    try {
      info = await window.lab.thorInfo(false)
    } catch (e) {
      // The question itself failed (a settings value the main process could not use): that is what the page shows, not a blank window.
      info = { ok: false, error: cleanError(e), licenses: [], workstationHostname: '' }
    }
    setScanner(info)
    if (!info.ok) setLicense({ status: 'unavailable', rejected: [], problems: [] })
    return info
  }, [])

  const ensureLicense = useCallback(
    async (force = false) => {
      if (checking.current) {
        if (force) recheck.current = true
        return
      }
      if (!force && license.status !== 'unknown') return
      checking.current = true
      const asked = folderChanges.current
      let stale = false
      setLicense((l) => ({ ...l, status: 'checking' }))
      try {
        const info = await window.lab.thorInfo(true, force)
        if (asked !== folderChanges.current) {
          stale = true
        } else {
          setScanner(info)
          // licenseUsable is undefined when THOR could not be asked (another scan holds its lock): that is not a verdict on the license.
          setLicense({
            status: !info.ok ? 'unavailable' : info.licenseUsable === undefined ? 'unknown' : info.licenseUsable ? 'ok' : 'invalid',
            rejected: info.licenses.filter((l) => !l.valid),
            problems: info.checkProblems ?? []
          })
        }
      } catch (e) {
        // Without an answer the license stays "checking" for ever and everything that waits for it stays switched off.
        if (asked === folderChanges.current) setLicense({ status: 'unavailable', rejected: [], problems: [cleanError(e)] })
      } finally {
        checking.current = false
      }
      // Another folder was saved while THOR was being asked: that answer is about the old folder, and the new one has not been asked yet.
      // Or a check was asked for meanwhile (a license was imported): the answer may be from before the new file.
      const again = stale || recheck.current
      recheck.current = false
      if (again) await ensureLicenseRef.current(true)
    },
    [license.status]
  )
  ensureLicenseRef.current = ensureLicense

  const [lowDisk, setLowDisk] = useState<LabStore['lowDisk']>()
  useEffect(() => {
    void window.lab.lowDisk().then((l) => setLowDisk(l ?? undefined), () => undefined)
    return window.lab.onLowDisk((l) => setLowDisk(l ?? undefined))
  }, [])

  useEffect(() => {
    let gone = false
    // Listened to before the list is read: an update that comes while it is being read is kept and put on top of it, not lost until the
    // next one (audit L-42).
    const early = new Map<string, RunSummary>()
    let listed = false
    const off = window.lab.onUpdate((u) => {
      if (!listed) return void early.set(u.config.id, u)
      setRuns((prev) => [u, ...prev.filter((x) => x.config.id !== u.config.id)].sort((a, b) => b.config.createdAt.localeCompare(a.config.createdAt)))
    })
    ;(async () => {
      try {
        const [s, r, c] = await Promise.all([window.lab.getSettings(), window.lab.runs(), window.lab.capabilities()])
        if (gone) return
        setSettings(s)
        const merged = new Map(r.map((x) => [x.config.id, x]))
        for (const [id, u] of early) merged.set(id, u)
        early.clear()
        listed = true
        setRuns([...merged.values()].sort((a, b) => b.config.createdAt.localeCompare(a.config.createdAt)))
        setCapabilities(c)
        setSettingsProblem(c.settingsProblem)
        if (!restoredSeen.current) {
          setRestoring(!!c.restoring)
          setRestoreProgress(c.restoreProgress)
        }
        if (s.thorDir) await refreshScanner()
        if (gone) return
        setLoadError(undefined)
        setLoaded(true)
      } catch (e) {
        // Without this the window stays empty for good, with nothing to say why.
        if (!gone) setLoadError(cleanError(e))
      }
    })()
    return () => {
      gone = true
      off()
    }
  }, [refreshScanner, loadAttempt])
  const retryLoad = useCallback(() => {
    setLoadError(undefined)
    setLoadAttempt((n) => n + 1)
  }, [])
  const dismissSettingsProblem = useCallback(() => setSettingsProblem(undefined), [])

  const reloadRuns = useCallback(async () => {
    setRuns(await window.lab.runs())
  }, [])

  const saveSettings = useCallback(
    async (s: Settings) => {
      const prev = settings
      // From here on an answer about the old folder is not used (see ensureLicense).
      if (s.thorDir !== prev.thorDir) folderChanges.current++
      const saved = await window.lab.setSettings(s)
      setSettingsProblem(undefined)
      // Another results folder: the main process has read its scans; the list is now that folder's (audit M-14).
      if (prev.resultsDir !== saved.resultsDir) setRuns(await window.lab.runs())
      try {
        if (prev.thorDir !== saved.thorDir) {
          // What was learned about the old folder (the program, its license) goes with it, in one step with the folder itself, so the
          // page never shows the new folder next to the old folder's answers. A check that is still running is about the old folder: it
          // ends by asking again, so until then the new folder is being checked as far as the page is concerned.
          const info = await window.lab.thorInfo(false)
          setScanner(info)
          setLicense({ status: !info.ok ? 'unavailable' : checking.current ? 'checking' : 'unknown', rejected: [], problems: [] })
        }
      } finally {
        setSettings(saved)
      }
    },
    [settings]
  )

  const importLicense = useCallback(async () => {
    const file = await window.lab.pickLicense()
    if (!file) return { ok: false, cancelled: true }
    try {
      await window.lab.importLicense(file)
    } catch (e) {
      return { ok: false, error: cleanError(e) }
    }
    await ensureLicense(true)
    return { ok: true }
  }, [ensureLicense])

  const portalLookup = useCallback((key: string) => window.lab.setupLookup(key), [])

  const afterSetup = useCallback(
    async (r: SetupResult) => {
      setLastSetup(r)
      // The main process saved the THOR folder when it downloaded the program.
      setSettings(await window.lab.getSettings())
      setLicense({ status: 'unknown', rejected: [], problems: [] })
      await refreshScanner()
      await ensureLicense(true)
      return r
    },
    [refreshScanner, ensureLicense]
  )

  const portalInstall = useCallback(
    async (key: string, pick: SetupPick, existing?: PortalLookup['license']) => {
      const r = await window.lab.setupInstall(key, pick, developmentRelease)
      return afterSetup(r.license && existing ? { ...r, license: { ...r.license, issued: existing.issued, expires: existing.expires } } : r)
    },
    [afterSetup, developmentRelease]
  )

  const downloadForLicense = useCallback(
    async (file: string) => {
      const r = await afterSetup(await window.lab.setupLicenseFile(file, developmentRelease))
      setPending(undefined)
      return r
    },
    [afterSetup, developmentRelease]
  )

  // The license file chosen first goes into the THOR folder that was chosen after it, once THOR in that folder starts. The part of the
  // page where it was chosen is gone by then (it is shown only while there is no working folder), so the store does it.
  const copying = useRef<string | undefined>(undefined)
  useEffect(() => {
    const p = pendingLicense
    if (!p || p.result || !scanner?.ok || copying.current === p.file) return
    copying.current = p.file
    const name = p.file.split(/[\\/]/).pop() ?? p.file
    window.lab
      .importLicense(p.file)
      .then(
        () => {
          setPending({ file: p.file, result: { tone: 'success', text: `${name} was copied into the THOR folder.` } })
          return ensureLicense(true)
        },
        (e) => setPending({ file: p.file, result: { tone: 'error', text: `${name} could not be copied into the THOR folder: ${cleanError(e)}` } })
      )
      .finally(() => {
        copying.current = undefined
      })
  }, [pendingLicense, scanner?.ok, ensureLicense])

  useEffect(() => window.lab.onUtilProgress((line) => setUtil((u) => (u.busy ? { ...u, lines: [...u.lines.slice(-29), line] } : u))), [])

  const runUtil = useCallback(
    async (action: UtilAction) => {
      const before = thorState(scanner)
      setUtil({ busy: action, lines: [] })
      let r: UtilResult
      try {
        r = await window.lab.utilRun(action, developmentRelease)
      } catch (e) {
        r = { ok: false, output: '', error: cleanError(e) }
      }
      const info = await refreshScanner()
      // A new program is asked about the license again; the signatures do not change what it covers.
      if (r.ok && action === 'upgrade' && info.ok) void ensureLicense(true)
      const result: NonNullable<UtilState['result']> = !r.ok
        ? { tone: 'error', text: r.error ?? 'thor-util failed.', output: r.output }
        : info.ok
          ? { tone: 'success', text: utilSummary(action, before, thorState(info)), output: r.output }
          : action === 'update'
            ? // The signatures are in place; the program was broken before and still is. Upgrade replaces it.
              { tone: 'warning', text: `The signatures were updated. THOR itself does not start (${info.error ?? 'no reason given'}); Upgrade replaces the program.`, output: r.output }
            : { tone: 'error', text: `thor-util finished, but THOR does not start: ${info.error ?? 'no reason given'}`, output: r.output }
      setUtil({ lines: [], result })
    },
    [scanner, developmentRelease, refreshScanner, ensureLicense]
  )

  const value = useMemo<LabStore>(
    () => ({ loaded, lowDisk, setupDialog, setSetupDialog, openSetup, pendingLicense, setPendingLicense, loadError, retryLoad, restoring, restoreProgress, settingsProblem, dismissSettingsProblem, runs, settings, scanner, license, capabilities, saveSettings, reloadRuns, refreshScanner, ensureLicense, importLicense, portalLookup, portalInstall, downloadForLicense, developmentRelease, setDevelopmentRelease, lastSetup, util, runUtil }),
    [loaded, lowDisk, setupDialog, openSetup, pendingLicense, setPendingLicense, loadError, retryLoad, restoring, restoreProgress, settingsProblem, dismissSettingsProblem, runs, settings, scanner, license, capabilities, saveSettings, reloadRuns, refreshScanner, ensureLicense, importLicense, portalLookup, portalInstall, downloadForLicense, developmentRelease, lastSetup, util, runUtil]
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
