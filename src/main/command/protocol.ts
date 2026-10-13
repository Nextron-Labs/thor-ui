import fs from 'node:fs'

/**
 * THOR's command channel has two versions (the `thorcommand` library). THOR does not say which one a build speaks, but a build
 * holds the name of the environment variable its version reads, so the executable is searched for it.
 *  - 'listen' (first version, up to 11.0.0-dev.260609): this application listens on the socket and THOR dials in; key and certificate
 *    go to THOR in ENVPASS_KEY and ENVPASS_CERT, and the two sides exchange "HANDSHAKE\n".
 *  - 'dial' (reworked in June 2026, in 11.0.0-rc.1 and in 11.0.0-dev.261013 and later): THOR listens on the socket and creates it,
 *    this application dials in once THOR is ready and proves itself with a TLS client certificate, which THOR gets in
 *    ENVPASS_CLIENT_CERT (the key stays here).
 */
export type CommandProtocol = 'listen' | 'dial'

const DIAL = Buffer.from('ENVPASS_CLIENT_CERT')
const LISTEN = Buffer.from('ENVPASS_KEY')

/** Searches a file for the markers, in chunks that overlap enough not to miss one that spans two reads. */
export function scanForProtocol(file: string): Promise<CommandProtocol | undefined> {
  return new Promise((resolve, reject) => {
    let found: CommandProtocol | undefined
    let tail = Buffer.alloc(0)
    const keep = Math.max(DIAL.length, LISTEN.length) - 1
    const stream = fs.createReadStream(file, { highWaterMark: 4 * 1024 * 1024 })
    stream.on('data', (chunk) => {
      const buf = Buffer.concat([tail, chunk as Buffer])
      if (buf.includes(DIAL)) {
        found = 'dial' // the newer version wins if a build somehow has both
        stream.destroy()
        return
      }
      if (buf.includes(LISTEN)) found = 'listen'
      tail = buf.subarray(Math.max(0, buf.length - keep))
    })
    stream.on('error', reject)
    stream.on('close', () => resolve(found))
  })
}

const known = new Map<string, Promise<CommandProtocol | undefined>>()

/** The protocol a THOR executable speaks, undefined when it holds neither marker. Asked once per file and modification time. */
export function detectProtocol(bin: string): Promise<CommandProtocol | undefined> {
  let key = bin
  try {
    const st = fs.statSync(bin)
    key = `${bin}:${st.size}:${st.mtimeMs}`
  } catch {
    /* the search below reports the missing file */
  }
  let answer = known.get(key)
  if (!answer) {
    answer = scanForProtocol(bin)
    known.set(key, answer)
  }
  return answer
}
