import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { detectProtocol, scanForProtocol } from '../src/main/command/protocol'

const files: string[] = []
function file(content: Buffer | string) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'protocol-')), 'thor')
  fs.writeFileSync(f, content)
  files.push(f)
  return f
}
afterEach(() => {
  for (const f of files.splice(0)) fs.rmSync(path.dirname(f), { recursive: true, force: true })
})
const padding = (n: number) => Buffer.alloc(n, 0x41)

describe('which version of the command channel a THOR build speaks', () => {
  it('knows the first version by the variable names it reads (11.0.0-dev.260609)', async () => {
    expect(await scanForProtocol(file(Buffer.concat([padding(100), Buffer.from('ENVPASS_KEY'), Buffer.from('ENVPASS_CERT'), padding(50)])))).toBe('listen')
  })
  it('knows the second version by the variable it reads (11.0.0-rc.1 and later)', async () => {
    expect(await scanForProtocol(file(Buffer.concat([padding(100), Buffer.from('ENVPASS_CLIENT_CERT'), padding(50)])))).toBe('dial')
  })
  it('prefers the newer one when a file holds both', async () => {
    expect(await scanForProtocol(file(Buffer.concat([Buffer.from('ENVPASS_KEY'), padding(10), Buffer.from('ENVPASS_CLIENT_CERT')])))).toBe('dial')
  })
  it('finds a marker that spans two reads of the file', async () => {
    const mark = Buffer.from('ENVPASS_CLIENT_CERT')
    const at = 4 * 1024 * 1024 - 7 // the read size is 4 MiB: the name starts 7 bytes before the end of the first chunk
    const buf = Buffer.concat([padding(at), mark, padding(100)])
    expect(await scanForProtocol(file(buf))).toBe('dial')
  })
  it('says nothing for a file that holds neither (a THOR without the channel, or something else)', async () => {
    expect(await scanForProtocol(file(padding(1000)))).toBeUndefined()
  })
  it('asks again when the file was replaced by a newer build', async () => {
    const f = file(Buffer.concat([padding(10), Buffer.from('ENVPASS_KEY')]))
    expect(await detectProtocol(f)).toBe('listen')
    expect(await detectProtocol(f)).toBe('listen')
    await new Promise((r) => setTimeout(r, 20))
    fs.writeFileSync(f, Buffer.concat([padding(25), Buffer.from('ENVPASS_CLIENT_CERT')]))
    expect(await detectProtocol(f)).toBe('dial')
  })
})
