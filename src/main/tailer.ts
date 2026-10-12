import fs from 'node:fs'
import { StringDecoder } from 'node:string_decoder'

export interface TailHandlers {
  /** `offset` and `length` locate the record (without its line ending) in the file, in bytes. */
  onRecord(obj: unknown, raw: string, offset: number, length: number): void
  /** A complete (newline-terminated) line that is not valid JSON. */
  onMalformed(raw: string, offset: number): void
  /** The file was replaced or truncated and is being re-read from the start; discard data derived from it. */
  onReset?(): void
}

/**
 * Incremental JSON Lines reader. Tracks a byte offset, buffers a partial last line and
 * incomplete UTF-8 sequences, tolerates a not-yet-existing file, and detects truncation/replacement.
 * Call poll() on fs.watch hints and on a timer; poll() is idempotent.
 *
 * A poll() that arrives while a read is in progress does not return early: that read may have looked at the file before what the
 * caller wants read was written (on Linux a file watcher fires on every write, so this is the normal case at the end of a scan).
 * It asks for one more pass and resolves when a pass that started after the call has finished.
 */
export class JsonlTailer {
  private offset = 0
  private pending = ''
  private pendingStart = 0
  private decoder = new StringDecoder('utf8')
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
    return this.pending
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
        this.consume(this.decoder.write(buf.subarray(0, bytesRead)), chunkStart)
      }
    } finally {
      await fh.close()
    }
  }

  private reset() {
    this.offset = 0
    this.pending = ''
    this.pendingStart = 0
    this.decoder = new StringDecoder('utf8')
    this.resets++
    this.h.onReset?.()
  }

  private consume(text: string, _chunkStart: number) {
    this.pending += text
    let nl: number
    while ((nl = this.pending.indexOf('\n')) >= 0) {
      const line = this.pending.slice(0, nl).replace(/\r$/, '')
      const lineOffset = this.pendingStart
      this.pendingStart += Buffer.byteLength(this.pending.slice(0, nl + 1))
      this.pending = this.pending.slice(nl + 1)
      if (!line.trim()) continue
      let obj: unknown
      try {
        obj = JSON.parse(line)
      } catch {
        this.h.onMalformed(line, lineOffset)
        continue
      }
      this.h.onRecord(obj, line, lineOffset, Buffer.byteLength(line))
    }
  }
}
