export const WINDOW_MIN = { width: 960, height: 600 }
const WINDOW_DEFAULT = { width: 1440, height: 900 }

/**
 * Size of the window when the application starts: roomy enough for the Scans overview with all of its columns (it is laid out for
 * about 1440 px), but never larger than the usable area of the display, and never below the smallest size the window allows.
 */
export function defaultWindowSize(workArea: { width: number; height: number }): { width: number; height: number } {
  return {
    width: Math.max(WINDOW_MIN.width, Math.min(WINDOW_DEFAULT.width, workArea.width)),
    height: Math.max(WINDOW_MIN.height, Math.min(WINDOW_DEFAULT.height, workArea.height))
  }
}
