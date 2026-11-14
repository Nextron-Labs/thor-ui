import { describe, expect, it } from 'vitest'
import os from 'node:os'
import path from 'node:path'
import { formatPowerShell } from '../src/main/args'
import { validateScope } from '../src/main/pathmap'
import { prepareScan } from '../src/main/scanPrepare'
import { checkFlagsText } from '../src/shared/customFlags'
import { draftRows, unquotePath, type ScanForm } from '../src/shared/scanForm'
import type { ScanDraft, ScanRoot, Settings } from '../src/shared/types'

// Audit 2026-11-12, wave 4.3: the New scan form and what it sends (M-26, L-01, L-16, L-47, L-51).

const settings: Settings = { thorDir: '', resultsDir: path.join(os.tmpdir(), 'thorlab-results-never-written'), maxConcurrent: 1, threadBudget: 2, auditTrail: false }
const available = async (p: string) => ({ path: p, status: 'available' as const, checkedAt: new Date().toISOString() })
const draft = (over: Partial<ScanDraft> = {}): ScanDraft => ({ sourceHostname: 'WKS1', roots: ['/ev/image'], mappings: [], targetOs: 'auto', excludePaths: [], ...over })
const issuesOf = async (d: ScanDraft) => (await prepareScan(d, settings, { checkSource: available })).issues

describe('the file size limit (M-26)', () => {
  it('is refused when THOR UI cannot read it as a size, and said at its own field', async () => {
    for (const v of ['abc', '-5', '200MB --no-html', '500 megabytes']) {
      const found = (await issuesOf(draft({ fileSizeLimit: v }))).filter((i) => i.field === 'fileSizeLimit')
      expect(found, v).toHaveLength(1)
      expect(found[0].message).toContain(v)
    }
  })
  it('a size THOR reads passes', async () => {
    for (const v of ['200MB', '1GB', '500000', '0', '1.5 GB']) expect((await issuesOf(draft({ fileSizeLimit: v }))).filter((i) => i.field === 'fileSizeLimit'), v).toEqual([])
  })
})

describe('line breaks (L-16)', () => {
  it('are refused in an evidence path, an original location, a pattern and the host name', async () => {
    const found = await issuesOf(draft({ sourceHostname: 'WKS\n1', roots: ['/ev/a\nb'], mappings: [{ current: '/ev/a', original: 'C:\\x\ny' }], excludePaths: ['foo\r\nbar'] }))
    expect(found.filter((i) => /line break/.test(i.message)).map((i) => i.field).sort()).toEqual(['excludes', 'mappings', 'roots', 'sourceHostname'])
  })
  it('the command for PowerShell keeps $, ( ) and quotes literal', () => {
    expect(formatPowerShell('C:\\THOR\\thor64.exe', ['--path', 'D:\\Case $(calc)\\it’s'])).toBe("& 'C:\\THOR\\thor64.exe' '--path' 'D:\\Case $(calc)\\it’’s'")
    expect(formatPowerShell('thor64.exe', ["O'Brien"])).toBe("& 'thor64.exe' 'O''Brien'")
  })
})

describe('evidence directories inside each other or the same (L-47)', () => {
  const scope = (roots: ScanRoot[], real?: string[]) =>
    validateScope({ roots, mappings: [], outputDir: '/results/x', sourceHostname: 'WKS1', realRoots: real }).filter((i) => i.field === 'roots')
  it('refuses the same directory under another spelling or through a link', () => {
    const found = scope([{ path: '/Volumes/img' }, { path: '/mnt/link-to-img' }], ['/Volumes/img', '/Volumes/img'])
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ index: 1 })
    expect(found[0].message).toMatch(/same directory as \/Volumes\/img/)
  })
  it('refuses one inside another that is scanned with its subdirectories, either way round', () => {
    expect(scope([{ path: '/ev' }, { path: '/ev/Users' }])[0].message).toMatch(/inside \/ev, which is already scanned/)
    expect(scope([{ path: '/ev/Users' }, { path: '/ev' }])[0].message).toMatch(/is inside this directory/)
  })
  it('allows a subdirectory next to a directory scanned without its subdirectories (:NOWALK), as split scans do', () => {
    expect(scope([{ path: '/ev', withoutSubfolders: true }, { path: '/ev/Users' }, { path: '/ev/Windows' }])).toEqual([])
    // But the files directly in a directory are in it whether it is walked or not.
    expect(scope([{ path: '/ev' }, { path: '/ev', withoutSubfolders: true }])).toHaveLength(1)
  })
})

describe('the rows of the form (L-51)', () => {
  it('takes off the quotes of "Copy as path", also before :NOWALK', () => {
    expect(unquotePath('"C:\\Evidence\\Image 1"')).toBe('C:\\Evidence\\Image 1')
    expect(unquotePath("  '/Volumes/img'  ")).toBe('/Volumes/img')
    expect(unquotePath('"D:\\ev":NOWALK')).toBe('D:\\ev:NOWALK')
    expect(unquotePath('/a "b" c')).toBe('/a "b" c')
  })
  it('says which form row each entry that is sent comes from', () => {
    const form: ScanForm = { host: 'h', roots: ['', '/ev/a', '  ', '/ev/b'], mappings: [{ current: '', original: '' }, { current: '/ev/a', original: 'C:\\' }], targetOs: 'auto', threads: '', sizeLimit: '', excludes: '', audit: null }
    expect(draftRows(form, { pathRemap: true })).toEqual({ roots: [1, 3], mappings: [1] })
    expect(draftRows(form, { pathRemap: false }).mappings).toEqual([])
  })
})

describe('custom flags that are refused by another name (L-01)', () => {
  const refused = (text: string) => checkFlagsText(text).problems
  it('refuses the aliases THOR lists and its THOR 10 spellings', () => {
    for (const f of ['--virtual-map a:b', '--jsonfile x.json', '--htmlfile x.html', '--log x.txt', '--csvfile x.csv', '--rebase-dir out', '--cpulimit 50', '--pubkey k', '--fullhelp', '--print-signatures', '--generate-config']) {
      expect(refused(f), f).toHaveLength(1)
    }
    // A configuration file of one's own stays the documented way to give THOR keys: flags on the command line win over it.
    expect(refused('--config config/mythor.yml')).toEqual([])
  })
  it('refuses every flag that carries a secret by its name, also one THOR does not know yet', () => {
    for (const f of ['--asgard-token abc', '--portal-key abc', '--some-service-token abc', '--smb-password x', '--cloud-api-key x', '--client-secret x']) expect(refused(f), f).toHaveLength(1)
    // A registry key to exclude is no secret.
    expect(refused('--exclude-registry-key HKLM\\Software\\X')).toEqual([])
  })
  it('refuses a refused short flag written together with another', () => {
    const p = refused('-xp /tmp')
    expect(p).toHaveLength(1)
    expect(p[0]).toMatch(/^-p \(written together with -x in -xp\)/)
  })
})
