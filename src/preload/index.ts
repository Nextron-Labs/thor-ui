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
  onOpenWorkflowRun: (cb: (id: string) => void) => {
    const handler = (_: unknown, id: string) => cb(id)
    ipcRenderer.on('app:openWorkflowRun', handler)
    return () => ipcRenderer.removeListener('app:openWorkflowRun', handler)
  },
  getSettings: () => call('settings:get'),
  setSettings: (s: unknown) => call('settings:set', s),
  thorInfo: (withLicenses: boolean, force?: boolean) => call('thor:info', withLicenses, force),
  openThorFolder: () => call('thor:openFolder'),
  pickFolder: (title: string) => call('dialog:folder', title),
  pickFile: (title: string) => call('dialog:file', title),
  pickLicense: () => call('dialog:lic'),
  importLicense: (f: string) => call('license:import', f),
  setupLookup: (key: string) => call('setup:lookup', key),
  setupInstall: (key: string, pick: unknown, development: boolean) => call('setup:install', key, pick, development),
  setupLicenseFile: (file: string, development: boolean) => call('setup:licenseFile', file, development),
  utilRun: (action: string, development: boolean) => call('util:run', action, development),
  utilCancel: () => call('util:cancel'),
  setupCancel: () => call('setup:cancel'),
  /** What the page has not saved (undefined: nothing), so that closing, quitting and reloading ask first. */
  setUnsaved: (what: string | undefined) => call('app:unsaved', what ?? ''),
  checkFlags: (text: string) => call('flags:check', text),
  validate: (d: unknown) => call('scan:validate', d),
  start: (d: unknown) => call('scan:start', d),
  searchRuns: (query: unknown) => call('runs:search', query),
  runs: () => call('runs:list'),
  unreadableRuns: () => call('runs:unreadable'),
  openUnreadableRun: (dir: string) => call('runs:openUnreadable', dir),
  cancel: (id: string) => call('run:cancel', id),
  findings: (id: string, q: unknown) => call('run:findings', id, q),
  issues: (id: string) => call('run:issues', id),
  issueGroups: (id: string) => call('run:issueGroups', id),
  issuePaths: (id: string, key: string) => call('run:issuePaths', id, key),
  command: (id: string, form?: 'shell' | 'powershell') => call('run:command', id, form),
  finding: (id: string, seq: number) => call('run:finding', id, seq),
  triage: (id: string) => call('run:triage', id),
  addFilter: (id: string, text: string) => call('run:filter:add', id, text),
  removeFilter: (id: string, filterId: string) => call('run:filter:remove', id, filterId),
  clearFilters: (id: string) => call('run:filter:clear', id),
  setRelevant: (id: string, seq: number, on: boolean, key?: string) => call('run:relevant', id, seq, on, key),
  retryTriage: (id: string) => call('run:triage:retry', id),
  removeFilters: (id: string, ids: string[]) => call('run:filter:removeMany', id, ids),
  exportFilters: (id: string, meta?: { name?: string; description?: string }) => call('run:filters:export', id, meta),
  importFilters: (id: string) => call('run:filters:import', id),
  applyFilterImport: (id: string, token: string) => call('run:filters:apply', id, token),
  cancelFilterImport: (token: string) => call('run:filters:cancel', token),
  undoFilterImport: (id: string, ids: string[], keys: string[]) => call('run:filters:undo', id, ids, keys),
  rules: (id: string) => call('run:rules', id),
  rule: (id: string, key: string) => call('run:rule', id, key),
  deactivateRules: (id: string, list: { key: string; createdAt?: string }[]) => call('run:rules:off', id, list),
  activateRules: (id: string, keys: string[]) => call('run:rules:on', id, keys),
  flushNotes: (items: unknown) => ipcRenderer.sendSync('run:notes:flush', items),
  note: (id: string, seq: number) => call('run:note', id, seq),
  setNote: (id: string, seq: number, key: string, text: string, at?: string) => call('run:note:set', id, seq, key, text, at),
  exportHandover: (id: string, format: string, opts?: { includeNoted?: boolean }) => call('run:handover', id, format, opts),
  reasons: (id: string, seq: number, q: unknown) => call('run:reasons', id, seq, q),
  raw: (id: string, seq: number) => call('run:raw', id, seq),
  diagnostics: (id: string) => call('run:diagnostics', id),
  progress: (id: string) => call('run:progress', id),
  usage: (id: string) => call('run:usage', id),
  workers: (id: string) => call('run:workers', id),
  skip: (id: string, taskId: string) => call('run:skip', id, taskId),
  copy: (text: string) => call('app:copy', text),
  capabilities: () => call('app:capabilities'),
  reveal: (what: 'settings' | 'log') => call('app:reveal', what),
  revealHandover: (file: string) => call('run:revealHandover', file),
  appDiagnostics: () => call('app:diagnostics'),
  onRestoreProgress: (cb: (p: { done: number; total: number }) => void) => {
    const h = (_e: unknown, p: { done: number; total: number }) => cb(p)
    ipcRenderer.on('app:restoreProgress', h)
    return () => ipcRenderer.removeListener('app:restoreProgress', h)
  },
  /** The drive of the results folder is low while scans write to it (null: no longer). */
  lowDisk: () => call('app:lowDisk'),
  onLowDisk: (cb: (low: { folder: string; free: number; limit: number } | null) => void) => {
    const h = (_e: unknown, low: { folder: string; free: number; limit: number } | null) => cb(low)
    ipcRenderer.on('app:lowDisk', h)
    return () => ipcRenderer.removeListener('app:lowDisk', h)
  },
  onRestored: (cb: () => void) => {
    const h = () => cb()
    ipcRenderer.on('app:restored', h)
    return () => ipcRenderer.removeListener('app:restored', h)
  },
  freeSpace: (dir: string) => call('app:freeSpace', dir),
  open: (id: string, what: 'folder' | 'report') => call('run:open', id, what),
  archive: (id: string, on: boolean) => call('run:archive', id, on),
  folderBytes: (id: string) => call('run:folderBytes', id),
  remove: (id: string) => call('run:delete', id),
  workflows: () => call('workflows:list'),
  workflow: (id: string) => call('workflows:get', id),
  saveWorkflow: (def: unknown) => call('workflows:save', def),
  deleteWorkflow: (id: string) => call('workflows:delete', id),
  duplicateWorkflow: (id: string) => call('workflows:duplicate', id),
  validateWorkflow: (def: unknown) => call('workflows:validate', def),
  shells: (refresh?: boolean) => call('workflows:shells', refresh),
  workflowExamples: () => call('workflows:examples'),
  workflowFromExample: (key: string) => call('workflows:fromExample', key),
  importWorkflow: () => call('workflows:import'),
  markWorkflowReviewed: (id: string) => call('workflows:markReviewed', id),
  exportWorkflow: (id: string) => call('workflows:export', id),
  startWorkflow: (id: string, params: unknown, secrets: unknown) => call('wfrun:start', id, params, secrets),
  workflowRuns: () => call('wfrun:list'),
  workflowRun: (id: string) => call('wfrun:get', id),
  pauseWorkflowRun: (id: string) => call('wfrun:pause', id),
  resumeWorkflowRun: (id: string, secrets?: unknown) => call('wfrun:resume', id, secrets),
  stopWorkflowRun: (id: string) => call('wfrun:stop', id),
  retryPlan: (id: string, target: unknown) => call('wfrun:retryPlan', id, target),
  retryStep: (id: string, target: unknown, secrets?: unknown) => call('wfrun:retry', id, target, secrets),
  skipItem: (id: string, index: number, secrets?: unknown) => call('wfrun:skipItem', id, index, secrets),
  skipAndContinue: (id: string, index: number, secrets?: unknown) => call('wfrun:skipAndContinue', id, index, secrets),
  retryFailedItems: (id: string, secrets?: unknown) => call('wfrun:retryFailedItems', id, secrets),
  chooseItems: (id: string, indexes: number[], secrets?: unknown) => call('wfrun:chooseItems', id, indexes, secrets),
  resolveStep: (id: string, target: unknown, decision: string, secrets?: unknown) => call('wfrun:resolve', id, target, decision, secrets),
  runCleanupAnyway: (id: string, target: unknown, secrets?: unknown) => call('wfrun:runAnyway', id, target, secrets),
  markCleanupHandled: (id: string, target: unknown, secrets?: unknown) => call('wfrun:markHandled', id, target, secrets),
  endWorkflowCommand: (id: string, target: unknown) => call('wfrun:endCommand', id, target),
  openRunLog: (id: string, rel: string) => call('wfrun:openLog', id, rel),
  openRunFolder: (id: string, item?: number) => call('wfrun:openFolder', id, item),
  revealPublished: (id: string, file: string) => call('wfrun:revealPublished', id, file),
  onWorkflowUpdate: (cb: (e: unknown) => void) => {
    const h = (_: unknown, e: unknown) => cb(e)
    ipcRenderer.on('workflows:update', h)
    return () => ipcRenderer.removeListener('workflows:update', h)
  },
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
