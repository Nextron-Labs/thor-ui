import { useCallback, useEffect, useRef, useState } from 'react'
import type { FindingQuery, FindingRow } from '../../shared/types'

export const PAGE = 100
export type BaseQuery = Omit<FindingQuery, 'offset' | 'limit' | 'upTo'>

interface Data {
  key: string
  pages: Map<number, FindingRow[]>
  filtered: number
  snapshotTotal: number
  modules: string[]
  ready: boolean
}

/**
 * Pages of one query, fetched on demand from the main process. Sorting, filtering and searching run over the
 * complete run there; this hook only caches the pages the viewport asks for. `upTo` freezes the list so that
 * findings arriving while the user reads do not move rows.
 */
export function useFindingPages(runId: string, base: BaseQuery, upTo: number) {
  const key = [runId, base.severity, base.module, base.search, base.sort, base.dir, upTo].join('\u0001')
  const [data, setData] = useState<Data>({ key: '', pages: new Map(), filtered: 0, snapshotTotal: 0, modules: [], ready: false })
  const keyRef = useRef(key)
  keyRef.current = key
  const baseRef = useRef(base)
  baseRef.current = base
  const inflight = useRef(new Set<string>())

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
          setData((d) => {
            if (keyRef.current !== k) return d
            const pages = d.key === k ? new Map(d.pages) : new Map<number, FindingRow[]>()
            pages.set(page, res.rows)
            return { key: k, pages, filtered: res.filtered, snapshotTotal: res.snapshotTotal, modules: res.modules, ready: true }
          })
        })
        .catch(() => inflight.current.delete(id))
    },
    [runId, upTo]
  )

  useEffect(() => {
    load(0)
  }, [key, load])

  const current = data.key === key
  const getRow = useCallback((i: number) => (current ? data.pages.get(Math.floor(i / PAGE))?.[i % PAGE] : undefined), [current, data.pages])
  const ensure = useCallback(
    (first: number, last: number) => {
      for (let p = Math.floor(Math.max(0, first) / PAGE); p <= Math.floor(Math.max(0, last) / PAGE); p++) {
        if (!(data.key === keyRef.current && data.pages.has(p))) load(p)
      }
    },
    [data, load]
  )
  return { getRow, ensure, filtered: data.filtered, snapshotTotal: data.snapshotTotal, modules: data.modules, ready: data.ready, loading: !current }
}
