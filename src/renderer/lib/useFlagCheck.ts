import { useEffect, useState } from 'react'
import type { FlagCheck } from '../../shared/types'
import { useAsync } from './useAsync'

/** The value once it has stopped changing for `ms`. */
function useRested<T>(value: T, ms: number): T {
  const [rested, setRested] = useState(value)
  useEffect(() => {
    const t = window.setTimeout(() => setRested(value), ms)
    return () => window.clearTimeout(t)
  }, [value, ms])
  return rested
}

export interface FlagCheckView {
  /** THOR is being asked, or the text is still being typed. */
  busy: boolean
  /** THOR's answer to the text as it is now. Undefined while busy, when nothing was asked, and when the question itself failed. */
  check?: FlagCheck
}

/**
 * What THOR says to the custom flags of Settings → Advanced. THOR is asked once the text has rested for a moment (it takes a few
 * milliseconds, so this is for the typing, not for THOR), and again when `again` changes, for example when another THOR program takes
 * its place. Nothing is asked when `ask` is false: no flags, or flags that THOR UI refuses itself.
 */
export function useFlagCheck(text: string, ask: boolean, again?: unknown, ms = 450): FlagCheckView {
  const rested = useRested(text, ms)
  const wanted = ask && rested.trim() !== ''
  const answer = useAsync(wanted ? () => window.lab.checkFlags(rested) : null, [wanted, rested, again])
  const busy = (ask && text !== rested) || answer.loading
  return { busy, check: busy ? undefined : answer.data }
}
