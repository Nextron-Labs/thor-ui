import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Capabilities, LicenseCapabilities, LicenseInfo, RunSummary, ScanMode, Settings, ThorInfo } from '../../shared/types'
import { cleanError } from './hooks'

export type LicenseStatus = 'unknown' | 'checking' | 'ok' | 'invalid' | 'unavailable'
export interface LicenseState {
  status: LicenseStatus
  /** Licenses THOR rejected, with its reason (THOR reports nothing for an accepted license). */
  rejected: LicenseInfo[]
}

export interface LabStore {
  loaded: boolean
  runs: RunSummary[]
  settings: Settings
  scanner: ThorInfo | null
  license: LicenseState
  capabilities: Capabilities
  saveSettings(s: Settings): Promise<void>
  /** Re-reads the run list from the main process. */
  reloadRuns(): Promise<void>
  refreshScanner(): Promise<void>
  /** Checks the license once per session unless forced. */
  ensureLicense(force?: boolean): Promise<void>
  importLicense(): Promise<{ ok: boolean; cancelled?: boolean; error?: string }>
  portalLicense(key: string, existingOnly: boolean, contracts?: string): Promise<{ ok: boolean; messages: string[] }>
}

const EMPTY_SETTINGS: Settings = { thorDir: '', resultsDir: '', maxConcurrent: 2, threadBudget: 4, auditTrail: false }
const Ctx = createContext<LabStore | null>(null)

export const useLab = () => {
  const v = useContext(Ctx)
  if (!v) throw new Error('LabProvider missing')
  return v
}

/** What the license in the THOR folder covers, as the pages need it. Until THOR has been asked, everything is offered. */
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
  const caps = scanner?.capabilities
  return {
    mode: scanner?.scanMode,
    caps,
    lite: !!scanner?.lite,
    hostname: caps ? caps.hostname : true,
    pathRemap: caps ? caps.pathRemap : true,
    auditTrail: caps ? caps.auditTrail : true,
    oneAtATime: scanner?.scanMode === 'filescan'
  }
}

export function LabProvider({ children }: { children: ReactNode }) {
  const [loaded, setLoaded] = useState(false)
  const [runs, setRuns] = useState<RunSummary[]>([])
  const [settings, setSettings] = useState<Settings>(EMPTY_SETTINGS)
  const [scanner, setScanner] = useState<ThorInfo | null>(null)
  const [license, setLicense] = useState<LicenseState>({ status: 'unknown', rejected: [] })
  const [capabilities, setCapabilities] = useState<Capabilities>({ portalRetrieval: false, cpuCores: 1, appVersion: '', electron: '', platform: '' })
  const checking = useRef(false)

  const refreshScanner = useCallback(async () => {
    const info = await window.lab.thorInfo(false)
    setScanner(info)
    if (!info.ok) setLicense({ status: 'unavailable', rejected: [] })
  }, [])

  const ensureLicense = useCallback(
    async (force = false) => {
      if (checking.current) return
      if (!force && license.status !== 'unknown') return
      checking.current = true
      setLicense((l) => ({ ...l, status: 'checking' }))
      try {
        const info = await window.lab.thorInfo(true, force)
        setScanner(info)
        // licenseUsable is undefined when THOR could not be asked (another scan holds its lock): that is not a verdict on the license.
        setLicense({
          status: !info.ok ? 'unavailable' : info.licenseUsable === undefined ? 'unknown' : info.licenseUsable ? 'ok' : 'invalid',
          rejected: info.licenses.filter((l) => !l.valid)
        })
      } finally {
        checking.current = false
      }
    },
    [license.status]
  )

  useEffect(() => {
    let off: (() => void) | undefined
    ;(async () => {
      const [s, r, c] = await Promise.all([window.lab.getSettings(), window.lab.runs(), window.lab.capabilities()])
      setSettings(s)
      setRuns(r)
      setCapabilities(c)
      if (s.thorDir) await refreshScanner()
      setLoaded(true)
      off = window.lab.onUpdate((u) => setRuns((prev) => [u, ...prev.filter((x) => x.config.id !== u.config.id)].sort((a, b) => b.config.createdAt.localeCompare(a.config.createdAt))))
    })()
    return () => off?.()
  }, [refreshScanner])

  const reloadRuns = useCallback(async () => {
    setRuns(await window.lab.runs())
  }, [])

  const saveSettings = useCallback(
    async (s: Settings) => {
      const prev = settings
      const saved = await window.lab.setSettings(s)
      setSettings(saved)
      if (prev.thorDir !== saved.thorDir) {
        setLicense({ status: 'unknown', rejected: [] })
        await refreshScanner()
      }
    },
    [settings, refreshScanner]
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

  const portalLicense = useCallback(async (key: string, existingOnly: boolean, contracts?: string) => {
    setLicense((l) => ({ ...l, status: 'checking' }))
    try {
      const r = await window.lab.portalLicense(key, existingOnly, contracts)
      setLicense({ status: r.usable ? 'ok' : 'invalid', rejected: r.licenses.filter((l) => !l.valid) })
      return { ok: r.usable, messages: r.messages.map((m) => `${m.level}: ${m.message}`) }
    } catch (e) {
      setLicense((l) => ({ ...l, status: 'invalid' }))
      return { ok: false, messages: [cleanError(e)] }
    }
  }, [])

  const value = useMemo<LabStore>(
    () => ({ loaded, runs, settings, scanner, license, capabilities, saveSettings, reloadRuns, refreshScanner, ensureLicense, importLicense, portalLicense }),
    [loaded, runs, settings, scanner, license, capabilities, saveSettings, reloadRuns, refreshScanner, ensureLicense, importLicense, portalLicense]
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
