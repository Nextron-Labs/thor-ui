import { describe, expect, it } from 'vitest'
import { buildReasons } from '../src/main/detail'
import { classify } from '../src/main/events'
import { FindingStore, recordKey } from '../src/main/findings'
import { handoverHtml } from '../src/main/handover'
import { evidenceParts, hasDirectionChange, hasHidden, hiddenObjectNote, visibleJson, visibleText } from '../src/shared/evidenceText'
import { middleCut, truncateMiddle } from '../src/shared/format'
import { parseFilterText, searchTerms } from '../src/shared/triage'
import { handoverFixture } from './fixtures/handover'

// The characters are built from their codes, so that none of them sits in this file.
const ch = (cp: number) => String.fromCodePoint(cp)
const RLO = ch(0x202e)
const ZWSP = ch(0x200b)
const mark = (s: string) => `${ch(0x27e8)}${s}${ch(0x27e9)}`
/** The characters a page must never show raw: controls (except line breaks where layout is kept), bidi and zero-width ones. */
const RAW_HIDDEN = new RegExp('[' + [[0x00, 0x08], [0x0b, 0x0c], [0x0e, 0x1f], [0x7f, 0x9f], [0x200b, 0x200f], [0x202a, 0x202e], [0x2066, 0x2069]].map(([a, b]) => `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`).join('') + ']', 'u')

const assessment = (p: string, extra: any = {}) => ({
  type: 'THOR assessment',
  meta: { level: 'Alert', module: 'Filescan', time: '2026-10-12T13:49:00Z' },
  message: 'Malicious file found',
  score: 90,
  subject: { type: 'file', path: p },
  reasons: [{ summary: 'A rule', signature: { score: 90, rule_name: 'R_90', kind: 'YARA Rule' }, matched: [] }],
  reason_count: 1,
  ...extra
})
function storeOf(objs: any[]) {
  const store = new FindingStore()
  let offset = 0
  for (const o of objs) {
    const raw = JSON.stringify(o)
    const ev = classify(o)
    if (ev.kind !== 'finding') throw new Error('not a finding')
    store.add(ev.row, ev.searchText, offset, raw.length, recordKey(raw), ev.hashText)
    offset += raw.length + 1
  }
  return store
}
const found = (store: FindingStore, search: string) => store.query({ offset: 0, limit: 100, search }).rows.map((r) => r.name)

describe('hidden characters in evidence text', () => {
  it('are shown as marks: the right-to-left override that makes invoice<RLO>fdp.exe read as "invoiceexe.pdf"', () => {
    expect(visibleText(`invoice${RLO}fdp.exe`)).toBe(`invoice${mark('RLO')}fdp.exe`)
    expect(visibleText(`a${ch(0)}b${ch(0x1b)}c${ch(0x7f)}d`)).toBe(`a${mark('NUL')}b${mark('ESC')}c${mark('DEL')}d`)
    expect(visibleText(`x${ZWSP}y${ch(0xfeff)}z${ch(0xad)}`)).toBe(`x${mark('ZWSP')}y${mark('BOM')}z${mark('SHY')}`)
    // Without a common short name: the code point. C1 controls and the tag characters that can spell invisible text.
    expect(visibleText(`a${ch(0x85)}b${ch(0xe0041)}`)).toBe(`a${mark('U+0085')}b${mark('U+E0041')}`)
    // Matched bytes of a ZIP header, as THOR reports them.
    expect(visibleText(`PK${ch(3)}${ch(4)}`)).toBe(`PK${mark('ETX')}${mark('EOT')}`)
  })
  it('leave ordinary text alone, including other scripts and emoji', () => {
    for (const s of ['C:\\Users\\a\\x.exe', 'Привет.txt', 'מסמך.docx', '文件.pdf', 'Müller ß', '👍🏽 ok']) {
      expect(visibleText(s)).toBe(s)
      expect(hasHidden(s)).toBe(false)
      expect(evidenceParts(s)).toEqual([{ text: s }])
    }
  })
  it('keep line breaks and tabs only where the layout is kept (excerpts), and show a lone carriage return', () => {
    expect(visibleText('a\nb\tc')).toBe(`a${mark('LF')}b${mark('TAB')}c`)
    expect(visibleText('a\r\nb\tc\rd', { keepLayout: true })).toBe(`a\nb\tc${mark('CR')}d`)
    expect(hasHidden('a\nb', { keepLayout: true })).toBe(false)
    expect(hasHidden(`a\n${ZWSP}`, { keepLayout: true })).toBe(true)
  })
  it('come in pieces for the page, each hidden character on its own', () => {
    expect(evidenceParts(`ab${RLO}cd${ZWSP}`)).toEqual([{ text: 'ab' }, { hidden: 0x202e, mark: mark('RLO') }, { text: 'cd' }, { hidden: 0x200b, mark: mark('ZWSP') }])
  })
  it('tell a change of reading direction from an invisible character, for the note on a name', () => {
    expect(hasDirectionChange(`a${RLO}b`)).toBe(true)
    expect(hasDirectionChange(`a${ZWSP}b`)).toBe(false)
    expect(hiddenObjectNote(['plain.exe', undefined])).toBeUndefined()
    expect(hiddenObjectNote([`invoice${RLO}fdp.exe`])).toMatch(/reading direction/)
    expect(hiddenObjectNote(['x.exe', `/ev/a${ZWSP}b/x.exe`])).toMatch(/not visible/)
  })
  it('are JSON escapes in a raw record, which stays valid JSON with the same content', () => {
    const record = JSON.stringify({ path: `invoice${RLO}fdp.exe`, tag: `x${ch(0xe0041)}`, nul: `a${ch(0)}` }, null, 2)
    const shown = visibleJson(record)
    expect(shown).toContain('invoice\\u202efdp.exe')
    expect(shown).not.toMatch(RAW_HIDDEN)
    expect(JSON.parse(shown)).toEqual(JSON.parse(record))
    expect(shown.split('\n').length).toBe(record.split('\n').length)
  })
})

describe('what is shown is what is searched', () => {
  const store = storeOf([assessment(`/ev/invoice${RLO}fdp.exe`), assessment(`/ev/report${ZWSP}.pdf`), assessment('/ev/plain.exe')])
  it('finds the disguised file by its stored text and by its marks, not by the order it was disguised as', () => {
    expect(found(store, 'fdp.exe')).toEqual([`invoice${RLO}fdp.exe`])
    expect(found(store, 'exe.pdf')).toEqual([])
    expect(found(store, mark('RLO'))).toEqual([`invoice${RLO}fdp.exe`])
    expect(found(store, `invoice${mark('rlo')}fdp`)).toEqual([`invoice${RLO}fdp.exe`])
    // A search typed or pasted with the character itself is folded the same way.
    expect(found(store, `invoice${RLO}fdp`)).toEqual([`invoice${RLO}fdp.exe`])
    expect(found(store, 'report.pdf')).toEqual([])
    expect(found(store, `report${mark('ZWSP')}.pdf`)).toEqual([`report${ZWSP}.pdf`])
  })
  it('splits words on any white space before folding, so a pasted tab is not a mark', () => {
    expect(searchTerms('a\tb  C')).toEqual(['a', 'b', 'c'])
  })
  it('hides a finding with a filter made from its name as the page shows it', () => {
    const shown = visibleText(`invoice${RLO}fdp.exe`)
    const parsed = parseFilterText(`${shown}\nMalicious file found`)
    expect(parsed).toMatchObject({ ok: true, parts: [shown, 'Malicious file found'] })
    const s = storeOf([assessment(`/ev/invoice${RLO}fdp.exe`), assessment('/ev/plain.exe')])
    const r = s.addFilter(shown, 'f1', '2026-11-13T00:00:00Z')
    expect(r.ok && r.newlyHidden).toBe(1)
  })
  it('searches the reasons of a finding the same way', () => {
    const obj = { reasons: [{ summary: 'one', matched: [{ data: { data: `e${ch(0)}v${ch(0)}i${ch(0)}l` } }] }, { summary: 'two', matched: [] }] }
    expect(buildReasons(obj, { search: `e${mark('NUL')}v`, offset: 0, limit: 10 }).filtered).toBe(1)
    expect(buildReasons(obj, { search: 'evil', offset: 0, limit: 10 }).filtered).toBe(0)
  })
})

describe('the handover', () => {
  it('shows hidden characters as marks and never raw, in names, paths, matches, excerpts and the raw record', () => {
    const h = handoverFixture()
    const f = h.findings[0]
    const record = JSON.parse(JSON.stringify(f.record))
    record.subject.path = `C:\\Users\\a\\invoice${RLO}fdp.exe`
    record.reasons[0].matched[0].data.data = `PK${ch(3)}${ch(4)}`
    record.subject.content.elements[0].data.data = `line one\r\nline two${ZWSP}`
    const ev = classify(record)
    if (ev.kind !== 'finding') throw new Error('not a finding')
    h.findings[0] = { ...f, record, row: { ...f.row, ...ev.row, seq: f.row.seq } }
    const html = handoverHtml(h)
    expect(html).not.toMatch(RAW_HIDDEN)
    expect(html).toContain(`invoice${mark('RLO')}fdp.exe`)
    expect(html).toContain(`PK${mark('ETX')}${mark('EOT')}`)
    expect(html).toContain(`line one\nline two${mark('ZWSP')}`)
    expect(html).toContain('invoice\\u202efdp.exe') // the raw record: JSON escapes
    expect(html).toMatch(/reading direction/)
  })
})

describe('a path shortened in the middle', () => {
  it('is cut the same way for characters and for pieces', () => {
    const p = '/mnt/evidence/Users/someone/AppData/Local/Temp/folder/inner/payload.exe'
    for (const n of [5, 12, 22, 30, 48, 80]) {
      const cut = middleCut(p.length, n, (i) => p[i] === '/')
      expect(cut ? p.slice(0, cut.head) + '…' + p.slice(cut.tailStart) : p).toBe(truncateMiddle(p, n))
    }
  })
})
