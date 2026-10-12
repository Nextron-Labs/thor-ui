/**
 * The few protobuf messages of THOR's command service (thor.CommandService, proto/command.proto of the ThorCommand library),
 * written by hand so the application needs no protobuf or gRPC package:
 *   CPULimit { uint32 Limit = 1 }            CancelTaskRequest { string ID = 1 }          Empty {}
 *   StatusReport { repeated string Modules = 1; string CurrentModule = 2; int64 ModuleStart = 3; double ModuleProgress = 4;
 *                  repeated TaskStack WorkerTasks = 5; double RecentCpuWaitPercentage = 6 }
 *   TaskStack { repeated Task Tasks = 1 }    Task { string ID = 1; int64 Start = 2; bytes Element = 3; bool Canceled = 4 }
 */

export interface CommandTask {
  id: string
  /** Seconds since the epoch. */
  start: number
  /** The element as THOR's JSON log object (parsed when it is JSON). */
  element: unknown
  canceled: boolean
}

export interface CommandStatus {
  modules: string[]
  currentModule: string
  /** Seconds since the epoch. */
  moduleStart: number
  /** 0..1 */
  moduleProgress: number
  /** One stack per worker; the last task of a stack is the one running now. */
  workerTasks: CommandTask[][]
  /** Share of the last minute spent waiting for CPU allowance, 0..1. */
  recentCpuWait: number
}

export function varint(n: number | bigint): Buffer {
  let v = BigInt(n)
  const out: number[] = []
  while (v > 127n) {
    out.push(Number(v & 127n) | 128)
    v >>= 7n
  }
  out.push(Number(v))
  return Buffer.from(out)
}

const key = (field: number, wire: number) => varint((field << 3) | wire)

export const encodeCpuLimit = (percent: number): Buffer => (percent > 0 ? Buffer.concat([key(1, 0), varint(Math.floor(percent))]) : Buffer.alloc(0))

export function encodeCancelTask(id: string): Buffer {
  const b = Buffer.from(id, 'utf8')
  return id ? Buffer.concat([key(1, 2), varint(b.length), b]) : Buffer.alloc(0)
}

/** gRPC message framing: one flag byte (not compressed) and a big-endian length. */
export function frame(message: Buffer): Buffer {
  const head = Buffer.alloc(5)
  head.writeUInt32BE(message.length, 1)
  return Buffer.concat([head, message])
}

/** The first message of a gRPC response body (every call of this service answers with exactly one). */
export function unframe(body: Buffer): Buffer {
  if (body.length === 0) return Buffer.alloc(0)
  if (body.length < 5) throw new Error('truncated gRPC message')
  if (body[0] !== 0) throw new Error('compressed gRPC messages are not supported')
  const len = body.readUInt32BE(1)
  if (body.length < 5 + len) throw new Error('truncated gRPC message')
  return body.subarray(5, 5 + len)
}

type Field = { field: number; wire: 0; value: bigint } | { field: number; wire: 1; value: Buffer } | { field: number; wire: 2; value: Buffer } | { field: number; wire: 5; value: Buffer }

function* fields(buf: Buffer): Generator<Field> {
  let i = 0
  const readVarint = () => {
    let r = 0n
    let shift = 0n
    for (;;) {
      if (i >= buf.length) throw new Error('truncated protobuf message')
      const b = buf[i++]
      r |= BigInt(b & 127) << shift
      if (!(b & 128)) return r
      shift += 7n
      if (shift > 70n) throw new Error('malformed protobuf varint')
    }
  }
  while (i < buf.length) {
    const tag = Number(readVarint())
    const field = tag >> 3
    const wire = tag & 7
    if (wire === 0) yield { field, wire, value: readVarint() }
    else if (wire === 1 || wire === 5) {
      const n = wire === 1 ? 8 : 4
      if (i + n > buf.length) throw new Error('truncated protobuf message')
      yield { field, wire, value: buf.subarray(i, i + n) }
      i += n
    } else if (wire === 2) {
      const n = Number(readVarint())
      if (i + n > buf.length) throw new Error('truncated protobuf message')
      yield { field, wire, value: buf.subarray(i, i + n) }
      i += n
    } else throw new Error(`unsupported protobuf wire type ${wire}`)
  }
}

const text = (b: Buffer) => b.toString('utf8')

function decodeTask(buf: Buffer): CommandTask {
  const t: CommandTask = { id: '', start: 0, element: undefined, canceled: false }
  for (const f of fields(buf)) {
    if (f.field === 1 && f.wire === 2) t.id = text(f.value)
    else if (f.field === 2 && f.wire === 0) t.start = Number(f.value)
    else if (f.field === 3 && f.wire === 2) {
      const s = text(f.value)
      try {
        t.element = JSON.parse(s)
      } catch {
        t.element = s
      }
    } else if (f.field === 4 && f.wire === 0) t.canceled = f.value !== 0n
  }
  return t
}

/** Unknown fields are skipped, so a newer THOR that adds fields keeps working. */
export function decodeStatus(buf: Buffer): CommandStatus {
  const s: CommandStatus = { modules: [], currentModule: '', moduleStart: 0, moduleProgress: 0, workerTasks: [], recentCpuWait: 0 }
  for (const f of fields(buf)) {
    if (f.field === 1 && f.wire === 2) s.modules.push(text(f.value))
    else if (f.field === 2 && f.wire === 2) s.currentModule = text(f.value)
    else if (f.field === 3 && f.wire === 0) s.moduleStart = Number(f.value)
    else if (f.field === 4 && f.wire === 1) s.moduleProgress = f.value.readDoubleLE(0)
    else if (f.field === 5 && f.wire === 2) {
      const stack: CommandTask[] = []
      for (const inner of fields(f.value)) if (inner.field === 1 && inner.wire === 2) stack.push(decodeTask(inner.value))
      s.workerTasks.push(stack)
    } else if (f.field === 6 && f.wire === 1) s.recentCpuWait = f.value.readDoubleLE(0)
  }
  return s
}
