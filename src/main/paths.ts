import fs from 'node:fs'
import path from 'node:path'

/**
 * Strict portable mode: a packaged build keeps its settings, browser profile and default results in a folder
 * that sits beside the application, so it can run from a lab drive and leaves nothing in the user profile.
 */
export const DATA_DIR_NAME = 'ThorLabData'
/** Stored in place of the application folder, so saved paths survive a moved drive or a changed drive letter. */
export const APP_TOKEN = '{app}'

export interface AppLaunch {
  platform: NodeJS.Platform
  execPath: string
  env: Record<string, string | undefined>
}

type PathModule = typeof path.posix

const pathFor = (platform: NodeJS.Platform): PathModule => (platform === 'win32' ? path.win32 : path.posix)

/**
 * The folder the user started the application from ("beside the app"):
 *  - Windows portable .exe: its launcher unpacks to a temp folder, so it passes the real location in an environment variable
 *  - Windows unpacked build: the folder of the executable
 *  - Linux AppImage: the AppImage runtime mounts the image, so APPIMAGE holds the real file
 *  - Linux unpacked build: the folder of the executable
 *  - macOS: the folder that contains the .app bundle
 */
export function appFolder(l: AppLaunch): string {
  const p = pathFor(l.platform)
  if (l.platform === 'win32') return l.env.PORTABLE_EXECUTABLE_DIR || p.dirname(l.execPath)
  if (l.platform === 'linux') return l.env.APPIMAGE ? p.dirname(l.env.APPIMAGE) : p.dirname(l.execPath)
  const m = /^(.*)\/[^/]+\.app\/Contents\/MacOS\/[^/]+$/.exec(l.execPath)
  return m ? m[1] || '/' : p.dirname(l.execPath)
}

export const dataDirFor = (l: AppLaunch) => pathFor(l.platform).join(appFolder(l), DATA_DIR_NAME)

/** macOS runs a quarantined, downloaded app from a randomised read-only copy until it is moved in Finder. */
export const isTranslocated = (execPath: string) => execPath.includes('/AppTranslocation/')

export function ensureWritableDir(dir: string): { ok: true } | { ok: false; error: string } {
  try {
    fs.mkdirSync(dir, { recursive: true })
    const probe = path.join(dir, `.write-test-${process.pid}`)
    fs.writeFileSync(probe, '')
    fs.rmSync(probe)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}

/** Explains why a portable folder cannot be used and what to do about it. */
export function unwritableMessage(dir: string, error: string, execPath: string): string {
  const lines = [
    'THOR UI keeps its settings and results next to the application, but it cannot write to:',
    '',
    dir,
    '',
    error,
    '',
    'Move the application to a folder you can write to (for example a folder on your lab drive) and start it again.'
  ]
  if (isTranslocated(execPath)) {
    lines.push('', 'macOS is running this app from a temporary read-only location because it was downloaded. Move it to another folder in Finder first.')
  }
  return lines.join('\n')
}

/** Follows symlinks where the path exists (macOS: /var is /private/var), otherwise leaves it as is. */
export const resolveReal = (p: string): string => {
  try {
    return fs.realpathSync(p)
  } catch {
    return p
  }
}

/**
 * Paths under the application folder are saved relative to it, so they still resolve after the drive is moved.
 * `resolve` canonicalises both sides first, so a symlinked spelling of the same folder still counts as inside it.
 */
export function toStoredPath(p: string, root: string | undefined, impl: PathModule = path, resolve: (x: string) => string = (x) => x): string {
  if (!root || !p) return p
  const rel = impl.relative(resolve(root), resolve(p))
  if (rel === '') return APP_TOKEN
  if (rel === '..' || rel.startsWith('..' + impl.sep) || impl.isAbsolute(rel)) return p
  return `${APP_TOKEN}/${rel.split(impl.sep).join('/')}`
}

export function fromStoredPath(s: string, root: string | undefined, impl: PathModule = path): string {
  if (!root || !(s === APP_TOKEN || s.startsWith(`${APP_TOKEN}/`))) return s
  return impl.join(root, ...s.slice(APP_TOKEN.length).split('/').filter(Boolean))
}

/**
 * Bytes available to this user where `dir` is, or would be created: the nearest folder that exists is asked, so the results
 * folder can be checked before its first scan. Undefined when the file system does not say.
 */
export async function freeSpace(dir: string): Promise<number | undefined> {
  let p = path.resolve(dir)
  for (let i = 0; i < 64; i++) {
    try {
      const s = await fs.promises.statfs(p)
      return Number(s.bavail) * Number(s.bsize)
    } catch {
      const parent = path.dirname(p)
      if (parent === p) return undefined
      p = parent
    }
  }
  return undefined
}
