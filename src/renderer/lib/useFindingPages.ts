import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FindingQuery, FindingRow } from '../../shared/types'
import { cleanError } from './hooks'

export const PAGE = 100
export type BaseQuery = Omit<FindingQuery, 'offset' | 'limit' | 'upTo'>

type Pages = Map<number, FindingRow[]>
const NONE: Pages = new Map()

interface Data {
  /** What is listed: the query and its snapshot. Another list starts empty. */
  list: string
  /** The query and the revision of the reader's decisions the pages were read at. */
  key: string
  pages: Pages
  /** Pages of the same list from an older revision. They stay on screen until the new ones arrive, so a mark or a filter does not blank the list. */
  stale: Pages
  filtered: number
  snapshotTotal: number
  modules: string[]
  relevant: number
  hidden: number
  ready: boolean
}

const EMPTY: Data = { list: '', key: '', pages: NONE, stale: NONE, filtered: 0, snapshotTotal: 0, modules: [], relevant: 0, hidden: 0, ready: false }

/**
 * Pages of one query, fetched on demand from the main process. Sorting, filtering, searching and the reader's decisions (hidden and relevant
 * findings) run over the complete run there; this hook only caches the pages the viewport asks for. `upTo` freezes the list so that findings
 * arriving while the user reads do not move rows. `rev` is the revision of the decisions: when it changes the list is read again, and the
 * rows that were on screen stay until their pages are replaced.
 */
export function useFindingPages(runId: string, base: BaseQuery, upTo: number, rev: number) {
  // The list is the query; the snapshot and the decisions are versions of it. "Show new findings" and a decision read the same list
  // again, keeping its rows on screen (and its length) until the new pages are there, so the reader is not thrown back to the top.
  const list = [runId, base.severity, base.module, base.search, base.sort, base.dir, base.relevantOnly ? 1 : 0, base.withNotes ? 1 : 0, base.hiddenBy ?? '', base.rule ?? '', base.hiddenByRule ?? ''].join('\u0001')
  const key = `${list}\u0002${rev}\u0002${upTo}\u0002${base.firstAsOf ?? ''}`
  const [data, setData] = useState<Data>(EMPTY)
  const keyRef = useRef(key)
  keyRef.current = key
  const listRef = useRef(list)
  const baseRef = useRef(base)
  baseRef.current = base
  const inflight = useRef(new Set<string>())
  /** The pages the grid asked for last, so that a new revision reads those first and not only the top. */
  const range = useRef<[number, number]>([0, 0])
  /** Why the last page could not be read: placeholder rows that never fill in are said, with a way to try again (audit L-74). */
  const [loadError, setLoadError] = useState<string>()

  const load = useCallback(
    (page: number) => {
      const k = keyRef.current
      const id = `${k}#${page}`
      if (inflight.current.has(id)) return
      inflight.current.add(id)
      window.lab
        .findings(runId, { ...baseRef.current, upTo, offset: page * PAGE, limit: PAGE })
        .then((res) => {
          inflight.current.delete(id)
          setLoadError(undefined)
          setData((d) => {
            if (keyRef.current !== k) return d
            const meta = { filtered: res.filtered, snapshotTotal: res.snapshotTotal, modules: res.modules, relevant: res.relevant, hidden: res.hidden, ready: true }
            if (d.key === k) {
              const pages = new Map(d.pages)
              pages.set(page, res.rows)
              return { ...d, ...meta, pages }
            }
            // The first page of this version: what was there before is kept, for the same list, until it is replaced.
            const listOf = k.slice(0, k.indexOf('\u0002'))
            const sameList = d.list === listOf
            return { ...d, ...meta, list: listOf, key: k, pages: new Map([[page, res.rows]]), stale: sameList ? new Map([...d.stale, ...d.pages]) : NONE }
          })
        })
        .catch((e) => {
          inflight.current.delete(id)
          setLoadError(cleanError(e))
        })
    },
    [runId, upTo]
  )

  useEffect(() => {
    // Another list (a new query) starts at the top; a new revision of the same list reads the part that is on screen.
    const sameList = listRef.current === list
    listRef.current = list
    const [a, b] = sameList ? range.current : [0, 0]
    const wanted = new Set<number>([0])
    for (let p = Math.floor(Math.max(0, a) / PAGE); p <= Math.floor(Math.max(0, b) / PAGE); p++) wanted.add(p)
    for (const p of wanted) load(p)
  }, [key, list, load])

  const sameList = data.list === list
  const fresh = data.key === key
  const shown = useMemo(() => {
    if (!sameList) return { now: NONE, before: NONE }
    return fresh ? { now: data.pages, before: data.stale } : { now: NONE, before: new Map([...data.stale, ...data.pages]) }
  }, [sameList, fresh, data.pages, data.stale])

  const getRow = useCallback(
    (i: number) => {
      const p = Math.floor(i / PAGE)
      return (shown.now.get(p) ?? shown.before.get(p))?.[i % PAGE]
    },
    [shown]
  )
  const ensure = useCallback(
    (first: number, last: number) => {
      range.current = [first, last]
      for (let p = Math.floor(Math.max(0, first) / PAGE); p <= Math.floor(Math.max(0, last) / PAGE); p++) {
        if (!(data.key === keyRef.current && data.pages.has(p))) load(p)
      }
    },
    [data, load]
  )
  /** Reads the pages in view again (after a page could not be read). */
  const retry = useCallback(() => {
    setLoadError(undefined)
    const [a, b] = range.current
    for (let p = Math.floor(Math.max(0, a) / PAGE); p <= Math.floor(Math.max(0, b) / PAGE); p++) load(p)
  }, [load])
  return {
    getRow,
    ensure,
    loadError,
    retry,
    filtered: sameList ? data.filtered : 0,
    snapshotTotal: data.snapshotTotal,
    modules: data.modules,
    relevant: sameList ? data.relevant : 0,
    hidden: sameList ? data.hidden : 0,
    ready: data.ready,
    loading: !sameList,
    /** Which version of the list the rows are from: it changes when the first page of a new version is there. */
    version: sameList ? data.key : ''
  }
}
