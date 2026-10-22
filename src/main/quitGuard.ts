/**
 * Every scan is a THOR process of its own: closing the window or quitting the application while one runs would leave it running where
 * nobody can see or stop it. So both ask first, the window's close button as well as Quit. The question is asked once however many
 * ways the user tries to leave while it is open; "Keep open" changes nothing, "Cancel scans and exit" cancels every scan and leaves
 * when the last one has ended (cancelling escalates to a kill, so that does not take long).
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
}

export interface QuitGuard {
  /** Whether closing the window or quitting may go ahead now. When it may not, the user is asked (if that is not already happening). */
  allow(): boolean
}

export function createQuitGuard(deps: QuitGuardDeps): QuitGuard {
  let asking = false
  let leaving = false

  const leave = () => {
    deps.cancelAll()
    const wait = setInterval(() => {
      if (deps.activeCount() > 0) return
      clearInterval(wait)
      deps.exit()
    }, deps.pollMs ?? 300)
  }

  return {
    allow() {
      if (deps.activeCount() === 0) return true
      // The scans are being cancelled: the application leaves by itself when they have ended, not before.
      if (leaving) return false
      if (!asking) {
        asking = true
        deps
          .ask(deps.activeCount())
          .catch(() => false)
          .then((cancel) => {
            asking = false
            if (!cancel) return
            leaving = true
            leave()
          })
      }
      return false
    }
  }
}
