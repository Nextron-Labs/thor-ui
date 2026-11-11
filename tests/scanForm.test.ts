import { describe, expect, it } from 'vitest'
import { emptyScanForm, hasAdvancedValues, isEmptyForm, loadScanForm, parseRoot, parseScanForm, rootText, saveScanForm, SCAN_FORM_KEY, serializeScanForm, type KeyValueStore, type ScanForm } from '../src/shared/scanForm'

/** A Storage stand-in that counts what was written. */
function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  const calls = { set: 0, remove: 0 }
  const store: KeyValueStore = {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      calls.set++
      data.set(k, v)
    },
    removeItem: (k) => {
      calls.remove++
      data.delete(k)
    }
  }
  return { store, data, calls }
}

const filled = (): ScanForm => ({
  host: 'WKS001',
  roots: ['/Users/neo/Downloads/mounted-image', '/Volumes/second'],
  mappings: [{ current: '/Users/neo/Downloads/mounted-image', original: 'C:\\' }],
  targetOs: 'Windows',
  threads: '4',
  sizeLimit: '500MB',
  excludes: '\\\\Temp\\\\\n\\.log$',
  audit: true
})

describe('the New scan form that is kept', () => {
  it('comes back exactly as it was left', () => {
    expect(parseScanForm(serializeScanForm(filled()))).toEqual(filled())
  })

  it('keeps a half-typed value as typed, because the fields are text', () => {
    const f = { ...emptyScanForm(), host: 'WKS0', threads: '1x', roots: ['', '/a'] }
    expect(parseScanForm(serializeScanForm(f))).toEqual(f)
  })

  it('has nothing to keep when nothing was entered, and says so', () => {
    expect(isEmptyForm(emptyScanForm())).toBe(true)
    // Rows without text are no content, however many were added.
    expect(isEmptyForm({ ...emptyScanForm(), host: '  ', roots: ['', ' '], mappings: [{ current: '', original: ' ' }] })).toBe(true)
    expect(isEmptyForm({ ...emptyScanForm(), host: 'x' })).toBe(false)
    expect(isEmptyForm({ ...emptyScanForm(), targetOs: 'Linux' })).toBe(false)
    expect(isEmptyForm({ ...emptyScanForm(), audit: false })).toBe(false)
  })

  it('opens the Advanced section only when it holds something', () => {
    expect(hasAdvancedValues(emptyScanForm())).toBe(false)
    expect(hasAdvancedValues({ ...emptyScanForm(), host: 'WKS001', roots: ['/a'], mappings: [{ current: '/a', original: 'C:\\' }] })).toBe(false)
    for (const part of [{ targetOs: 'Linux' as const }, { threads: '2' }, { sizeLimit: '1GB' }, { excludes: 'x' }, { audit: true }, { audit: false }]) {
      expect(hasAdvancedValues({ ...emptyScanForm(), ...part })).toBe(true)
    }
  })

  describe('reading what is stored', () => {
    it('takes nothing from a missing, empty or damaged value, or from another version', () => {
      for (const raw of [null, undefined, '', 'not json', '[]', '"text"', '42', 'null', '{}', JSON.stringify({ ...filled(), version: 2 }), JSON.stringify({ ...filled() })]) {
        expect(parseScanForm(raw)).toBeUndefined()
      }
    })

    it('ignores a stored form that holds nothing', () => {
      expect(parseScanForm(serializeScanForm(emptyScanForm()))).toBeUndefined()
    })

    it('drops what has the wrong type, field by field', () => {
      const raw = JSON.stringify({
        version: 1,
        host: 'WKS001',
        roots: ['/a', 7, null, '/b'],
        mappings: [{ current: '/a', original: 'C:\\', extra: 'x' }, { current: 1, original: 'C:\\' }, 'x', null, { current: '/b' }],
        targetOs: 'Plan9',
        threads: 8,
        sizeLimit: ['1GB'],
        excludes: { a: 1 },
        audit: 'yes'
      })
      expect(parseScanForm(raw)).toEqual({
        host: 'WKS001',
        roots: ['/a', '/b'],
        mappings: [{ current: '/a', original: 'C:\\' }],
        targetOs: 'auto',
        threads: '',
        sizeLimit: '',
        excludes: '',
        audit: null
      })
    })

    it('starts with one empty evidence directory when the stored ones are unusable', () => {
      expect(parseScanForm(JSON.stringify({ version: 1, host: 'WKS001', roots: 'oops' }))?.roots).toEqual([''])
      expect(parseScanForm(JSON.stringify({ version: 1, host: 'WKS001', roots: [] }))?.roots).toEqual([''])
    })
  })

  describe('in storage', () => {
    it('is written under one key, and read back by the next visit', () => {
      const { store, data } = memoryStore()
      saveScanForm(store, filled())
      expect([...data.keys()]).toEqual([SCAN_FORM_KEY])
      expect(loadScanForm(store)).toEqual(filled())
    })

    it('is removed again when the form is emptied (Clear form)', () => {
      const { store, data, calls } = memoryStore()
      saveScanForm(store, filled())
      saveScanForm(store, emptyScanForm())
      expect(data.size).toBe(0)
      expect(calls.remove).toBe(1)
      expect(loadScanForm(store)).toBeUndefined()
    })

    it('does not write anything for a form that was never filled in', () => {
      const { store, data, calls } = memoryStore()
      saveScanForm(store, emptyScanForm())
      expect(calls.set).toBe(0)
      expect(data.size).toBe(0)
    })

    it('never throws when storage cannot be read or written', () => {
      const broken: KeyValueStore = {
        getItem: () => {
          throw new Error('SecurityError')
        },
        setItem: () => {
          throw new Error('QuotaExceededError')
        },
        removeItem: () => {
          throw new Error('SecurityError')
        }
      }
      expect(loadScanForm(broken)).toBeUndefined()
      expect(() => saveScanForm(broken, filled())).not.toThrow()
      expect(() => saveScanForm(broken, emptyScanForm())).not.toThrow()
    })
  })
})

describe('THOR\'s :NOWALK suffix on an evidence directory', () => {
  it('is kept apart from the directory and given back to THOR as it was', () => {
    expect(parseRoot('/mnt/case/Sales:NOWALK')).toEqual({ path: '/mnt/case/Sales', withoutSubfolders: true })
    expect(parseRoot(' C:\\Windows\\System32:NOWALK ')).toEqual({ path: 'C:\\Windows\\System32', withoutSubfolders: true })
    expect(rootText(parseRoot('/mnt/case/Sales:NOWALK'))).toBe('/mnt/case/Sales:NOWALK')
    expect(rootText(parseRoot('/mnt/case'))).toBe('/mnt/case')
  })

  it('is only the exact suffix after a path', () => {
    expect(parseRoot(' /mnt/case ')).toEqual({ path: '/mnt/case' })
    expect(parseRoot(':NOWALK')).toEqual({ path: ':NOWALK' })
    expect(parseRoot('/mnt/x:nowalk')).toEqual({ path: '/mnt/x:nowalk' })
    expect(parseRoot('/mnt/x:NOWALK/y')).toEqual({ path: '/mnt/x:NOWALK/y' })
  })
})
