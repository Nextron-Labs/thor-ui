/**
 * Every scan is a THOR process of its own: closing the window or quitting the application while one runs would leave it running where
 * nobody can see or stop it. So both ask first, the window's close button as well as Quit. The question is asked once however many
 * ways the user tries to leave while it is open; "Keep open" changes nothing, "Cancel scans and exit" cancels every scan and leaves
 * when the last one has ended (cancelling escalates to a kill, so that does not take long).
 *
 * Before that: changes the page has not saved (Settings, a workflow in the editor) are asked about first, "Keep editing" or "Exit without
 * saving" (audit M-28). They used to be lost without a word on close, quit or reload.
 *
 * Workflow runs that wait for the person hold what they set up (a mounted image) until they go on: the question names them, and offers to
 * stop them too (audit L-59). Leaving waits for what was stopped, but not for ever: a cleanup command that hangs kept the application open
 * with no way out but killing it (audit M-44). After a while, and whenever the person tries to leave again meanwhile, "Exit now" is offered.
 */
export interface QuitGuardDeps {
  /** Scans, workflow runs and thor-util that are at work (starting, running, stopping, cleaning up). */
  activeCount(): number
  /** Workflow runs that wait for the person (a decision, the choice of items). Asked about, not waited for. */
  waitingCount?(): number
  /**
   * Asks the user. Resolves true to stop what runs (and what waits) and leave when it has ended; 'leave' to leave at once, the runs that
   * wait staying as they are (offered only when nothing runs); false to keep the application open.
   */
  ask(active: number, waiting: number): Promise<boolean | 'leave'>
  /** Stops everything at work, and with `waiting` the runs that wait for the person too. Nothing new starts afterwards. */
  cancelAll(waiting: boolean): void
  /** Leaves the application. Called once, when nothing runs any more. */
  exit(): void
  /** How often to look whether the cancelled scans have ended. */
  pollMs?: number
  /** What the page has not saved ("Settings", "The workflow “Triage”"), or undefined. */
  unsaved?(): string | undefined
  /** Asks about the unsaved changes; resolves true for "Exit without saving". */
  askUnsaved?(what: string): Promise<boolean>
  /** Asks, while leaving, whether to exit although something has not ended yet; resolves true for "Exit now". */
  askStillStopping?(active: number): Promise<boolean>
  /** Ends whatever still runs, at once, and leaves (Exit now). */
  forceExit?(): void
  /** How long leaving waits before it offers Exit now. */
  stillStoppingMs?: number
}

export interface QuitGuard {
  /** Whether closing the window or quitting may go ahead now. When it may not, the user is asked (if that is not already happening). */
  allow(): boolean
  /** The person chose to leave without saving: the page's own question on unload is answered with that too. */
  discarded(): boolean
  /** The application is on its way out: nothing new is started (a scan started now kept it open, audit M-44). */
  leaving(): boolean
}

export function createQuitGuard(deps: QuitGuardDeps): QuitGuard {
  let asking = false
  let leaving = false
  // Exit now was chosen: the quit goes through, whatever still runs.
  let forced = false
  // 'Exit' with runs that wait: they are not asked about again on the way out.
  let leaveWaiting = false
  // "Exit without saving" was chosen for what is unsaved now; it holds until the application stays open after all.
  let discarded = false

  /** Exit now, after the wait or on another attempt to leave. Keep waiting changes nothing. */
  const askStill = () => {
    if (asking || forced || !deps.askStillStopping || !deps.forceExit) return
    asking = true
    deps
      .askStillStopping(deps.activeCount())
      .catch(() => false)
      .then((now) => {
        asking = false
        // It may have ended while the question was open: then the poll has left already.
        if (!now || deps.activeCount() === 0) return
        forced = true
        deps.forceExit!()
      })
  }

  const leave = (waiting: boolean) => {
    deps.cancelAll(waiting)
    const wait = setInterval(() => {
      if (deps.activeCount() > 0) return
      clearInterval(wait)
      clearTimeout(still)
      deps.exit()
    }, deps.pollMs ?? 300)
    const still = setTimeout(() => {
      if (deps.activeCount() > 0) askStill()
    }, deps.stillStoppingMs ?? 15_000)
  }

  const allow = (): boolean => {
    if (forced) return true
    // Everything is being stopped: the application leaves by itself when it has ended, not before (the quit that starts then goes through).
    // Trying to leave again meanwhile offers Exit now instead of doing nothing.
    if (leaving) {
      if (deps.activeCount() === 0) return true
      askStill()
      return false
    }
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
    const active = deps.activeCount()
    const waiting = leaveWaiting ? 0 : (deps.waitingCount?.() ?? 0)
    if (active === 0 && waiting === 0) return true
    if (asking) return false
    asking = true
    deps
      .ask(active, waiting)
      .catch(() => false as const)
      .then((choice) => {
        asking = false
        if (choice === 'leave') {
          leaveWaiting = true
          if (allow()) deps.exit()
          return
        }
        if (!choice) {
          // The application stays open: what is unsaved is asked about again the next time.
          discarded = false
          return
        }
        leaving = true
        leave(waiting > 0)
      })
    return false
  }
  return { allow, discarded: () => discarded, leaving: () => leaving }
}
