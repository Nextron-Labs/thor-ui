import { afterEach, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { createCommandCert } from '../src/main/command/cert'
import { CommandChannel, pipePathFor } from '../src/main/command/channel'
import { decodeStatus, encodeCancelTask, encodeCpuLimit, frame, unframe } from '../src/main/command/proto'
import { encodeStatus, startFakeThorCommand, startFakeThorServer, type FakeThorCommand } from './helpers/fake-command-server.cjs'

describe('command channel certificate', () => {
  it('is a valid self-signed certificate for thor-command with a matching key', () => {
    const { certDer, keyDer, env } = createCommandCert()
    const x = new crypto.X509Certificate(certDer)
    expect(x.checkHost('thor-command')).toBe('thor-command')
    expect(x.checkHost('somewhere-else')).toBeUndefined()
    expect(x.verify(x.publicKey)).toBe(true) // the signature is valid: self-signed
    expect(x.checkPrivateKey(crypto.createPrivateKey({ key: keyDer, format: 'der', type: 'pkcs8' }))).toBe(true)
    expect(Date.parse(x.validFrom)).toBeLessThan(Date.now())
    expect(Date.parse(x.validTo)).toBeGreaterThan(Date.now() + 50 * 365 * 24 * 3600 * 1000) // outlives any scan
    expect(Buffer.from(env.ENVPASS_CERT, 'base64').equals(certDer)).toBe(true)
    expect(Buffer.from(env.ENVPASS_KEY, 'base64').equals(keyDer)).toBe(true)
  })

  it('creates a different key for every scan', () => {
    expect(createCommandCert().certDer.equals(createCommandCert().certDer)).toBe(false)
  })
})

describe('command protocol messages', () => {
  it('encodes the requests as protobuf', () => {
    expect(encodeCpuLimit(50).toString('hex')).toBe('0832')
    expect(encodeCpuLimit(100).toString('hex')).toBe('0864')
    expect(encodeCpuLimit(0).length).toBe(0) // proto3 leaves a zero out
    expect(encodeCancelTask('ab').toString('hex')).toBe('0a026162')
    expect(frame(encodeCpuLimit(50)).toString('hex')).toBe('00000000020832')
  })

  it('reads one gRPC message from a response body and rejects damaged ones', () => {
    expect(unframe(Buffer.alloc(0)).length).toBe(0)
    expect(unframe(frame(Buffer.from('xyz'))).toString()).toBe('xyz')
    expect(() => unframe(Buffer.from([0, 0, 0, 0, 9, 1]))).toThrow(/truncated/)
    expect(() => unframe(Buffer.from([1, 0, 0, 0, 1, 1]))).toThrow(/compressed/)
  })

  it('decodes a status report, including the files the workers are on', () => {
    const element = { type: 'file', path: '/ev/big.zip' }
    const status = decodeStatus(
      encodeStatus({
        modules: ['Filescan', 'LogScan'],
        currentModule: 'Filescan',
        moduleStart: 1791816456,
        moduleProgress: 0.25,
        workerTasks: [[{ id: 'a', start: 1791816457, element }, { id: 'b', start: 1791816458, element: 'plain text', canceled: true }], []],
        recentCpuWait: 0.5
      })
    )
    expect(status).toMatchObject({ modules: ['Filescan', 'LogScan'], currentModule: 'Filescan', moduleStart: 1791816456, moduleProgress: 0.25, recentCpuWait: 0.5 })
    expect(status.workerTasks).toHaveLength(2)
    expect(status.workerTasks[0]).toEqual([
      { id: 'a', start: 1791816457, element, canceled: false },
      { id: 'b', start: 1791816458, element: 'plain text', canceled: true }
    ])
    expect(status.workerTasks[1]).toEqual([])
  })

  it('skips fields it does not know and refuses truncated messages', () => {
    const extra = Buffer.concat([encodeStatus({ currentModule: 'X' }), Buffer.from([0x78, 0x01]) /* field 15, varint */, Buffer.from([0x7a, 0x02, 0x61, 0x62]) /* field 15, bytes */])
    expect(decodeStatus(extra).currentModule).toBe('X')
    expect(() => decodeStatus(Buffer.from([0x12, 0x05, 0x61]))).toThrow(/truncated/)
    expect(() => decodeStatus(Buffer.from([0x0d, 0x00]))).toThrow(/truncated|unsupported/) // 32-bit field, too short
  })
})

describe('command pipe location', () => {
  it('uses a named pipe on Windows and a short socket path elsewhere', () => {
    expect(pipePathFor('win32', '', 'abc')).toBe('\\\\.\\pipe\\thorlab-abc')
    expect(pipePathFor('linux', '/tmp/thorlab-x', 'c')).toBe(path.join('/tmp/thorlab-x', 'c.sock'))
  })
})

const until = async (f: () => boolean, ms = 5000) => {
  const t = Date.now()
  while (!f()) {
    if (Date.now() - t > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 20))
  }
}

describe('command channel, first protocol: THOR dials in (against a simulated THOR)', () => {
  let channel: CommandChannel | undefined
  let thor: FakeThorCommand | undefined
  afterEach(async () => {
    thor?.stop()
    await channel?.close()
    channel = thor = undefined
  })
  const open = async (opts: { delayMs?: number; status?: Parameters<typeof startFakeThorCommand>[0]['status']; onCall?: Parameters<typeof startFakeThorCommand>[0]['onCall'] } = {}) => {
    channel = await CommandChannel.open({ protocol: 'listen' })
    thor = startFakeThorCommand({ socketPath: channel.path, env: channel.env, ...opts })
    return channel
  }

  it('connects when THOR dials in, and sends the calls it is asked to', async () => {
    const ch = await open({ status: { currentModule: 'Filescan', moduleProgress: 0.5, workerTasks: [[{ id: 't1', start: 1791816457, element: { path: '/a' } }]] } })
    await until(() => ch.connected)
    await ch.setCpuLimit(83)
    await ch.cancelTask('t1')
    const st = await ch.status()
    expect(st.currentModule).toBe('Filescan')
    expect(st.workerTasks[0][0].id).toBe('t1')
    expect(thor!.calls.map((c) => c.method)).toEqual(['Ping', 'SetCPULimit', 'CancelTask', 'Status']) // Ping is the connection check
    expect(thor!.calls[1].limit).toBe(83)
    expect(thor!.calls[2].id).toBe('t1')
  })

  it('waits for THOR when a call is made before it has dialed in (THOR connects after initializing)', async () => {
    const ch = await open({ delayMs: 400 })
    expect(ch.connected).toBe(false)
    await ch.setCpuLimit(50) // queued until the connection exists
    expect(thor!.calls.some((c) => c.method === 'SetCPULimit' && c.limit === 50)).toBe(true)
  })

  it('gives up with a clear error when THOR never connects', async () => {
    channel = await CommandChannel.open({ protocol: 'listen' })
    await expect(channel.ping(150)).rejects.toThrow(/not connected/)
    expect(await channel.stop(100)).toBe(false)
  })

  it('is usable again after THOR drops and re-establishes the connection', async () => {
    const ch = await open()
    await until(() => ch.connected)
    const events: string[] = []
    ch.on('disconnected', () => events.push('disconnected'))
    ch.on('connected', () => events.push('connected'))
    thor!.dropConnection()
    await until(() => events.join() === 'disconnected,connected')
    await ch.setCpuLimit(60)
    expect(thor!.connections).toBe(2)
    expect(thor!.calls.at(-1)).toMatchObject({ method: 'SetCPULimit', limit: 60 })
  })

  it('counts a connection that closes right after Stop as stopped (THOR exits before it answers)', async () => {
    const ch = await open({ onCall: (c) => c.method === 'Stop' && thor!.dropConnection() })
    await until(() => ch.connected)
    expect(await ch.stop()).toBe(true)
    expect(thor!.calls.some((c) => c.method === 'Stop')).toBe(true)
  })

  it('refuses a peer that does not hold the certificate created for this scan', async () => {
    channel = await CommandChannel.open({ protocol: 'listen' })
    const problems: string[] = []
    channel.on('problem', (e) => problems.push(e.message))
    thor = startFakeThorCommand({ socketPath: channel.path, env: createCommandCert().env, redial: false }) // another process's key
    await until(() => problems.length > 0)
    expect(problems[0]).toMatch(/certificate|alert|handshake|closed/i)
    expect(channel.connected).toBe(false)
    await expect(channel.ping(150)).rejects.toThrow()
  })

  it('refuses something that does not speak the handshake', async () => {
    channel = await CommandChannel.open({ protocol: 'listen' })
    const problems: string[] = []
    channel.on('problem', (e) => problems.push(e.message))
    const rogue = net.connect(channel.path)
    rogue.on('error', () => undefined)
    rogue.write('GET / HTTP/1.1\r\n\r\n')
    await until(() => problems.length > 0)
    expect(problems[0]).toMatch(/handshake/)
    expect(channel.connected).toBe(false)
    rogue.destroy()
  })

  it('removes its socket and rejects waiting calls when closed', async () => {
    channel = await CommandChannel.open({ protocol: 'listen' })
    const where = channel.path
    if (process.platform !== 'win32') expect(fs.existsSync(where)).toBe(true)
    const waiting = channel.ping(5000)
    await channel.close()
    await expect(waiting).rejects.toThrow(/closed/)
    if (process.platform !== 'win32') expect(fs.existsSync(path.dirname(where))).toBe(false)
  })
})

describe('command channel, second protocol: THOR listens and the application dials in (against a simulated THOR)', () => {
  let channel: CommandChannel | undefined
  let thor: FakeThorCommand | undefined
  afterEach(async () => {
    thor?.stop()
    await channel?.close()
    channel = thor = undefined
  })
  const open = async (opts: { delayMs?: number; status?: Parameters<typeof startFakeThorServer>[0]['status']; onCall?: Parameters<typeof startFakeThorServer>[0]['onCall'] } = {}) => {
    channel = await CommandChannel.open({ protocol: 'dial' })
    thor = startFakeThorServer({ socketPath: channel.path, env: channel.env, ...opts })
    return channel
  }

  it('hands THOR only the client certificate, never a key, and does not listen itself', async () => {
    channel = await CommandChannel.open({ protocol: 'dial' })
    expect(Object.keys(channel.env)).toEqual(['ENVPASS_CLIENT_CERT'])
    const cert = new crypto.X509Certificate(Buffer.from(channel.env.ENVPASS_CLIENT_CERT, 'base64'))
    expect(cert.subject).toBe('CN=thor-command')
    // THOR makes the socket; until it does there is nothing at the path (and the application must not have made one)
    if (process.platform !== 'win32') expect(fs.existsSync(channel.path)).toBe(false)
  })

  it('connects once THOR listens, proves itself with the client certificate, and sends the calls it is asked to', async () => {
    const ch = await open({ delayMs: 300, status: { currentModule: 'Filescan', moduleProgress: 0.5, workerTasks: [[{ id: 't1', start: 1791816457, element: { path: '/a' } }]] } })
    await until(() => ch.connected)
    await ch.setCpuLimit(83)
    await ch.cancelTask('t1')
    const st = await ch.status()
    expect(st.currentModule).toBe('Filescan')
    expect(st.workerTasks[0][0].id).toBe('t1')
    expect(thor!.calls.map((c) => c.method)).toEqual(['Ping', 'SetCPULimit', 'CancelTask', 'Status'])
    expect(thor!.calls[1].limit).toBe(83)
  })

  it('does not call it a problem while THOR has not created its socket yet, and connects when it appears', async () => {
    const ch = await open({ delayMs: 1200 })
    const problems: string[] = []
    ch.on('problem', (e) => problems.push(e.message))
    await new Promise((r) => setTimeout(r, 900))
    expect(ch.connected).toBe(false)
    expect(problems).toEqual([])
    await until(() => ch.connected, 6000)
    expect(problems).toEqual([])
  })

  it('waits for THOR when a call is made before it is listening', async () => {
    const ch = await open({ delayMs: 500 })
    expect(ch.connected).toBe(false)
    await ch.setCpuLimit(50)
    expect(thor!.calls.some((c) => c.method === 'SetCPULimit' && c.limit === 50)).toBe(true)
  })

  it('gives up a call with a clear error when THOR is never there', async () => {
    channel = await CommandChannel.open({ protocol: 'dial' })
    await expect(channel.ping(150)).rejects.toThrow(/not connected/)
    expect(await channel.stop(100)).toBe(false)
  })

  it('is usable again after THOR drops the connection', async () => {
    const ch = await open()
    await until(() => ch.connected)
    const events: string[] = []
    ch.on('disconnected', () => events.push('disconnected'))
    ch.on('connected', () => events.push('connected'))
    thor!.dropConnection()
    await until(() => events.join() === 'disconnected,connected', 6000)
    await ch.setCpuLimit(60)
    expect(thor!.connections).toBe(2)
    expect(thor!.calls.at(-1)).toMatchObject({ method: 'SetCPULimit', limit: 60 })
  })

  it('counts a connection that closes right after Stop as stopped (THOR exits before it answers)', async () => {
    const ch = await open({ onCall: (c) => c.method === 'Stop' && thor!.dropConnection() })
    await until(() => ch.connected)
    expect(await ch.stop()).toBe(true)
    expect(thor!.calls.some((c) => c.method === 'Stop')).toBe(true)
  })

  it('is not served by a THOR that was given another client certificate: it rejects ours', async () => {
    channel = await CommandChannel.open({ protocol: 'dial' })
    const problems: string[] = []
    channel.on('problem', (e) => problems.push(e.message))
    thor = startFakeThorServer({ socketPath: channel.path, env: createCommandCert().clientEnv }) // somebody else's certificate
    await until(() => problems.length > 0, 6000)
    expect(channel.connected).toBe(false)
    await expect(channel.ping(150)).rejects.toThrow()
  })

  it('stops trying and removes its folder when closed, and rejects waiting calls', async () => {
    channel = await CommandChannel.open({ protocol: 'dial' })
    const where = channel.path
    const waiting = channel.ping(5000)
    await channel.close()
    await expect(waiting).rejects.toThrow(/closed/)
    if (process.platform !== 'win32') expect(fs.existsSync(path.dirname(where))).toBe(false)
  })
})
