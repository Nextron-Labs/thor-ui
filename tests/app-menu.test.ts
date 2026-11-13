import { describe, expect, it } from 'vitest'
import type { MenuItemConstructorOptions } from 'electron'
import { appMenu } from '../src/main/appMenu'

const roles = (items: MenuItemConstructorOptions[]): string[] =>
  items.flatMap((i) => [...(i.role ? [String(i.role)] : []), ...(Array.isArray(i.submenu) ? roles(i.submenu) : [])])
const labels = (items: MenuItemConstructorOptions[]): string[] =>
  items.flatMap((i) => [...(i.label ? [i.label] : []), ...(Array.isArray(i.submenu) ? labels(i.submenu) : [])])

describe('the application menu', () => {
  it.each(['darwin', 'win32', 'linux'] as const)('of a packaged build has no Reload and no developer tools (%s)', (platform) => {
    const r = roles(appMenu({ platform, development: false }))
    expect(r).not.toContain('reload')
    expect(r).not.toContain('forceReload')
    expect(r).not.toContain('toggleDevTools')
    expect(r).toEqual(expect.arrayContaining(['quit', 'copy', 'paste', 'selectAll', 'zoomIn']))
  })

  it('of a development build keeps them', () => {
    expect(roles(appMenu({ platform: 'darwin', development: true }))).toEqual(expect.arrayContaining(['reload', 'toggleDevTools']))
  })

  it('says THOR UI, not the name of the package', () => {
    const mac = labels(appMenu({ platform: 'darwin', development: false }))
    expect(mac).toEqual(expect.arrayContaining(['THOR UI', 'About THOR UI', 'Quit THOR UI']))
    expect(mac.join(' ')).not.toMatch(/thor-lab-ui/)
  })
})
