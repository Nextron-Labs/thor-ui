import fs from 'node:fs'
import path from 'node:path'
import { notificationSettings } from '../shared/notifications'
import { clampThreads, MAX_CONCURRENT_SCANS } from '../shared/resources'
import type { Settings } from '../shared/types'
import { writeJsonAtomic } from './workflows/store'

/**
 * settings.json: read so that a damaged or hand-edited file never silently becomes "no settings", and written so that a crash or a full
 * disk never leaves half a file. The format version lets a newer THOR UI add settings that an older one keeps when it saves.
 */
export const SETTINGS_VERSION = 1

/** What the file held that this version knows. Anything else is kept and written back unchanged. */
const KNOWN = new Set(['version', 'thorDir', 'resultsDir', 'maxConcurrent', 'threadBudget', 'auditTrail', 'customFlags', 'notifications'])

/** The names Settings shows, for messages about fields that could not be used. */
export const SETTING_LABELS: Record<string, string> = {
  thorDir: 'THOR folder',
  resultsDir: 'results folder',
  maxConcurrent: 'maximum concurrent scans',
  threadBudget: 'CPU budget',
  auditTrail: 'audit trail',
  customFlags: 'custom flags',
  notifications: 'desktop notifications'
}

export interface SettingsFileState {
  /** Keys this version does not know (written by a newer one): saved back as they were. */
  extras: Record<string, unknown>
  version: number
  /** The file exists but could not be read (permissions, a lock): it is not written over until it can be read again. */
  locked?: boolean
  /** For the person, shown at the top of the window: what was wrong with the file and what was done about it. */
  problem?: string
}

export interface LoadedSettings extends SettingsFileState {
  settings: Settings
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const present = (raw: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(raw, key) && raw[key] !== undefined && raw[key] !== null
const labels = (keys: string[]) => keys.map((k) => SETTING_LABELS[k] ?? k).join(', ')
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * Settings this version can use, from whatever the file or the page holds. A field that is missing takes its default; a field that is
 * there but unusable (a number where a folder belongs, text where a number belongs) takes its default too and is named in `replaced`.
 */
export function normaliseSettings(raw: Record<string, unknown>, defaults: Settings, cores: number): { settings: Settings; replaced: string[] } {
  const replaced: string[] = []
  const pick = <T>(key: keyof Settings, ok: (v: unknown) => boolean, convert: (v: any) => T, fallback: T): T => {
    if (!present(raw, key)) return fallback
    if (ok(raw[key])) return convert(raw[key])
    replaced.push(key)
    return fallback
  }
  const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v)
  const settings: Settings = {
    thorDir: pick('thorDir', (v) => typeof v === 'string', String, defaults.thorDir),
    resultsDir: pick('resultsDir', (v) => typeof v === 'string' && v.trim() !== '', String, defaults.resultsDir),
    maxConcurrent: pick('maxConcurrent', (v) => finite(v) && (v as number) >= 1, (v: number) => Math.min(MAX_CONCURRENT_SCANS, Math.floor(v)), defaults.maxConcurrent),
    // A budget above the cores of this computer is not wrong: settings travel with a portable drive. It is lowered, not reported.
    threadBudget: pick('threadBudget', finite, (v: number) => clampThreads(v, cores), clampThreads(defaults.threadBudget, cores)),
    auditTrail: pick('auditTrail', (v) => typeof v === 'boolean', Boolean, defaults.auditTrail),
    customFlags: pick('customFlags', (v) => typeof v === 'string', String, defaults.customFlags ?? ''),
    notifications: pick('notifications', isObject, (v) => notificationSettings(v), notificationSettings(defaults.notifications))
  }
  return { settings, replaced }
}

/**
 * The THOR folder and the results folder from a file that is not valid JSON any more (cut short by a crash or a full disk, a stray
 * comma from a hand edit). They are what makes the earlier scans and the scanner appear again; everything else has a harmless default.
 */
export function salvageFolders(text: string): Partial<Pick<Settings, 'thorDir' | 'resultsDir'>> {
  const out: Partial<Pick<Settings, 'thorDir' | 'resultsDir'>> = {}
  for (const key of ['thorDir', 'resultsDir'] as const) {
    const m = new RegExp(`"${key}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`).exec(text)
    if (!m) continue
    try {
      const v = JSON.parse(m[1])
      if (typeof v === 'string' && v.trim()) out[key] = v
    } catch {
      /* not a complete string */
    }
  }
  return out
}

const stamp = (d: Date) => d.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)

/** Reads settings.json. Never throws: whatever goes wrong is in `problem`, and the defaults stand in for what could not be used. */
export function readSettings(file: string, defaults: Settings, cores: number, now = new Date()): LoadedSettings {
  const base = { settings: normaliseSettings({}, defaults, cores).settings, extras: {}, version: SETTINGS_VERSION }
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (e: any) {
    if (e?.code === 'ENOENT') return base // first start
    return { ...base, locked: true, problem: `The settings file could not be read (${e?.code ?? e?.message}): ${file}. The defaults are used for now and the file is left as it is. Fix its permissions or close the program that holds it, then restart THOR UI.` }
  }
  // Notepad and Windows PowerShell put a byte order mark in front of UTF-8; JSON.parse refuses it.
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  let raw: unknown
  let why: string | undefined
  if (!text.trim()) why = 'it is empty'
  else {
    try {
      raw = JSON.parse(text)
      if (!isObject(raw)) why = 'it does not hold settings'
    } catch {
      why = 'it is cut short or not valid JSON'
    }
  }
  if (why) {
    // The file is renamed, not written over at the next save: it may be repaired by hand. Each damaged copy keeps its own name.
    const aside = `${file}.unreadable-${stamp(now)}`
    let kept = false
    try {
      fs.renameSync(file, aside)
      kept = true
    } catch {
      /* a read-only folder: then it stays, and is not written over either */
    }
    const found = salvageFolders(text)
    const recovered = Object.keys(found)
    const settings = normaliseSettings(found, defaults, cores).settings
    return {
      ...base,
      settings,
      locked: !kept,
      problem:
        `The settings file could not be used: ${why}. ` +
        (kept ? `It was kept as ${path.basename(aside)} beside the new one. ` : 'It is left as it is and not written over. ') +
        (recovered.length ? `${capital(recovered.map((k) => `the ${SETTING_LABELS[k]}`).join(' and '))} ${recovered.length === 1 ? 'was' : 'were'} recovered from it; the other settings are back at their defaults.` : 'All settings are back at their defaults.') +
        ' Check them in Settings and save.'
    }
  }
  const obj = raw as Record<string, unknown>
  const version = typeof obj.version === 'number' && Number.isInteger(obj.version) && obj.version > 0 ? obj.version : SETTINGS_VERSION
  const extras = Object.fromEntries(Object.entries(obj).filter(([k]) => !KNOWN.has(k)))
  const { settings, replaced } = normaliseSettings(obj, defaults, cores)
  const notes: string[] = []
  if (replaced.length) notes.push(`Some settings in the file could not be used and are back at their defaults: ${labels(replaced)}. Check them in Settings and save.`)
  if (version > SETTINGS_VERSION) notes.push('The settings file was written by a newer version of THOR UI. The settings this version knows are used; the others stay in the file when you save.')
  return { settings, extras, version, problem: notes.length ? notes.join(' ') : undefined }
}

/**
 * Writes settings.json in full under another name and moves it into place, flushed to the disk first: a crash or a full disk leaves the
 * old file or the new one, never half of one. Throws when it could not be written, so nothing claims settings that are not on disk.
 */
export function writeSettings(file: string, stored: Settings, state: Pick<SettingsFileState, 'extras' | 'version'>) {
  writeJsonAtomic(file, { ...state.extras, ...stored, version: Math.max(state.version, SETTINGS_VERSION) }, true)
}
