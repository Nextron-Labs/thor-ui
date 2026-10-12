import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http2 from 'node:http2'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { createCommandCert, SERVER_NAME, type CommandCert } from './cert'
import { decodeStatus, encodeCancelTask, encodeCpuLimit, frame, unframe, type CommandStatus } from './proto'

/**
 * Client side of THOR's command channel (the "ThorCommand" interface: `thor --command-pipe`).
 *
 * The roles are reversed compared with a normal client: this application LISTENS on a Unix socket (a named pipe on Windows) and THOR
 * dials in once it has finished initializing, about ten seconds after it starts. The two sides first exchange "HANDSHAKE\n", then
 * this side is the TLS client and the gRPC client. The certificate is generated here and handed to THOR in the environment
 * (ENVPASS_KEY / ENVPASS_CERT), and the connection is pinned to it. The service has five calls: SetCPULimit, Stop, Ping, Status
 * and CancelTask. gRPC over HTTP/2 is spoken directly with node:http2.
 *
 * Verified on macOS arm64 with THOR 11.0.0-dev.260609. The Windows named-pipe form is unverified.
 */

const HANDSHAKE = Buffer.from('HANDSHAKE\n')
const SERVICE = '/thor.CommandService/'
/** Longest path that fits sockaddr_un on macOS (104 with the terminating NUL); Linux allows 108. */
const MAX_SOCKET_PATH = 100

type Events = { connected: []; disconnected: []; problem: [Error] }

/** Where THOR is told to connect: a short path inside a private folder on unix, a named pipe on Windows. */
export function pipePathFor(platform: NodeJS.Platform, dir: string, id: string): string {
  return platform === 'win32' ? `\\\\.\\pipe\\thorlab-${id}` : path.join(dir, `${id}.sock`)
}

function readExactly(sock: net.Socket, n: number, ms: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new Error('handshake timed out')), ms)
    const done = (err?: Error, buf?: Buffer) => {
      clearTimeout(timer)
      sock.off('readable', on)
      sock.off('close', onClose)
      sock.off('error', done)
      if (err) reject(err)
      else resolve(buf!)
    }
    const on = () => {
      const b = sock.read(n) as Buffer | null
      if (b) done(undefined, b)
    }
    const onClose = () => done(new Error('connection closed during the handshake'))
    sock.on('readable', on)
    sock.once('close', onClose)
    sock.once('error', done)
    on()
  })
}

export class CommandChannel extends EventEmitter<Events> {
  /** Socket or pipe THOR must be started with (--command-pipe). */
  readonly path: string
  /** Environment THOR needs: the key and certificate for the TLS connection. */
  readonly env: CommandCert['env']
  private session?: http2.ClientHttp2Session
  private waiters: { resolve: (s: http2.ClientHttp2Session) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }[] = []
  private sockets = new Set<net.Socket>()
  private closed = false

  private constructor(
    private server: net.Server,
    private cert: CommandCert,
    private dir: string | undefined,
    pipe: string
  ) {
    super()
    this.path = pipe
    this.env = cert.env
    server.on('connection', (s) => void this.onSocket(s))
  }

  /** Creates the listener and the certificate. Nothing is connected until THOR dials in. */
  static async open(opts: { platform?: NodeJS.Platform; tmpDir?: string } = {}): Promise<CommandChannel> {
    const platform = opts.platform ?? process.platform
    const id = crypto.randomBytes(6).toString('hex')
    let dir: string | undefined
    let pipe: string
    if (platform === 'win32') pipe = pipePathFor(platform, '', id)
    else {
      // A private folder keeps the socket away from other users; the path must stay short (sockaddr_un).
      for (const base of [opts.tmpDir ?? os.tmpdir(), '/tmp']) {
        const d = fs.mkdtempSync(path.join(base, 'thorlab-'))
        if (Buffer.byteLength(pipePathFor(platform, d, 'c')) <= MAX_SOCKET_PATH) {
          dir = d
          break
        }
        fs.rmSync(d, { recursive: true, force: true })
      }
      if (!dir) throw new Error('No folder with a short enough path for the command socket')
      pipe = pipePathFor(platform, dir, 'c')
    }
    const cert = createCommandCert()
    const server = net.createServer()
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(pipe, () => {
          server.off('error', reject)
          resolve()
        })
      })
    } catch (e) {
      if (dir) fs.rmSync(dir, { recursive: true, force: true })
      throw e
    }
    if (platform !== 'win32') {
      try {
        fs.chmodSync(pipe, 0o600)
      } catch {
        /* the private folder already keeps others out */
      }
    }
    return new CommandChannel(server, cert, dir, pipe)
  }

  get connected(): boolean {
    return !!this.session && !this.session.closed && !this.session.destroyed
  }

  private async onSocket(sock: net.Socket) {
    this.sockets.add(sock)
    sock.on('error', () => undefined)
    sock.once('close', () => this.sockets.delete(sock))
    try {
      // THOR writes first and expects the same answer. Anything else on this socket is not THOR.
      const hello = await readExactly(sock, HANDSHAKE.length, 10_000)
      if (!hello.equals(HANDSHAKE)) throw new Error('unexpected handshake')
      sock.write(HANDSHAKE)
      const secure = tls.connect({ socket: sock, servername: SERVER_NAME, ALPNProtocols: ['h2'], rejectUnauthorized: false, minVersion: 'TLSv1.2' })
      secure.on('error', () => undefined)
      await new Promise<void>((resolve, reject) => {
        secure.once('secureConnect', resolve)
        secure.once('error', reject)
        secure.once('close', () => reject(new Error('connection closed during TLS')))
      })
      // Pinned: only the certificate generated for this scan is accepted, so a process that found the socket cannot pose as THOR.
      const peer = secure.getPeerCertificate(true)
      if (!peer?.raw || !peer.raw.equals(this.cert.certDer)) throw new Error('the peer did not present the certificate created for this scan')
      if (secure.alpnProtocol !== 'h2') throw new Error(`the peer did not negotiate HTTP/2 (got ${secure.alpnProtocol})`)
      const session = http2.connect(`https://${SERVER_NAME}`, { createConnection: () => secure })
      session.on('error', () => undefined)
      await this.invoke(session, 'Ping', Buffer.alloc(0), 5000)
      if (this.closed) return session.destroy()
      this.session?.destroy()
      this.session = session
      session.once('close', () => {
        if (this.session === session) {
          this.session = undefined
          if (!this.closed) this.emit('disconnected')
        }
      })
      this.emit('connected')
      for (const w of this.waiters.splice(0)) {
        clearTimeout(w.timer)
        w.resolve(session)
      }
    } catch (e) {
      sock.destroy()
      if (!this.closed) this.emit('problem', e as Error)
    }
  }

  private ready(ms: number): Promise<http2.ClientHttp2Session> {
    if (this.closed) return Promise.reject(new Error('command channel closed'))
    if (this.session && this.connected) return Promise.resolve(this.session)
    return new Promise((resolve, reject) => {
      const w = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((x) => x !== w)
          reject(new Error('THOR is not connected to the command channel'))
        }, ms)
      }
      this.waiters.push(w)
    })
  }

  private invoke(session: http2.ClientHttp2Session, method: string, payload: Buffer, timeoutMs: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      let settled = false
      const out: Buffer[] = []
      let headers: http2.IncomingHttpHeaders | undefined
      let trailers: http2.IncomingHttpHeaders | undefined
      const fail = (e: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(e)
      }
      let req: http2.ClientHttp2Stream
      try {
        req = session.request({ ':method': 'POST', ':path': SERVICE + method, 'content-type': 'application/grpc', te: 'trailers', 'user-agent': 'thor-forensic-lab' })
      } catch (e) {
        return reject(e)
      }
      const timer = setTimeout(() => {
        req.close(http2.constants.NGHTTP2_CANCEL)
        fail(new Error(`${method} timed out`))
      }, timeoutMs)
      req.on('response', (h) => (headers = h))
      req.on('trailers', (t) => (trailers = t))
      req.on('data', (c: Buffer) => out.push(c))
      req.on('error', fail)
      req.on('close', () => {
        if (settled) return
        const status = (trailers ?? headers)?.['grpc-status']
        if (status === undefined) return fail(Object.assign(new Error(`${method}: the connection ended without an answer`), { dropped: true }))
        if (Number(status) !== 0) {
          const message = decodeURIComponent(String((trailers ?? headers)?.['grpc-message'] ?? ''))
          return fail(Object.assign(new Error(`${method} failed (gRPC status ${status}${message ? `: ${message}` : ''})`), { grpcStatus: Number(status) }))
        }
        settled = true
        clearTimeout(timer)
        try {
          resolve(unframe(Buffer.concat(out)))
        } catch (e) {
          reject(e)
        }
      })
      req.end(frame(payload))
    })
  }

  private async call(method: string, payload: Buffer = Buffer.alloc(0), timeoutMs = 5000): Promise<Buffer> {
    const session = await this.ready(timeoutMs)
    return this.invoke(session, method, payload, timeoutMs)
  }

  async ping(timeoutMs?: number): Promise<void> {
    await this.call('Ping', Buffer.alloc(0), timeoutMs)
  }

  async status(): Promise<CommandStatus> {
    return decodeStatus(await this.call('Status'))
  }

  /** Percent of the whole computer (THOR clips it to 15..100). Takes effect immediately. */
  async setCpuLimit(percent: number): Promise<void> {
    await this.call('SetCPULimit', encodeCpuLimit(percent))
  }

  /**
   * Asks THOR to stop. It saves its position for --resume and exits within a fraction of a second, usually before the answer
   * arrives, so a connection that drops afterwards counts as stopped. Returns false when THOR could not be reached.
   */
  async stop(timeoutMs = 3000): Promise<boolean> {
    const session = await this.ready(timeoutMs).catch(() => undefined)
    if (!session) return false
    try {
      await this.invoke(session, 'Stop', Buffer.alloc(0), timeoutMs)
      return true
    } catch (e) {
      return !!(e as { dropped?: boolean }).dropped
    }
  }

  /** Skips one element (and everything inside it) that a worker is busy with. */
  async cancelTask(id: string): Promise<void> {
    await this.call('CancelTask', encodeCancelTask(id))
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    for (const w of this.waiters.splice(0)) {
      clearTimeout(w.timer)
      w.reject(new Error('command channel closed'))
    }
    this.session?.destroy()
    this.session = undefined
    for (const s of this.sockets) s.destroy()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
    if (this.dir) fs.rmSync(this.dir, { recursive: true, force: true })
  }
}
