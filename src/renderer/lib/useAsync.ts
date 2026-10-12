import { useEffect, useState, type DependencyList } from 'react'
import { cleanError } from './hooks'

export interface AsyncState<T> {
  data?: T
  error?: string
  loading: boolean
}

/** Runs an async loader whenever the dependencies change; ignores results that arrive after a newer request. */
export function useAsync<T>(load: (() => Promise<T>) | null, deps: DependencyList): AsyncState<T> {
  const [state, setState] = useState<AsyncState<T>>({ loading: !!load })
  useEffect(() => {
    if (!load) {
      setState({ loading: false })
      return
    }
    let stale = false
    setState((s) => ({ data: s.data, loading: true }))
    load().then(
      (data) => !stale && setState({ data, loading: false }),
      (e) => !stale && setState({ error: cleanError(e), loading: false })
    )
    return () => {
      stale = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return state
}
