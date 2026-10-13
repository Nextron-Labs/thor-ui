/** The THOR version this application is built for: its log format and its flag names are those of version 11. */
export const SUPPORTED_THOR_MAJOR = 11

/** The major version in a version string such as "11.0.0-rc.1" or "10.7.32"; undefined when there is none to read. */
export function thorMajor(version?: string): number | undefined {
  const m = /^v?(\d+)(?:\.|$)/i.exec((version ?? '').trim())
  return m ? Number(m[1]) : undefined
}

export interface VersionWarning {
  /** Older or newer than the version the application is built for. */
  kind: 'older' | 'newer'
  title: string
  text: string
}

/**
 * What to tell the person when the THOR they chose is not version 11. Nothing is refused: the application does not stop a scan,
 * it says what is likely to go wrong. No warning when the version is 11 or cannot be read.
 */
export function versionWarning(version?: string, name = 'THOR'): VersionWarning | undefined {
  const major = thorMajor(version)
  if (major === undefined || major === SUPPORTED_THOR_MAJOR) return undefined
  if (major < SUPPORTED_THOR_MAJOR) {
    return {
      kind: 'older',
      title: `${name} ${version} is not supported`,
      text: `This app is built for THOR ${SUPPORTED_THOR_MAJOR}. Earlier versions log in other formats and do not know some of the flags the app starts THOR with, so a scan may not start or may show no findings. Choose a folder with THOR ${SUPPORTED_THOR_MAJOR}.`
    }
  }
  return {
    kind: 'newer',
    title: `${name} ${version} is newer than this app was tried with`,
    text: `This app is built for THOR ${SUPPORTED_THOR_MAJOR}. A newer version may have changed its log format or its flags, so a scan may not start or may show wrong results. Choose a folder with THOR ${SUPPORTED_THOR_MAJOR} if scans misbehave.`
  }
}
