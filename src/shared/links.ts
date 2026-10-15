/** Nextron's comparison of the scanners (LOKI, THOR Lite, THOR) and of the Standard and Forensic Lab licenses: where what THOR Lite lacks sends people. */
export const COMPARE_URL = 'https://www.nextron-systems.com/compare-our-scanners/'

/** The only addresses this application opens in the person's browser. The window refuses to open or visit anything else. */
const OPENABLE: ReadonlySet<string> = new Set([COMPARE_URL])

export const isOpenableLink = (url: string): boolean => OPENABLE.has(url)
