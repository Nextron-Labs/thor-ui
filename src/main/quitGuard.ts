/**
 * Every scan is a THOR process of its own: closing the window or quitting the application while one runs would leave it running where
 * nobody can see or stop it. So both ask first, the window's close button as well as Quit. The question is asked once however many
 * ways the user tries to leave while it is open; "Keep open" changes nothing, "Cancel scans and exit" cancels every scan and leaves
 * when the last one has ended (cancelling escalates to a kill, so that does not take long).
 *
 * Before that: changes the page has not saved (Settings, a workflow in the editor) are asked about first, "Keep editing" or "Exit without
 * saving" (audit M-28). They used to be lost without a word on close, quit or reload.
 */
export interface QuitGuardDeps {
  /** Scans that are starting, running or being cancelled. */
  activeCount(): number
  /** Asks the user; resolves true for "Cancel scans and exit". */
  ask(active: number): Promise<boolean>
  cancelAll(): void
  /** Leaves the application. Called once, when nothing runs any more. */
  exit(): void
  /** How often to look whether the cancelled scans have ended. */
  pollMs?: number
  /** What the page has not saved ("Settings", "The workflow “Triage”"), or undefined. */
  unsaved?(): string | undefined
  /** Asks about the unsaved changes; resolves true for "Exit without saving". */
  askUnsaved?(what: string): Promise<boolean>
}

export interface QuitGuard {
  /** Whether closing the window or quitting may go ahead now. When it may not, the user is asked (if that is not already happening). */
  allow(): boolean
  /** The person chose to leave without saving: the page's own question on unload is answered with that too. */
  discarded(): boolean
}

export function createQuitGuard(deps: QuitGuardDeps): QuitGuard {
  let asking = false
  let leaving = false
  // "Exit without saving" was chosen for what is unsaved now; it holds until the application stays open after all.
  let discarded = false

  const leave = () => {
    deps.cancelAll()
    const wait = setInterval(() => {
      if (deps.activeCount() > 0) return
      clearInterval(wait)
      deps.exit()
    }, deps.pollMs ?? 300)
  }

  const allow = (): boolean => {
    // The scans are being cancelled: the application leaves by itself when they have ended, not before (the quit that starts then goes through).
    if (leaving) return deps.activeCount() === 0
    const unsaved = deps.unsaved?.()
    if (unsaved && !discarded && deps.askUnsaved) {
      if (asking) return false
      asking = true
      deps
        .askUnsaved(unsaved)
        .catch(() => false)
        .then((discard) => {
          asking = false
          if (!discard) return
          discarded = true
          // On to the question about scans, if any run; otherwise out.
          if (allow()) deps.exit()
        })
      return false
    }
    if (deps.activeCount() === 0) return true
    if (asking) return false
    asking = true
    deps
      .ask(deps.activeCount())
      .catch(() => false)
      .then((cancel) => {
        asking = false
        if (!cancel) {
          // The application stays open: what is unsaved is asked about again the next time.
          discarded = false
          return
        }
        leaving = true
        leave()
      })
    return false
  }
  return { allow, discarded: () => discarded }
}
