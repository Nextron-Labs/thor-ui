import { Menu, type MenuItemConstructorOptions } from 'electron'

/**
 * The application menu. Electron's default one offers Reload and Toggle Developer Tools: a reload discards whatever has not been saved
 * yet, and the developer tools reach the page's bridge to the main process. A packaged build has neither; a development build keeps them.
 * The names say THOR UI (the default menu used the package name).
 */
export function appMenu(opts: { platform: NodeJS.Platform; development: boolean }): MenuItemConstructorOptions[] {
  const name = 'THOR UI'
  const mac = opts.platform === 'darwin'
  const sep: MenuItemConstructorOptions = { type: 'separator' }
  return [
    ...(mac
      ? [
          {
            label: name,
            submenu: [
              { role: 'about', label: `About ${name}` },
              sep,
              { role: 'services' },
              sep,
              { role: 'hide', label: `Hide ${name}` },
              { role: 'hideOthers' },
              { role: 'unhide' },
              sep,
              { role: 'quit', label: `Quit ${name}` }
            ]
          } as MenuItemConstructorOptions
        ]
      : [{ label: 'File', submenu: [{ role: 'quit', label: 'Exit' }] } as MenuItemConstructorOptions]),
    {
      label: 'Edit',
      submenu: [{ role: 'undo' }, { role: 'redo' }, sep, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, ...(mac ? [{ role: 'pasteAndMatchStyle' } as MenuItemConstructorOptions] : []), { role: 'delete' }, sep, { role: 'selectAll' }]
    },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        sep,
        { role: 'togglefullscreen' },
        ...(opts.development ? [sep, { role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }] as MenuItemConstructorOptions[] : [])
      ]
    },
    mac ? { role: 'windowMenu' } : { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'close' }] }
  ]
}

export const installAppMenu = (opts: { platform: NodeJS.Platform; development: boolean }) => Menu.setApplicationMenu(Menu.buildFromTemplate(appMenu(opts)))
