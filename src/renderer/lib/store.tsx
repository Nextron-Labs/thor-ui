import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Capabilities, LicenseInfo, PortalLookup, RunSummary, Settings, SetupPick, SetupResult, ThorInfo } from '../../shared/types'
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
  /** Customer Portal: the license for this workstation, or the contracts one could be issued on. Rejects with a message for the user. */
  portalLookup(key: string): Promise<PortalLookup>
  /** Gets the license (and THOR itself when there is no working THOR folder), then checks both. Rejects with a message for the user. */
  portalInstall(key: string, pick: SetupPick): Promise<SetupResult>
  /** Download the development release of the tech preview (the development channel) instead of the tech preview. Off by default. */
  developmentRelease: boolean
  setDevelopmentRelease(v: boolean): void
  /** Downloads THOR for a license file the user chose. Rejects with a message for the user. */
  downloadForLicense(file: string): Promise<SetupResult>
}

const EMPTY_SETTINGS: Settings = { thorDir: '', resultsDir: '', maxConcurrent: 2, threadBudget: 4, auditTrail: false }
const Ctx = createContext<LabStore | null>(null)

export const useLab = () => {
  const v = useContext(Ctx)
  if (!v) throw new Error('LabProvider missing')
  return v
}

export function LabProvider({ children }: { children: ReactNode }) {
  const [loaded, setLoaded] = useState(false)
  const [runs, setRuns] = useState<RunSummary[]>([])
  const [settings, setSettings] = useState<Settings>(EMPTY_SETTINGS)
  const [scanner, setScanner] = useState<ThorInfo | null>(null)
  const [license, setLicense] = useState<LicenseState>({ status: 'unknown', rejected: [] })
  const [capabilities, setCapabilities] = useState<Capabilities>({ defaultThorDir: '', cpuCores: 1, appVersion: '', electron: '', platform: '' })
  const [developmentRelease, setDevelopmentRelease] = useState(false)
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
        const info = await window.lab.thorInfo(true)
        setScanner(info)
        setLicense({ status: !info.ok ? 'unavailable' : info.licenseUsable ? 'ok' : 'invalid', rejected: info.licenses.filter((l) => !l.valid) })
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

  const portalLookup = useCallback((key: string) => window.lab.setupLookup(key), [])

  const afterSetup = useCallback(
    async (r: SetupResult) => {
      // The main process saved the THOR folder when it downloaded the program.
      setSettings(await window.lab.getSettings())
      setLicense({ status: 'unknown', rejected: [] })
      await refreshScanner()
      await ensureLicense(true)
      return r
    },
    [refreshScanner, ensureLicense]
  )

  const portalInstall = useCallback(async (key: string, pick: SetupPick) => afterSetup(await window.lab.setupInstall(key, pick, developmentRelease)), [afterSetup, developmentRelease])

  const downloadForLicense = useCallback(async (file: string) => afterSetup(await window.lab.setupLicenseFile(file, developmentRelease)), [afterSetup, developmentRelease])

  const value = useMemo<LabStore>(
    () => ({ loaded, runs, settings, scanner, license, capabilities, saveSettings, reloadRuns, refreshScanner, ensureLicense, importLicense, portalLookup, portalInstall, downloadForLicense, developmentRelease, setDevelopmentRelease }),
    [loaded, runs, settings, scanner, license, capabilities, saveSettings, reloadRuns, refreshScanner, ensureLicense, importLicense, portalLookup, portalInstall]
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
