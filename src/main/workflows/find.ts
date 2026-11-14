import fs from 'node:fs'
import path from 'node:path'
import { NOWALK } from '../../shared/scanForm'
import { matcher } from '../../shared/workflow/glob'
import type { FindFilesConfig, FindFoldersConfig, WfRecord } from '../../shared/workflow/types'

/**
 * Find files and Find folders. A link to a file is taken like the file (a linked image is an image to process); a link to a directory is not
 * followed (a link to the top of a drive would otherwise pull it all in) and a link that leads nowhere is not taken, and both are said in a
 * warning each, not passed over without a word (audit M-39). Names that start with a dot count as hidden, and on Windows so do the recycle
 * bin and System Volume Information (their hidden and system attributes cannot be read from here). A directory that cannot be read is
 * reported and passed over. The result is sorted, so the items of a For each come in the same order every time.
 */

export interface FindResult {
  items: WfRecord[]
  warnings: string[]
}

export class FindError extends Error {}

/** Stop was chosen while the search ran (audit L-39: it used to run to its end, however long that took on a slow share). */
export class FindStopped extends Error {}

async function readDir(dir: string, warnings: string[], rel: string, signal?: AbortSignal): Promise<fs.Dirent[]> {
  if (signal?.aborted) throw new FindStopped('Stopped.')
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

/** On Windows, folders that the system marks hidden and that are never evidence of their own. */
const WINDOWS_HIDDEN = /^(\$recycle\.bin|\$recycler|system volume information|\$windows\.~bt|\$windows\.~ws)$/i
const hiddenName = (name: string, platform: string) => name.startsWith('.') || (platform === 'win32' && WINDOWS_HIDDEN.test(name))

/** What a link leads to: a file, a directory, or nothing (it is broken, or cannot be followed). */
async function linkTarget(p: string): Promise<{ kind: 'file' | 'dir' | 'none'; to: string }> {
  let to = ''
  try {
    to = await fs.promises.readlink(p)
  } catch {
    /* said as it is */
  }
  try {
    const st = await fs.promises.stat(p)
    return { kind: st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'none', to }
  } catch {
    return { kind: 'none', to }
  }
}

const linkWarning = (p: string, t: { kind: 'dir' | 'none'; to: string }) =>
  t.kind === 'dir'
    ? `Not searched: ${p} is a link to the folder ${t.to || 'elsewhere'}. Links to folders are not followed; search that folder in a step of its own if it belongs.`
    : `Not taken: ${p} is a link that leads nowhere${t.to ? ` (${t.to})` : ''}.`

const tooMany = (limit: number, what: string) =>
  new FindError(`More than ${limit.toLocaleString('en')} ${what} match. Narrow the patterns, or raise the limit of the step if they are all meant.`)

const byPath = (a: WfRecord, b: WfRecord) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)

export async function findFiles(dir: string, cfg: FindFilesConfig, platform: string = process.platform, signal?: AbortSignal): Promise<FindResult> {
  await checkDir(dir)
  const include = matcher(cfg.include, platform)
  const exclude = matcher(cfg.exclude, platform)
  const items: WfRecord[] = []
  const warnings: string[] = []
  const walk = async (abs: string, rel: string): Promise<void> => {
    for (const e of await readDir(abs, warnings, rel, signal)) {
      if (!cfg.hidden && hiddenName(e.name, platform)) continue
      const r = rel ? `${rel}/${e.name}` : e.name
      const p = path.join(abs, e.name)
      let isFile = e.isFile()
      if (e.isSymbolicLink()) {
        if (exclude.test(r, e.name)) continue
        const t = await linkTarget(p)
        if (t.kind === 'file') isFile = true
        else {
          // A link that would not have been a result anyway (a folder when files are searched without subfolders) is not worth a warning.
          if (t.kind === 'none' ? include.test(r, e.name) : cfg.recursive) warnings.push(linkWarning(p, t as { kind: 'dir' | 'none'; to: string }))
          continue
        }
      } else if (e.isDirectory()) {
        if (cfg.recursive && !exclude.test(r, e.name)) await walk(p, r)
        continue
      }
      if (!isFile || !include.test(r, e.name) || exclude.test(r, e.name)) continue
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
export async function findFolders(dir: string, cfg: FindFoldersConfig, platform: string = process.platform, signal?: AbortSignal): Promise<FindResult> {
  await checkDir(dir)
  const include = matcher(cfg.include, platform)
  const exclude = matcher(cfg.exclude, platform)
  const items: WfRecord[] = []
  const warnings: string[] = []
  const add = (item: WfRecord) => {
    if (items.length >= cfg.limit) throw tooMany(cfg.limit, 'folders')
    items.push(item)
  }
  const shown = (name: string) => cfg.hidden || !hiddenName(name, platform)
  /** A link among the folders: said, not followed (see the top of this file). */
  const sayLink = async (p: string, r: string, name: string) => {
    if (!shown(name) || exclude.test(r, name)) return
    const t = await linkTarget(p)
    if (t.kind !== 'file') warnings.push(linkWarning(p, t as { kind: 'dir' | 'none'; to: string }))
  }
  const walk = async (abs: string, rel: string, depth: number): Promise<void> => {
    for (const e of await readDir(abs, warnings, rel, signal)) {
      if (e.isSymbolicLink()) {
        await sayLink(path.join(abs, e.name), rel ? `${rel}/${e.name}` : e.name, e.name)
        continue
      }
      if (!e.isDirectory()) continue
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
    const entries = await readDir(abs, warnings, rel, signal)
    for (const e of entries) if (e.isSymbolicLink()) await sayLink(path.join(abs, e.name), rel ? `${rel}/${e.name}` : e.name, e.name)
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
