import { contextBridge, ipcRenderer } from 'electron'

const call = (ch: string, ...a: unknown[]) => ipcRenderer.invoke(ch, ...a)

contextBridge.exposeInMainWorld('lab', {
  testNotification: () => call('notifications:test'),
  notificationStatus: () => call('notifications:status'),
  onOpenRun: (cb: (id: string) => void) => {
    const handler = (_: unknown, id: string) => cb(id)
    ipcRenderer.on('app:openRun', handler)
    return () => ipcRenderer.removeListener('app:openRun', handler)
  },
  getSettings: () => call('settings:get'),
  setSettings: (s: unknown) => call('settings:set', s),
  thorInfo: (withLicenses: boolean, force?: boolean) => call('thor:info', withLicenses, force),
  openThorFolder: () => call('thor:openFolder'),
  pickFolder: (title: string) => call('dialog:folder', title),
  pickLicense: () => call('dialog:lic'),
  importLicense: (f: string) => call('license:import', f),
  setupLookup: (key: string) => call('setup:lookup', key),
  setupInstall: (key: string, pick: unknown, development: boolean) => call('setup:install', key, pick, development),
  setupLicenseFile: (file: string, development: boolean) => call('setup:licenseFile', file, development),
  utilRun: (action: string, development: boolean) => call('util:run', action, development),
  utilCancel: () => call('util:cancel'),
  setupCancel: () => call('setup:cancel'),
  checkFlags: (text: string) => call('flags:check', text),
  validate: (d: unknown) => call('scan:validate', d),
  start: (d: unknown) => call('scan:start', d),
  searchRuns: (query: unknown) => call('runs:search', query),
  runs: () => call('runs:list'),
  cancel: (id: string) => call('run:cancel', id),
  findings: (id: string, q: unknown) => call('run:findings', id, q),
  issues: (id: string) => call('run:issues', id),
  command: (id: string) => call('run:command', id),
  finding: (id: string, seq: number) => call('run:finding', id, seq),
  triage: (id: string) => call('run:triage', id),
  addFilter: (id: string, text: string) => call('run:filter:add', id, text),
  removeFilter: (id: string, filterId: string) => call('run:filter:remove', id, filterId),
  clearFilters: (id: string) => call('run:filter:clear', id),
  setRelevant: (id: string, seq: number, on: boolean) => call('run:relevant', id, seq, on),
  note: (id: string, seq: number) => call('run:note', id, seq),
  setNote: (id: string, seq: number, key: string, text: string, at?: string) => call('run:note:set', id, seq, key, text, at),
  exportHandover: (id: string, format: string) => call('run:handover', id, format),
  reasons: (id: string, seq: number, q: unknown) => call('run:reasons', id, seq, q),
  raw: (id: string, seq: number) => call('run:raw', id, seq),
  diagnostics: (id: string) => call('run:diagnostics', id),
  progress: (id: string) => call('run:progress', id),
  usage: (id: string) => call('run:usage', id),
  workers: (id: string) => call('run:workers', id),
  skip: (id: string, taskId: string) => call('run:skip', id, taskId),
  copy: (text: string) => call('app:copy', text),
  capabilities: () => call('app:capabilities'),
  reveal: (what: 'settings') => call('app:reveal', what),
  freeSpace: (dir: string) => call('app:freeSpace', dir),
  open: (id: string, what: 'folder' | 'report') => call('run:open', id, what),
  archive: (id: string, on: boolean) => call('run:archive', id, on),
  folderBytes: (id: string) => call('run:folderBytes', id),
  remove: (id: string) => call('run:delete', id),
  onUtilProgress: (cb: (line: string) => void) => {
    const h = (_: unknown, l: string) => cb(l)
    ipcRenderer.on('util:progress', h)
    return () => ipcRenderer.removeListener('util:progress', h)
  },
  onSetupProgress: (cb: (p: unknown) => void) => {
    const h = (_: unknown, p: unknown) => cb(p)
    ipcRenderer.on('setup:progress', h)
    return () => ipcRenderer.removeListener('setup:progress', h)
  },
  onUpdate: (cb: (s: unknown) => void) => {
    const h = (_: unknown, s: unknown) => cb(s)
    ipcRenderer.on('runs:update', h)
    return () => ipcRenderer.removeListener('runs:update', h)
  }
})
