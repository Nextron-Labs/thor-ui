/** Where someone goes to get started with THOR: the Nextron page with a contact form (an expert follows up), which also points to the free products. */
export const GET_STARTED_URL = 'https://www.nextron-systems.com/get-started/'

/** The only addresses this application opens in the person's browser. The window refuses to open or visit anything else. */
const OPENABLE: ReadonlySet<string> = new Set([GET_STARTED_URL])

export const isOpenableLink = (url: string): boolean => OPENABLE.has(url)
