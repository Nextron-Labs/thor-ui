export interface FakeCall {
  method: string
  /** SetCPULimit: the percentage that was sent. */
  limit?: number
  /** CancelTask: the task id that was sent. */
  id?: string
}

export interface FakeTask {
  id: string
  start?: number
  element?: unknown
  canceled?: boolean
}

export interface FakeStatus {
  modules?: string[]
  currentModule?: string
  moduleStart?: number
  moduleProgress?: number
  workerTasks?: FakeTask[][]
  recentCpuWait?: number
}

export interface FakeThorCommand {
  calls: FakeCall[]
  connections: number
  dropConnection(): void
  stop(): void
}

export function startFakeThorCommand(opts: {
  socketPath: string
  env: Record<string, string | undefined>
  status?: FakeStatus | (() => FakeStatus)
  /** Whether CancelTask knows this id; if not it answers "Task not found" like THOR. */
  knownTask?: (id: string) => boolean
  delayMs?: number
  redial?: boolean
  onCall?: (call: FakeCall) => void
}): FakeThorCommand

export function encodeStatus(status: FakeStatus): Buffer
