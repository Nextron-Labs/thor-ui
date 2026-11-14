import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQuitGuard } from '../src/main/quitGuard'

/** A guard over a number of active scans that the test changes, and the answer the user gives. */
function harness(active: number, answer: () => Promise<boolean>) {
  const state = { active, asked: 0, cancelled: 0, exited: 0 }
  const guard = createQuitGuard({
    activeCount: () => state.active,
    ask: () => {
      state.asked++
      return answer()
    },
    cancelAll: () => {
      state.cancelled++
    },
    exit: () => {
      state.exited++
    },
    pollMs: 10
  })
  return { state, guard }
}

const settle = () => new Promise((r) => setTimeout(r, 0))

describe('closing the window or quitting while scans run', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('lets the application close at once when no scan runs, without asking', () => {
    const { state, guard } = harness(0, async () => true)
    expect(guard.allow()).toBe(true)
    expect(state.asked).toBe(0)
  })

  it('asks once, however often the user tries to leave while the question is open', async () => {
    let answer!: (v: boolean) => void
    const { state, guard } = harness(2, () => new Promise((r) => (answer = r)))
    expect(guard.allow()).toBe(false)
    expect(guard.allow()).toBe(false) // the close button, then Quit
    expect(state.asked).toBe(1)
    answer(false)
    await settle()
  })

  it('keeps everything as it is for "Keep open", and asks again the next time', async () => {
    const { state, guard } = harness(1, async () => false)
    expect(guard.allow()).toBe(false)
    await settle()
    expect(state.cancelled).toBe(0)
    expect(state.exited).toBe(0)
    expect(guard.allow()).toBe(false)
    expect(state.asked).toBe(2)
  })

  it('cancels every scan for "Cancel scans and exit" and leaves only when the last one has ended', async () => {
    vi.useFakeTimers()
    const { state, guard } = harness(2, async () => true)
    expect(guard.allow()).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(state.cancelled).toBe(1)
    await vi.advanceTimersByTimeAsync(50)
    expect(state.exited).toBe(0) // still cancelling
    // Trying to leave again meanwhile neither asks again nor closes while THOR is still stopping.
    expect(guard.allow()).toBe(false)
    expect(state.asked).toBe(1)
    state.active = 0
    await vi.advanceTimersByTimeAsync(10)
    expect(state.exited).toBe(1)
    // The quit that exit() starts goes through.
    expect(guard.allow()).toBe(true)
    await vi.advanceTimersByTimeAsync(100)
    expect(state.exited).toBe(1)
  })

  it('treats a question that could not be shown as "Keep open"', async () => {
    const { state, guard } = harness(1, async () => {
      throw new Error('no dialog')
    })
    expect(guard.allow()).toBe(false)
    await settle()
    expect(state.cancelled).toBe(0)
    expect(state.exited).toBe(0)
  })

  it('needs no answer when the scans end while the question is open', async () => {
    let answer!: (v: boolean) => void
    const { state, guard } = harness(1, () => new Promise((r) => (answer = r)))
    expect(guard.allow()).toBe(false)
    state.active = 0
    expect(guard.allow()).toBe(true)
    answer(false)
    await settle()
  })
})

// Audit 2026-11-12, wave 4.2 (M-28): changes the page has not saved are asked about before the application closes.
describe('closing the window or quitting with unsaved changes', () => {
  function unsavedHarness(o: { active?: number; unsaved?: string; discard: boolean; cancel?: boolean }) {
    const state = { active: o.active ?? 0, unsaved: o.unsaved as string | undefined, askedUnsaved: 0, asked: 0, exited: 0, cancelled: 0 }
    const guard = createQuitGuard({
      activeCount: () => state.active,
      ask: async () => {
        state.asked++
        return !!o.cancel
      },
      cancelAll: () => {
        state.cancelled++
        state.active = 0
      },
      exit: () => {
        state.exited++
      },
      unsaved: () => state.unsaved,
      askUnsaved: async () => {
        state.askedUnsaved++
        return o.discard
      },
      pollMs: 10
    })
    return { state, guard }
  }

  it('asks first, and "Keep editing" keeps the window open', async () => {
    const { state, guard } = unsavedHarness({ unsaved: 'Settings', discard: false })
    expect(guard.allow()).toBe(false)
    expect(guard.allow()).toBe(false) // asked once while the question is open
    await settle()
    expect(state.askedUnsaved).toBe(1)
    expect(state.exited).toBe(0)
    expect(guard.discarded()).toBe(false)
    expect(guard.allow()).toBe(false) // and asked again the next time
    await settle()
    expect(state.askedUnsaved).toBe(2)
  })
  it('"Exit without saving" leaves, and is not asked again on the way out', async () => {
    const { state, guard } = unsavedHarness({ unsaved: 'Settings', discard: true })
    expect(guard.allow()).toBe(false)
    await settle()
    expect(state.exited).toBe(1)
    expect(guard.discarded()).toBe(true)
    expect(guard.allow()).toBe(true) // the quit that exit() starts
    expect(state.askedUnsaved).toBe(1)
  })
  it('with scans running, asks about the changes and then about the scans', async () => {
    const { state, guard } = unsavedHarness({ unsaved: 'The workflow “Triage”', active: 2, discard: true, cancel: false })
    expect(guard.allow()).toBe(false)
    await settle()
    await settle()
    expect(state.askedUnsaved).toBe(1)
    expect(state.asked).toBe(1)
    expect(state.exited).toBe(0)
    // "Keep open" for the scans: the application stays, so the changes are asked about again next time.
    expect(guard.discarded()).toBe(false)
  })
  it('asks nothing about changes when there are none', () => {
    const { state, guard } = unsavedHarness({ discard: false })
    expect(guard.allow()).toBe(true)
    expect(state.askedUnsaved).toBe(0)
  })
})
