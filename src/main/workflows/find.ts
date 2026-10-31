import fs from 'node:fs'
import path from 'node:path'
import { matcher } from '../../shared/workflow/glob'
import type { FindFilesConfig, FindFoldersConfig, WfRecord } from '../../shared/workflow/types'

/**
 * Find files and Find folders. Links are not followed (a link to the top of a drive would otherwise pull it all in), names that start with a
 * dot count as hidden, and a directory that cannot be read is reported and passed over. The result is sorted, so the items of a For each
 * come in the same order every time.
 */

export interface FindResult {
  items: WfRecord[]
  warnings: string[]
}

export class FindError extends Error {}

async function readDir(dir: string, warnings: string[], rel: string): Promise<fs.Dirent[]> {
  try {
    return await fs.promises.readdir(dir, { withFileTypes: true })
  } catch (e: any) {
    if (rel === '') throw new FindError(`The directory cannot be read (${e?.code ?? e?.message}): ${dir}`)
    warnings.push(`Not searched, it cannot be read (${e?.code ?? e?.message}): ${path.join(dir)}`)
    return []
  }
}

async function checkDir(dir: string) {
  if (!dir.trim()) throw new FindError('No directory was given.')
  let st: fs.Stats
  try {
    st = await fs.promises.stat(dir)
  } catch (e: any) {
    throw new FindError(`The directory is not available (${e?.code ?? e?.message}): ${dir}`)
  }
  if (!st.isDirectory()) throw new FindError(`This is not a directory: ${dir}`)
}

const tooMany = (limit: number, what: string) =>
  new FindError(`More than ${limit.toLocaleString('en')} ${what} match. Narrow the patterns, or raise the limit of the step if they are all meant.`)

const byPath = (a: WfRecord, b: WfRecord) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)

export async function findFiles(dir: string, cfg: FindFilesConfig, platform: string = process.platform): Promise<FindResult> {
  await checkDir(dir)
  const include = matcher(cfg.include, platform)
  const exclude = matcher(cfg.exclude, platform)
  const items: WfRecord[] = []
  const warnings: string[] = []
  const walk = async (abs: string, rel: string): Promise<void> => {
    for (const e of await readDir(abs, warnings, rel)) {
      if (!cfg.hidden && e.name.startsWith('.')) continue
      const r = rel ? `${rel}/${e.name}` : e.name
      const p = path.join(abs, e.name)
      if (e.isSymbolicLink()) continue
      if (e.isDirectory()) {
        if (cfg.recursive && !exclude.test(r, e.name)) await walk(p, r)
        continue
      }
      if (!e.isFile() || !include.test(r, e.name) || exclude.test(r, e.name)) continue
      if (items.length >= cfg.limit) throw tooMany(cfg.limit, 'files')
      let size = ''
      try {
        size = String((await fs.promises.stat(p)).size)
      } catch {
        /* listed all the same */
      }
      const ext = path.extname(e.name)
      items.push({ path: p, name: e.name, stem: ext ? e.name.slice(0, -ext.length) : e.name, ext: ext.slice(1), dir: abs, size })
    }
  }
  await walk(dir, '')
  return { items: items.sort(byPath), warnings }
}

export async function findFolders(dir: string, cfg: FindFoldersConfig, platform: string = process.platform): Promise<FindResult> {
  await checkDir(dir)
  const include = matcher(cfg.include, platform)
  const exclude = matcher(cfg.exclude, platform)
  const items: WfRecord[] = []
  const warnings: string[] = []
  const walk = async (abs: string, rel: string, depth: number): Promise<void> => {
    for (const e of await readDir(abs, warnings, rel)) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue
      if (!cfg.hidden && e.name.startsWith('.')) continue
      const r = rel ? `${rel}/${e.name}` : e.name
      if (exclude.test(r, e.name)) continue
      const p = path.join(abs, e.name)
      if (include.test(r, e.name)) {
        if (items.length >= cfg.limit) throw tooMany(cfg.limit, 'folders')
        items.push({ path: p, name: e.name })
      }
      if (depth < cfg.depth) await walk(p, r, depth + 1)
    }
  }
  await walk(dir, '', 1)
  return { items: items.sort(byPath), warnings }
}
