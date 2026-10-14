import { describe, it, expect } from 'vitest'
import { offeredFeatures, unavailableReason } from '../src/shared/mode'
import type { LicenseCapabilities } from '../src/shared/types'

const caps = (o: Partial<LicenseCapabilities> = {}): LicenseCapabilities => ({ lab: true, hostname: true, pathRemap: true, auditTrail: true, fileScan: true, reasons: {}, ...o })
const ALL = { hostname: true, pathRemap: true, auditTrail: true, oneAtATime: false }
const NONE = { hostname: false, pathRemap: false, auditTrail: false, oneAtATime: true }

describe('offeredFeatures', () => {
  it("follows THOR's own answer once the license has been checked", () => {
    expect(offeredFeatures({ lite: false, capabilities: caps(), scanMode: 'lab' })).toEqual(ALL)
    expect(offeredFeatures({ lite: true, capabilities: caps({ lab: false, hostname: false, pathRemap: false, auditTrail: false }), scanMode: 'filescan' })).toEqual(NONE)
    // A full THOR with a license that lacks lab mode: file scan mode, but the audit trail is there.
    expect(offeredFeatures({ lite: false, capabilities: caps({ lab: false, hostname: false, pathRemap: false }), scanMode: 'filescan' })).toEqual({ hostname: false, pathRemap: false, auditTrail: true, oneAtATime: true })
  })
  it('keeps what THOR said even where it disagrees with the package name', () => {
    expect(offeredFeatures({ lite: true, capabilities: caps(), scanMode: 'lab' })).toEqual(ALL)
  })
  it('leaves out what THOR Lite lacks before the license has been checked (it takes seconds, and fails while another THOR runs)', () => {
    expect(offeredFeatures({ lite: true })).toEqual(NONE)
  })
  it('offers everything for the full THOR, or when nothing is known yet', () => {
    expect(offeredFeatures({ lite: false })).toEqual(ALL)
    expect(offeredFeatures({})).toEqual(ALL)
    expect(offeredFeatures(null)).toEqual(ALL)
    expect(offeredFeatures(undefined)).toEqual(ALL)
  })
})

describe('unavailableReason', () => {
  const lite = { lite: true, capabilities: caps({ lab: false, hostname: false, pathRemap: false, auditTrail: false }), scanMode: 'filescan' as const }
  const noLab = { lite: false, capabilities: caps({ lab: false, hostname: false, pathRemap: false }), scanMode: 'filescan' as const }
  const features = ['hostname', 'pathRemap', 'auditTrail', 'concurrency'] as const

  it('says nothing about what is on', () => {
    for (const f of features) expect(unavailableReason(f, { lite: false, capabilities: caps(), scanMode: 'lab' })).toBeUndefined()
    expect(unavailableReason('auditTrail', noLab)).toBeUndefined()
  })
  it('tells THOR Lite users that they need the full THOR, and by what', () => {
    for (const f of features) expect(unavailableReason(f, lite)).toMatch(/THOR Lite/)
    expect(unavailableReason('auditTrail', lite)).toMatch(/part of the full THOR/)
    for (const f of ['hostname', 'pathRemap', 'concurrency'] as const) expect(unavailableReason(f, lite)).toMatch(/full THOR with a Forensic Lab license/)
  })
  it('tells the full THOR without lab mode that it needs a Forensic Lab license, not another THOR', () => {
    for (const f of ['hostname', 'pathRemap', 'concurrency'] as const) {
      const text = unavailableReason(f, noLab)!
      expect(text).toMatch(/a Forensic Lab license/)
      expect(text).not.toMatch(/full THOR|Lite/)
    }
  })
  it('already knows what THOR Lite lacks before the license has been checked', () => {
    for (const f of features) expect(unavailableReason(f, { lite: true })).toBe(unavailableReason(f, lite))
    for (const f of features) expect(unavailableReason(f, { lite: false })).toBeUndefined()
  })
})
