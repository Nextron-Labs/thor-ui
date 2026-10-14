import { describe, expect, it } from 'vitest'
import { signatureDate } from '../src/renderer/lib/signatures'
import { splashLines } from '../src/renderer/lib/splashInfo'
import type { ThorInfo } from '../src/shared/types'

const scanner = (over: Partial<ThorInfo> = {}): ThorInfo => ({
  ok: true,
  version: '11.0.0-rc.2',
  licenses: [],
  licenseFiles: ['thor-forensiclab-1681926c-15f50546-20250729-20260723.lic', 'thor-lab-e54f2427-a48cd242-20260807-20270209.lic', 'notes.txt'],
  workstationHostname: 'h',
  versionLines: ['THOR 11.0.0-rc.2', 'Build fc2e606 (2026-10-14 07:46:38) (darwin, arm64)', 'Signature Database 1.261012.161123'],
  ...over
})

describe('the lines under the logo at the start', () => {
  it('reads the date out of the signature version', () => {
    expect(signatureDate('1.261012.161123')?.toISOString().slice(0, 10)).toBe('2026-10-12')
    expect(signatureDate('garbage')).toBeUndefined()
  })

  it('gives version, build, license and signature age, and takes the license from the file names (expired ones do not count)', () => {
    const lines = splashLines(scanner(), Date.UTC(2026, 9, 14, 12))
    expect(lines).toEqual([
      'THOR version: 11.0.0-rc.2 built 2026-10-14 (fc2e606)',
      'License: Forensic Lab, valid until 2027-02-09',
      'Signature set: 1.261012.161123 (2 days old)'
    ])
  })

  it('leaves out what is not known and says nothing without a working THOR', () => {
    expect(splashLines(null)).toEqual([])
    expect(splashLines(scanner({ ok: false }))).toEqual([])
    expect(splashLines(scanner({ licenseFiles: [], versionLines: ['THOR 11.0.0-rc.2'] }))).toEqual(['THOR version: 11.0.0-rc.2'])
  })
})
