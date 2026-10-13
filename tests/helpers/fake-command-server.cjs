'use strict'
// SIMULATED THOR command server: plays THOR's side of the ThorCommand channel (dial the socket, HANDSHAKE, TLS server with the
// certificate from ENVPASS_*, gRPC over HTTP/2) so the real client code can be tested without the scanner. The protobuf code here is
// written separately from src/main/command/proto.ts on purpose. The real protocol is verified against THOR itself by
// scripts/e2e-command.mjs, not by this file.
const net = require('node:net')
const http2 = require('node:http2')
const crypto = require('node:crypto')

const HANDSHAKE = Buffer.from('HANDSHAKE\n')

const varint = (n) => {
  const out = []
  let v = BigInt(n)
  while (v > 127n) {
    out.push(Number(v & 127n) | 128)
    v >>= 7n
  }
  out.push(Number(v))
  return Buffer.from(out)
}
const lenField = (field, buf) => Buffer.concat([varint((field << 3) | 2), varint(buf.length), buf])
const strField = (field, s) => lenField(field, Buffer.from(s))
const varField = (field, n) => Buffer.concat([varint(field << 3), varint(n)])
const dblField = (field, x) => {
  const b = Buffer.alloc(9)
  b[0] = (field << 3) | 1
  b.writeDoubleLE(x, 1)
  return b
}

/** { modules, currentModule, moduleStart, moduleProgress, workerTasks: [[{id,start,element,canceled}]], recentCpuWait } */
function encodeStatus(s) {
  const parts = []
  for (const m of s.modules ?? []) parts.push(strField(1, m))
  if (s.currentModule) parts.push(strField(2, s.currentModule))
  if (s.moduleStart) parts.push(varField(3, s.moduleStart))
  if (s.moduleProgress) parts.push(dblField(4, s.moduleProgress))
  for (const stack of s.workerTasks ?? []) {
    const tasks = stack.map((t) => {
      const fields = [strField(1, t.id), varField(2, t.start ?? 0)]
      if (t.element !== undefined) fields.push(lenField(3, Buffer.from(typeof t.element === 'string' ? t.element : JSON.stringify(t.element))))
      if (t.canceled) fields.push(varField(4, 1))
      return lenField(1, Buffer.concat(fields))
    })
    parts.push(lenField(5, Buffer.concat(tasks)))
  }
  if (s.recentCpuWait) parts.push(dblField(6, s.recentCpuWait))
  return Buffer.concat(parts)
}

/** The value of field 1 of a message that has only that field (CPULimit: varint, CancelTaskRequest: string). */
function firstField(buf) {
  if (buf.length === 0) return undefined
  let i = 0
  const readVarint = () => {
    let r = 0n
    let shift = 0n
    for (;;) {
      const b = buf[i++]
      r |= BigInt(b & 127) << shift
      if (!(b & 128)) return r
      shift += 7n
    }
  }
  const tag = Number(readVarint())
  if ((tag & 7) === 0) return Number(readVarint())
  const n = Number(readVarint())
  return buf.subarray(i, i + n).toString('utf8')
}

function readExactly(sock, n) {
  return new Promise((resolve, reject) => {
    const done = (err, buf) => {
      sock.off('readable', on)
      sock.off('close', onClose)
      sock.off('error', done)
      err ? reject(err) : resolve(buf)
    }
    const on = () => {
      const b = sock.read(n)
      if (b) done(undefined, b)
    }
    const onClose = () => done(new Error('closed'))
    sock.on('readable', on)
    sock.once('close', onClose)
    sock.once('error', done)
    on()
  })
}

/** The five calls of the service, answered from the status the fake was given; shared by both versions of the fake. */
function makeServe({ calls, statusOf, knownTask, onCall }) {
  function serve(stream, headers) {
    const method = String(headers[':path']).split('/').pop()
    const chunks = []
    stream.on('data', (c) => chunks.push(c))
    stream.on('end', () => {
      const body = Buffer.concat(chunks)
      const msg = body.length >= 5 ? body.subarray(5, 5 + body.readUInt32BE(1)) : Buffer.alloc(0)
      const call = { method }
      let reply = Buffer.alloc(0)
      let grpcStatus = 0
      let grpcMessage = ''
      if (method === 'SetCPULimit') call.limit = firstField(msg) ?? 0
      else if (method === 'CancelTask') {
        call.id = firstField(msg) ?? ''
        // The real THOR answers an id it does not know with status 5 (NOT_FOUND), "Task not found".
        if (knownTask && !knownTask(call.id)) {
          grpcStatus = 5
          grpcMessage = 'Task not found'
        }
      } else if (method === 'Status') reply = encodeStatus(statusOf())
      else if (method !== 'Ping' && method !== 'Stop') grpcStatus = 12 // UNIMPLEMENTED
      calls.push(call)
      stream.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true })
      stream.on('wantTrailers', () => stream.sendTrailers({ 'grpc-status': String(grpcStatus), ...(grpcMessage ? { 'grpc-message': grpcMessage } : {}) }))
      const head = Buffer.alloc(5)
      head.writeUInt32BE(reply.length, 1)
      stream.end(Buffer.concat([head, reply]))
      // The callback runs after the reply, so a Stop handler can end the process like THOR does.
      if (onCall) setImmediate(() => onCall(call))
    })
  }
  return serve
}

/**
 * Dials `socketPath` like THOR does (after `delayMs`, as THOR does once it has initialized) and serves the five calls.
 * Dials again when the connection ends, as THOR's reverse listener does.
 */
function startFakeThorCommand(opts) {
  const { socketPath, env, status = {}, delayMs = 0, redial = true, onCall, knownTask } = opts
  const statusOf = typeof status === 'function' ? status : () => status
  const key = crypto.createPrivateKey({ key: Buffer.from(env.ENVPASS_KEY, 'base64'), format: 'der', type: 'pkcs8' }).export({ type: 'pkcs8', format: 'pem' })
  const cert = new crypto.X509Certificate(Buffer.from(env.ENVPASS_CERT, 'base64')).toString()
  const calls = []
  const state = { calls, connections: 0, stopped: false, current: undefined, server: undefined, errors: [] }

  const serve = makeServe({ calls, statusOf, knownTask, onCall })

  async function dial() {
    if (state.stopped) return
    const raw = net.connect(socketPath)
    raw.on('error', () => undefined)
    try {
      await new Promise((resolve, reject) => {
        raw.once('connect', resolve)
        raw.once('error', reject)
      })
      raw.write(HANDSHAKE)
      const hello = await readExactly(raw, HANDSHAKE.length)
      if (!hello.equals(HANDSHAKE)) throw new Error('bad handshake')
      const server = http2.createSecureServer({ key, cert, ALPNProtocols: ['h2'] })
      server.on('stream', serve)
      server.on('error', () => undefined)
      server.on('tlsClientError', () => undefined)
      state.server = server
      state.current = raw
      state.connections++
      raw.once('close', () => {
        server.close()
        if (redial && !state.stopped) setTimeout(dial, 50)
      })
      server.emit('connection', raw)
    } catch (e) {
      state.errors.push(String(e && e.stack || e))
      raw.destroy()
      if (redial && !state.stopped) setTimeout(dial, 100)
    }
  }
  setTimeout(dial, delayMs)

  return Object.assign(state, {
    /** Drops the current connection, as a THOR restart of its command service would. */
    dropConnection() {
      state.current?.destroy()
    },
    stop() {
      state.stopped = true
      state.current?.destroy()
      state.server?.close()
    }
  })
}


/**
 * THOR's side of the SECOND version of the channel: listens on `socketPath` (after `delayMs`, as THOR does once it has initialized),
 * has a certificate of its own, requires a client certificate and accepts only the one it was given in ENVPASS_CLIENT_CERT.
 */
function startFakeThorServer(opts) {
  const { socketPath, env, status = {}, delayMs = 0, onCall, knownTask } = opts
  const statusOf = typeof status === 'function' ? status : () => status
  const clientCert = new crypto.X509Certificate(Buffer.from(env.ENVPASS_CLIENT_CERT, 'base64')).toString()
  const { key, cert } = require('./fake-server-cert.cjs')
  const calls = []
  const state = { calls, connections: 0, stopped: false, server: undefined, errors: [], sessions: new Set() }
  const server = http2.createSecureServer({ key, cert, ALPNProtocols: ['h2'], requestCert: true, rejectUnauthorized: true, ca: clientCert })
  server.on('stream', makeServe({ calls, statusOf, knownTask, onCall }))
  server.on('session', (session) => {
    state.connections++
    state.sessions.add(session)
    session.on('error', () => undefined)
    session.once('close', () => state.sessions.delete(session))
  })
  server.on('error', (e) => state.errors.push(String((e && e.stack) || e)))
  server.on('tlsClientError', (e) => state.errors.push(`tlsClientError: ${e && e.message}`))
  state.server = server
  const timer = setTimeout(() => {
    if (!state.stopped) server.listen(socketPath)
  }, delayMs)
  return Object.assign(state, {
    dropConnection() {
      for (const s of state.sessions) s.destroy()
    },
    stop() {
      state.stopped = true
      clearTimeout(timer)
      for (const s of state.sessions) s.destroy()
      server.close()
    }
  })
}

module.exports = { startFakeThorCommand, startFakeThorServer, encodeStatus }
