import fs from 'node:fs'
import path from 'node:path'
import { NOWALK } from '../../shared/scanForm'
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

/**
 * Find folders. Without `split`, every folder down to the depth that matches the patterns, so with a depth above 1 a folder and the folders
 * inside it both come back. With `split`, the directory is divided so that every file below it belongs to exactly one result: the folders
 * at the depth, the shallower folders that have no subdirectories, and the directory and each folder above the depth that holds files of
 * its own, with only those files (`evidence` ends in :NOWALK). Scanning each `evidence` then scans every file once.
 */
export async function findFolders(dir: string, cfg: FindFoldersConfig, platform: string = process.platform): Promise<FindResult> {
  await checkDir(dir)
  const include = matcher(cfg.include, platform)
  const exclude = matcher(cfg.exclude, platform)
  const items: WfRecord[] = []
  const warnings: string[] = []
  const add = (item: WfRecord) => {
    if (items.length >= cfg.limit) throw tooMany(cfg.limit, 'folders')
    items.push(item)
  }
  const shown = (name: string) => cfg.hidden || !name.startsWith('.')
  const walk = async (abs: string, rel: string, depth: number): Promise<void> => {
    for (const e of await readDir(abs, warnings, rel)) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue
      if (!shown(e.name)) continue
      const r = rel ? `${rel}/${e.name}` : e.name
      if (exclude.test(r, e.name)) continue
      const p = path.join(abs, e.name)
      if (include.test(r, e.name)) add({ path: p, name: e.name, label: r, evidence: p })
      if (depth < cfg.depth) await walk(p, r, depth + 1)
    }
  }
  // level: how far the folder is below the directory (0: the directory itself).
  const split = async (abs: string, rel: string, level: number): Promise<void> => {
    const name = rel ? path.basename(abs) : path.basename(path.resolve(abs)) || abs
    if (level === cfg.depth) return add({ path: abs, name, label: rel, evidence: abs })
    const entries = await readDir(abs, warnings, rel)
    const folders = entries.filter((e) => e.isDirectory() && !e.isSymbolicLink())
    // A folder above the depth with nothing to divide is a result as a whole.
    if (level > 0 && folders.length === 0) return add({ path: abs, name, label: rel, evidence: abs })
    // Its own files are not in any folder below it. Hidden ones only count when hidden names are searched.
    if (entries.some((e) => e.isFile() && shown(e.name))) add({ path: abs, name, label: `${rel || name} (files directly in it)`, evidence: abs + NOWALK })
    for (const e of folders) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (shown(e.name) && !exclude.test(r, e.name)) await split(path.join(abs, e.name), r, level + 1)
    }
  }
  if (cfg.split) await split(dir, '', 0)
  else await walk(dir, '', 1)
  return { items: items.sort(byPath), warnings }
}
