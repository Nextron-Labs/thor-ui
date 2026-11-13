import { afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * A folder in the system's temporary folder that is removed after the tests of the file that made it. A cleanup that fails (a file a
 * process still holds open on Windows) is not a test failure.
 */
const made: string[] = []
afterAll(() => {
  for (const d of made.splice(0)) {
    try {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
    } catch {
      /* left for the system to clean up */
    }
  }
})

export function tempDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  made.push(d)
  return d
}
