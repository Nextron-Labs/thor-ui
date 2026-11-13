import fs from 'node:fs'

export interface TailHandlers {
  /** `offset` and `length` locate the record (without its line ending) in the file, in bytes. */
  onRecord(obj: unknown, raw: string, offset: number, length: number): void
  /** A complete (newline-terminated) line that is not valid JSON. */
  onMalformed(raw: string, offset: number): void
  /** The file was replaced or truncated and is being re-read from the start; discard data derived from it. */
  onReset?(): void
}

/** A line longer than this is not kept in memory: it is reported as malformed and skipped (THOR's records are far smaller). */
export const MAX_LINE_BYTES = 64 * 1024 * 1024
/** How much of a skipped line is kept for the report. */
const EXCERPT_BYTES = 500

/**
 * Incremental JSON Lines reader. Tracks a byte offset, buffers a partial last line, tolerates a not-yet-existing file, and detects
 * truncation/replacement. Call poll() on fs.watch hints and on a timer; poll() is idempotent.
 *
 * Lines are split on the newline byte before anything is decoded (UTF-8 never uses that byte inside a character), so the offset of every
 * record is exact even after a byte that is not valid UTF-8, a character split across two reads costs nothing, and a long line is searched
 * once, not again with every read. A UTF-8 byte order mark at the start of the file is skipped.
 *
 * A poll() that arrives while a read is in progress does not return early: that read may have looked at the file before what the
 * caller wants read was written (on Linux a file watcher fires on every write, so this is the normal case at the end of a scan).
 * It asks for one more pass and resolves when a pass that started after the call has finished.
 */
export class JsonlTailer {
  private offset = 0
  /** The bytes of the line that has not ended yet, as read (copies: the read buffer is reused). */
  private parts: Buffer[] = []
  private partsLen = 0
  /** File offset of the first byte of that line. */
  private lineStart = 0
  /** That line passed MAX_LINE_BYTES: only its start is kept, for the report. */
  private overlong = false
  private ino: number | undefined
  private running?: Promise<void>
  private again = false
  /** Number of times the file was replaced/truncated and re-read from the start. */
  resets = 0

  constructor(
    private file: string,
    private h: TailHandlers
  ) {}

  get bytesRead() {
    return this.offset
  }

  /** Unterminated trailing data, if any (surfaced as an issue after the writer has exited). */
  get partial(): string {
    return this.partsLen ? Buffer.concat(this.parts).toString('utf8') : ''
  }

  poll(): Promise<void> {
    if (this.running) {
      this.again = true
      return this.running
    }
    this.running = this.drain().finally(() => {
      this.running = undefined
    })
    return this.running
  }

  /** Reads until nobody asked for another pass while the last one ran. */
  private async drain(): Promise<void> {
    do {
      this.again = false
      await this.readNew()
    } while (this.again)
  }

  private async readNew(): Promise<void> {
    let fh: fs.promises.FileHandle
    try {
      fh = await fs.promises.open(this.file, 'r')
    } catch (e: any) {
      if (e.code === 'ENOENT') return
      throw e
    }
    try {
      const st = await fh.stat()
      if ((this.ino !== undefined && st.ino !== this.ino) || st.size < this.offset) {
        this.reset()
      }
      this.ino = st.ino
      const buf = Buffer.allocUnsafe(1 << 20)
      while (this.offset < st.size) {
        const { bytesRead } = await fh.read(buf, 0, buf.length, this.offset)
        if (bytesRead === 0) break
        const chunkStart = this.offset
        this.offset += bytesRead
        this.consume(buf.subarray(0, bytesRead), chunkStart)
      }
    } finally {
      await fh.close()
    }
  }

  private reset() {
    this.offset = 0
    this.parts = []
    this.partsLen = 0
    this.lineStart = 0
    this.overlong = false
    this.resets++
    this.h.onReset?.()
  }

  private consume(chunk: Buffer, chunkStart: number) {
    let pos = 0
    while (pos < chunk.length) {
      const nl = chunk.indexOf(0x0a, pos)
      if (nl < 0) {
        this.hold(chunk.subarray(pos))
        return
      }
      const piece = chunk.subarray(pos, nl)
      const offset = this.lineStart
      const overlong = this.overlong
      const line = this.partsLen ? Buffer.concat([...this.parts, ...(overlong ? [] : [piece])]) : piece
      this.parts = []
      this.partsLen = 0
      this.overlong = false
      this.lineStart = chunkStart + nl + 1
      pos = nl + 1
      if (overlong) this.h.onMalformed(`${line.toString('utf8')}… (a line of more than ${MAX_LINE_BYTES} bytes; skipped)`, offset)
      else this.line(line, offset)
    }
  }

  /** Keeps the start of a line that continues in the next read. */
  private hold(piece: Buffer) {
    if (this.overlong || !piece.length) return
    if (this.partsLen + piece.length > MAX_LINE_BYTES) {
      const start = this.partsLen ? Buffer.concat(this.parts) : Buffer.from(piece)
      this.parts = [Buffer.from(start.subarray(0, EXCERPT_BYTES))]
      this.partsLen = this.parts[0].length
      this.overlong = true
      return
    }
    this.parts.push(Buffer.from(piece))
    this.partsLen += piece.length
  }

  private line(bytes: Buffer, offset: number) {
    // A byte order mark at the very start (an editor or a copy tool put it there) is not part of the first record.
    if (offset === 0 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      bytes = bytes.subarray(3)
      offset = 3
    }
    if (bytes.length && bytes[bytes.length - 1] === 0x0d) bytes = bytes.subarray(0, bytes.length - 1)
    const text = bytes.toString('utf8')
    if (!text.trim()) return
    let obj: unknown
    try {
      obj = JSON.parse(text)
    } catch {
      this.h.onMalformed(text, offset)
      return
    }
    this.h.onRecord(obj, text, offset, bytes.length)
  }
}
