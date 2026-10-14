/**
 * Whether the window shows the logo for a moment when the application starts (the renderer does it, see ui/Splash.tsx; the main process
 * only asks for it in the address of the page). THORLAB_SPLASH=1 or 0 decides. Otherwise it is on, except when nobody looks at the window
 * or a script drives it: the smoke test and the test harness (THORLAB_E2E_HIDDEN) must not wait for it.
 */
export function splashEnabled(env: Record<string, string | undefined>, smokeTest: boolean): boolean {
  const asked = env.THORLAB_SPLASH
  if (asked === '1' || asked === '0') return asked === '1'
  return !smokeTest && !env.THORLAB_E2E_HIDDEN
}
