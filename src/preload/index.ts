import { contextBridge, ipcRenderer } from 'electron'

const call = (ch: string, ...a: unknown[]) => ipcRenderer.invoke(ch, ...a)

contextBridge.exposeInMainWorld('lab', {
  getSettings: () => call('settings:get'),
  setSettings: (s: unknown) => call('settings:set', s),
  thorInfo: (withLicenses: boolean) => call('thor:info', withLicenses),
  pickFolder: (title: string) => call('dialog:folder', title),
  pickLicense: () => call('dialog:lic'),
  importLicense: (f: string) => call('license:import', f),
  portalLicense: (key: string, existingOnly: boolean, contracts?: string) => call('license:portal', key, existingOnly, contracts),
  validate: (d: unknown) => call('scan:validate', d),
  start: (d: unknown) => call('scan:start', d),
  runs: () => call('runs:list'),
  cancel: (id: string) => call('run:cancel', id),
  findings: (id: string, q: unknown) => call('run:findings', id, q),
  issues: (id: string) => call('run:issues', id),
  command: (id: string) => call('run:command', id),
  open: (id: string, what: 'folder' | 'report') => call('run:open', id, what),
  onUpdate: (cb: (s: unknown) => void) => {
    const h = (_: unknown, s: unknown) => cb(s)
    ipcRenderer.on('runs:update', h)
    return () => ipcRenderer.removeListener('runs:update', h)
  }
})
