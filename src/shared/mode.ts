import type { RunConfig, ScanMode, ThorInfo } from './types'

/** Runs saved before file scan mode existed have no mode: they are lab scans. */
export const scanModeOf = (cfg: Pick<RunConfig, 'mode'>): ScanMode => cfg.mode ?? 'lab'

/** Whether THOR is told the source host name (--overwrite-hostname). Lab scans do it by default, file scans cannot unless the license allows it. */
export const rewritesHostname = (cfg: Pick<RunConfig, 'mode' | 'rewriteHostname'>): boolean => cfg.rewriteHostname ?? scanModeOf(cfg) === 'lab'

export const modeName = (mode: ScanMode): string => (mode === 'lab' ? 'Forensic Lab' : 'File scan')

/** At most one scan runs at a time without lab mode: THOR itself refuses to start a second instance ("THOR already running"). */
export const runsAlone = (cfg: Pick<RunConfig, 'mode'>): boolean => scanModeOf(cfg) === 'filescan'

/** What THOR writes (or this application shows) when it refuses to start because another THOR instance holds its scan lock. */
export const ALREADY_RUNNING = /THOR already running/i

/** What a form offers, which depends on what the license covers. */
export interface OfferedFeatures {
  /** The host name of the source system can be written into the results (--overwrite-hostname). */
  hostname: boolean
  /** The original locations of mounted evidence can be given (--path-remap). */
  pathRemap: boolean
  /** THOR writes an audit trail (--audit-trail). */
  auditTrail: boolean
  /** Scans run one after the other (everything but lab mode). */
  oneAtATime: boolean
}

/**
 * What to offer for this THOR. THOR's own answer decides (see ThorInfo.capabilities); asking takes a few seconds the first time and
 * cannot be done while another THOR holds the scan lock. Until there is an answer, THOR Lite is taken for what it is, a package
 * without lab mode and without an audit trail, so a form never offers it what it cannot do. Everything else is offered until THOR says otherwise.
 */
export function offeredFeatures(info?: Pick<ThorInfo, 'lite' | 'capabilities' | 'scanMode'> | null): OfferedFeatures {
  const caps = info?.capabilities
  if (caps) return { hostname: caps.hostname, pathRemap: caps.pathRemap, auditTrail: caps.auditTrail, oneAtATime: info?.scanMode === 'filescan' }
  const lite = !!info?.lite
  return { hostname: !lite, pathRemap: !lite, auditTrail: !lite, oneAtATime: lite }
}

export type RestrictedFeature = 'hostname' | 'pathRemap' | 'auditTrail' | 'concurrency'

/**
 * For a feature that is switched off: why, and what it needs, for the person who sees the switched-off control. Undefined while the
 * feature is on. THOR Lite and a full THOR whose license lacks lab mode get their own wording: "the full THOR" would not help the second.
 */
export function unavailableReason(feature: RestrictedFeature, info?: Pick<ThorInfo, 'lite' | 'capabilities' | 'scanMode'> | null): string | undefined {
  const offered = offeredFeatures(info)
  if (feature === 'concurrency' ? !offered.oneAtATime : offered[feature]) return undefined
  const lite = !!info?.lite
  const off = lite ? 'Not available in THOR Lite.' : 'Not included in this license.'
  const needs = lite ? 'the full THOR with a Forensic Lab license' : 'a Forensic Lab license'
  switch (feature) {
    case 'auditTrail':
      return lite ? `${off} The audit trail is part of the full THOR.` : off
    case 'pathRemap':
      return `${off} Showing the original locations of the evidence needs ${needs}.`
    case 'hostname':
      return `${off} Writing the source host name into the results needs ${needs}.`
    case 'concurrency':
      return `${lite ? 'THOR Lite' : 'This license'} runs one scan at a time. Running several together needs ${needs}.`
  }
}
