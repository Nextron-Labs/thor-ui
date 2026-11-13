import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { initLog, log, LOG_MAX_BYTES, logFile, logTail } from '../src/main/appLog'
import { tempDir } from './helpers/temp'

describe("the application's log", () => {
  it('writes lines with the time, the level and an indented detail, and keeps the end for the diagnostics', () => {
    const dir = path.join(tempDir('app-log-'), 'logs')
    initLog(dir)
    log('info', 'THOR UI starts')
    log('error', 'Something failed', new Error('boom'))
    const text = fs.readFileSync(logFile()!, 'utf8')
    expect(text).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z INFO  THOR UI starts\n/)
    expect(text).toMatch(/ERROR Something failed\n {4}Error: boom\n {8}at /)
    expect(logTail(50)).toContain('Something failed')
  })

  it('keeps two older files when the log grows past its size, and goes on writing', () => {
    const dir = tempDir('app-log-rotate-')
    initLog(dir)
    const detail = 'x'.repeat(8000)
    for (let i = 0; i < Math.ceil((LOG_MAX_BYTES * 3.2) / 8000); i++) log('info', `line ${i}`, detail)
    expect(fs.readdirSync(dir).sort()).toEqual(['app.1.log', 'app.2.log', 'app.log'])
    for (const f of fs.readdirSync(dir)) expect(fs.statSync(path.join(dir, f)).size).toBeLessThan(LOG_MAX_BYTES + 9000)
  })

  it('does nothing, and never throws, when the folder cannot be made', () => {
    const file = path.join(tempDir('app-log-file-'), 'not-a-folder')
    fs.writeFileSync(file, 'x')
    initLog(path.join(file, 'logs'))
    expect(() => log('info', 'nowhere to go')).not.toThrow()
    expect(logTail()).toBe('')
  })
})
