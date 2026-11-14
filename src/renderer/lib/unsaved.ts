import { useEffect } from 'react'

/** What the page has not saved right now; one page at a time can have unsaved changes. */
let current: string | undefined

/** A reload (or any other unload the quit guard does not see) is held while something is unsaved; the main process asks. */
const holdUnload = (e: BeforeUnloadEvent) => {
  if (!current) return
  e.preventDefault()
  e.returnValue = ''
}

/**
 * Tells the main process what this page has not saved, while it has not ("Settings", "The workflow “Triage”"). Closing the window,
 * quitting and reloading then ask first (audit M-28); navigating inside the application is held by the page's own leave guard.
 */
export function useUnsavedWork(what: string | undefined) {
  useEffect(() => {
    if (!what) return
    current = what
    window.addEventListener('beforeunload', holdUnload)
    void window.lab.setUnsaved(what).catch(() => undefined)
    return () => {
      window.removeEventListener('beforeunload', holdUnload)
      if (current !== what) return
      current = undefined
      void window.lab.setUnsaved(undefined).catch(() => undefined)
    }
  }, [what])
}
