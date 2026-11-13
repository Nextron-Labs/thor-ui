import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http2 from 'node:http2'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { createCommandCert, SERVER_NAME, type CommandCert } from './cert'
import type { CommandProtocol } from './protocol'
import { decodeStatus, encodeCancelTask, encodeCpuLimit, frame, unframe, type CommandStatus } from './proto'

export type { CommandProtocol } from './protocol'

/**
 * Client side of THOR's command channel (the "ThorCommand" interface: `thor --command-pipe`). It comes in two versions, and the
 * constructor argument `protocol` says which one the THOR build in use speaks (see ./protocol.ts for how that is found out).
 *
 * 'dial' (THOR 11.0.0-rc.1 and later): THOR listens on the Unix socket (a named pipe on Windows) it was given, once it has finished
 * initializing, about eight seconds after it starts. This side dials in, repeatedly until THOR is there, and proves itself with a TLS
 * client certificate; THOR is told that certificate in ENVPASS_CLIENT_CERT and rejects any other client. THOR's own certificate
 * is not checked (it cannot be: there is no way to hand it over). No other exchange comes before the TLS handshake.
 *
 * 'listen' (THOR 11.0.0-dev.260609): the roles are reversed. This application LISTENS and THOR dials in, about ten seconds after it
 * starts. The two sides first exchange "HANDSHAKE\n", then this side is the TLS client. The certificate is generated here and handed
 * to THOR with its key (ENVPASS_KEY / ENVPASS_CERT), and the connection is pinned to it.
 *
 * In both, the service has five calls: SetCPULimit, Stop, Ping, Status and CancelTask, and gRPC over HTTP/2 is spoken directly with
 * node:http2. Verified on macOS arm64 against 11.0.0-dev.260609 ('listen') and 11.0.0-dev.261013 ('dial'). The Windows named-pipe
 * form is unverified.
 */

const HANDSHAKE = Buffer.from('HANDSHAKE\n')
const SERVICE = '/thor.CommandService/'
/** Longest path that fits sockaddr_un on macOS (104 with the terminating NUL); Linux allows 108. */
const MAX_SOCKET_PATH = 100
/** The largest answer of THOR that is read (see invoke). */
const MAX_REPLY_BYTES = 16 * 1024 * 1024
/** How often to try to reach THOR's socket until it is there. */
const DIAL_INTERVAL_MS = 500

type Events = { connected: []; disconnected: []; problem: [Error] }

/** Where THOR is told to connect: a short path inside a private folder on unix, a named pipe on Windows. */
export function pipePathFor(platform: NodeJS.Platform, dir: string, id: string): string {
  return platform === 'win32' ? `\\\\.\\pipe\\thorlab-${id}` : path.join(dir, `${id}.sock`)
}

const pem = (label: string, der: Buffer) => `-----BEGIN ${label}-----\n${(der.toString('base64').match(/.{1,64}/g) ?? []).join('\n')}\n-----END ${label}-----\n`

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
  /** What THOR needs in its environment: the certificate (and for the first protocol the key) for the TLS connection. */
  readonly env: Record<string, string>
  readonly protocol: CommandProtocol
  private session?: http2.ClientHttp2Session
  private waiters: { resolve: (s: http2.ClientHttp2Session) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }[] = []
  private sockets = new Set<net.Socket>()
  private closed = false
  /** 'dial' only: an attempt to reach THOR is under way, or the next one is scheduled. */
  private dialing = false
  private dialTimer?: NodeJS.Timeout
  private certPem: string
  private keyPem: string

  private constructor(
    protocol: CommandProtocol,
    private server: net.Server | undefined,
    private cert: CommandCert,
    private dir: string | undefined,
    pipe: string
  ) {
    super()
    this.protocol = protocol
    this.path = pipe
    this.env = protocol === 'dial' ? cert.clientEnv : cert.env
    this.certPem = pem('CERTIFICATE', cert.certDer)
    this.keyPem = pem('PRIVATE KEY', cert.keyDer)
    if (server) server.on('connection', (s) => void this.onSocket(s))
    else this.scheduleDial(0)
  }

  /**
   * Creates the certificate and the private folder for the socket. With 'listen' it also starts listening; with 'dial' it starts
   * trying to reach THOR's socket (nothing happens until THOR has created it). The default is 'dial', what current THOR speaks.
   */
  static async open(opts: { protocol?: CommandProtocol; platform?: NodeJS.Platform; tmpDir?: string } = {}): Promise<CommandChannel> {
    const platform = opts.platform ?? process.platform
    const protocol = opts.protocol ?? 'dial'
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
    if (protocol === 'dial') return new CommandChannel(protocol, undefined, cert, dir, pipe)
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
    return new CommandChannel(protocol, server, cert, dir, pipe)
  }

  get connected(): boolean {
    return !!this.session && !this.session.closed && !this.session.destroyed
  }

  // ---- 'listen': THOR dials in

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
      await this.install(secure)
    } catch (e) {
      sock.destroy()
      if (!this.closed) this.emit('problem', e as Error)
    }
  }

  // ---- 'dial': THOR listens, this side dials in

  private scheduleDial(ms: number) {
    if (this.closed || this.protocol !== 'dial') return
    clearTimeout(this.dialTimer)
    this.dialTimer = setTimeout(() => void this.dialOnce(), ms)
    this.dialTimer.unref?.()
  }

  private async dialOnce() {
    if (this.closed || this.dialing) return
    this.dialing = true
    const sock = net.connect(this.path)
    this.sockets.add(sock)
    sock.on('error', () => undefined)
    sock.once('close', () => this.sockets.delete(sock))
    try {
      await new Promise<void>((resolve, reject) => {
        sock.once('connect', resolve)
        sock.once('error', reject)
      })
    } catch {
      // THOR has not created its socket yet (it does that once it has initialized), or is gone. Not a problem: try again shortly.
      sock.destroy()
      this.dialing = false
      return this.scheduleDial(DIAL_INTERVAL_MS)
    }
    try {
      const secure = tls.connect({
        socket: sock,
        servername: SERVER_NAME,
        ALPNProtocols: ['h2'],
        // THOR's certificate is made by THOR at its start and cannot be handed over, so there is nothing to compare it with.
        rejectUnauthorized: false,
        minVersion: 'TLSv1.2',
        cert: this.certPem,
        key: this.keyPem
      })
      secure.on('error', () => undefined)
      await new Promise<void>((resolve, reject) => {
        secure.once('secureConnect', resolve)
        secure.once('error', reject)
        secure.once('close', () => reject(new Error('connection closed during TLS')))
      })
      await this.install(secure)
      this.dialing = false
    } catch (e) {
      sock.destroy()
      this.dialing = false
      if (!this.closed) this.emit('problem', e as Error)
      this.scheduleDial(DIAL_INTERVAL_MS)
    }
  }

  // ---- both: the HTTP/2 session on the secured socket

  private async install(secure: tls.TLSSocket) {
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
      // THOR may serve again (it dials again, or its socket is still there): keep trying.
      this.scheduleDial(DIAL_INTERVAL_MS)
    })
    this.emit('connected')
    for (const w of this.waiters.splice(0)) {
      clearTimeout(w.timer)
      w.resolve(session)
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
      let received = 0
      req.on('data', (c: Buffer) => {
        received += c.length
        // THOR's answers are a few kilobytes (Status: one entry per thread); anything far larger is not an answer to keep in memory.
        if (received > MAX_REPLY_BYTES) {
          req.close(http2.constants.NGHTTP2_CANCEL)
          return fail(new Error(`${method}: the answer is larger than ${MAX_REPLY_BYTES} bytes`))
        }
        out.push(c)
      })
      req.on('error', fail)
      req.on('close', () => {
        if (settled) return
        const status = (trailers ?? headers)?.['grpc-status']
        if (status === undefined) return fail(Object.assign(new Error(`${method}: the connection ended without an answer`), { dropped: true }))
        if (Number(status) !== 0) {
          // Percent-encoded by gRPC; a malformed one must not throw out of this event handler (an uncaught exception in the main process).
          const raw = String((trailers ?? headers)?.['grpc-message'] ?? '')
          let message = raw
          try {
            message = decodeURIComponent(raw)
          } catch {
            /* shown as it came */
          }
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
    clearTimeout(this.dialTimer)
    for (const w of this.waiters.splice(0)) {
      clearTimeout(w.timer)
      w.reject(new Error('command channel closed'))
    }
    this.session?.destroy()
    this.session = undefined
    for (const s of this.sockets) s.destroy()
    if (this.server) await new Promise<void>((resolve) => this.server!.close(() => resolve()))
    if (this.dir) fs.rmSync(this.dir, { recursive: true, force: true })
  }
}
