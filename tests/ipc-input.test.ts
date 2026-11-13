import { describe, expect, it } from 'vitest'
import { crossScanQuery, findingQuery, InvalidInput, reasonsQuery, scanDraft } from '../src/main/ipcInput'
import { isInside } from '../src/main/pathmap'

const draft = { sourceHostname: 'WKS1', roots: ['/mnt/image'], mappings: [{ current: '/mnt/image', original: 'C:\\' }], targetOs: 'Windows', excludePaths: [] }

describe('what the page sends for a scan', () => {
  it('passes a scan of the right shape through', () => {
    expect(scanDraft({ ...draft, threads: 4, fileSizeLimit: '200MB', auditTrail: true })).toEqual({ ...draft, threads: 4, fileSizeLimit: '200MB', auditTrail: true })
  })
  it('refuses values of the wrong kind with a short message', () => {
    expect(() => scanDraft({ ...draft, sourceHostname: 5 })).toThrow(InvalidInput)
    expect(() => scanDraft({ ...draft, roots: '/mnt/image' })).toThrow(/not a list of evidence directories/)
    expect(() => scanDraft({ ...draft, mappings: [{ current: 1 }] })).toThrow(/not a folder/)
    expect(() => scanDraft('scan')).toThrow(/not a scan/)
    expect(() => scanDraft({ ...draft, roots: Array(101).fill('/x') })).toThrow(/At most 100/)
  })
  it('cuts what is only too long, and replaces an unknown system and thread count', () => {
    const d = scanDraft({ ...draft, sourceHostname: 'x'.repeat(5000), targetOs: 'BeOS', threads: -3 })
    expect(d.sourceHostname).toHaveLength(200)
    expect(d.targetOs).toBe('auto')
    expect(d.threads).toBe(1)
  })
})

describe('paging and searching', () => {
  it('clamps paging and keeps known sorts and levels', () => {
    expect(findingQuery({ offset: -5, limit: 1e9, sort: 'evil', severity: 'Critical', dir: 'sideways' })).toEqual({ offset: 0, limit: 2000, sort: 'level', severity: 'all', dir: 'asc' })
    expect(findingQuery({ offset: 100, limit: 100, search: 'x'.repeat(10_000) }).search).toHaveLength(2000)
    expect(reasonsQuery({ offset: -1, limit: 0 })).toEqual({ offset: 0, limit: 1 })
    expect(() => crossScanQuery({ text: 42 })).toThrow(/not a search/)
    expect(crossScanQuery({ text: 'mimikatz', runIds: ['a', 'b'] })).toEqual({ text: 'mimikatz', runIds: ['a', 'b'] })
  })
})

describe('whether a path is inside another', () => {
  it('does not take a folder named "..archive" beside the parent for one above it', () => {
    expect(isInside('/cases/evidence/..archive/x', '/cases/evidence', false)).toBe(true)
    expect(isInside('/cases/..archive', '/cases/evidence', false)).toBe(false)
    expect(isInside('/cases/evidence', '/cases/evidence', false)).toBe(true)
    expect(isInside('/cases/evidence2', '/cases/evidence', false)).toBe(false)
  })
  it('compares without case where the volume does (Windows paths always, macOS by default)', () => {
    expect(isInside('C:\\Evidence\\x', 'c:\\evidence')).toBe(true)
    expect(isInside('/Cases/Evidence/x', '/cases/evidence', true)).toBe(true)
    expect(isInside('/Cases/Evidence/x', '/cases/evidence', false)).toBe(false)
  })
})
