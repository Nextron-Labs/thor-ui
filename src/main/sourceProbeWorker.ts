import type { SourceHealth } from '../shared/types'

/** Self-contained so the Node test adapter and the packaged utility process execute the same probe. */
export function inspectSource(p: string): Pick<SourceHealth, 'status' | 'identity' | 'detail'> {
  const fs: typeof import('node:fs') = require('node:fs')
  try {
    const realPath = fs.realpathSync(p)
    const s = fs.statSync(p, { bigint: true })
    if (!s.isDirectory()) throw new Error('Not a directory')
    fs.accessSync(p, fs.constants.R_OK)
    const d = fs.opendirSync(p)
    let empty: boolean
    try { empty = d.readSync() === null } finally { d.closeSync() }
    return { status: empty ? 'empty' : 'available', identity: { realPath, device: String(s.dev), inode: String(s.ino) } }
  } catch (e: any) { return { status: 'unavailable', detail: e.code || e.message } }
}
