import { describe, expect, it } from 'vitest'
import { SUPPORTED_THOR_MAJOR, thorMajor, versionWarning } from '../src/shared/version'

describe('THOR version', () => {
  it('reads the major version of the strings THOR prints', () => {
    expect(thorMajor('11.0.0-rc.1')).toBe(11)
    expect(thorMajor('11.0.0-dev.260609154301')).toBe(11)
    expect(thorMajor('10.7.32')).toBe(10)
    expect(thorMajor(' v12.1.0 ')).toBe(12)
    expect(thorMajor('11')).toBe(11)
  })
  it('has nothing to read in anything else', () => {
    for (const v of [undefined, '', 'dev', 'THOR 11', '.11']) expect(thorMajor(v)).toBeUndefined()
  })
  it('is built for version 11', () => {
    expect(SUPPORTED_THOR_MAJOR).toBe(11)
  })
  it('does not warn about version 11 or about a version it cannot read', () => {
    expect(versionWarning('11.0.0-rc.1')).toBeUndefined()
    expect(versionWarning('11.0.0-fake', 'THOR Lite')).toBeUndefined()
    expect(versionWarning(undefined)).toBeUndefined()
    expect(versionWarning('dev')).toBeUndefined()
  })
  it('warns that an earlier version is not supported, and says what goes wrong', () => {
    const w = versionWarning('10.7.32')!
    expect(w.kind).toBe('older')
    expect(w.title).toBe('THOR 10.7.32 is not supported')
    expect(w.text).toMatch(/built for THOR 11/)
    expect(w.text).toMatch(/other formats/)
    expect(w.text).toMatch(/may not start or may show no findings/)
    expect(versionWarning('10.7.32', 'THOR Lite')!.title).toBe('THOR Lite 10.7.32 is not supported')
  })
  it('warns more mildly about a newer version: it was not tried', () => {
    const w = versionWarning('12.0.0')!
    expect(w.kind).toBe('newer')
    expect(w.title).toBe('THOR 12.0.0 is newer than this app was tried with')
    expect(w.text).toMatch(/may have changed/)
  })
})
