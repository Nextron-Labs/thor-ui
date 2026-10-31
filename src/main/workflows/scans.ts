import type { RunManager } from '../runner'
import type { PreparedScan } from '../scanPrepare'
import type { ScanDraft, ScanOrigin } from '../../shared/types'
import type { ScanService } from './engine'

/** The scans of the application as the workflow engine sees them: the same checks, the same queue, the same updates as any other scan. */
export function runManagerScans(runs: RunManager, prepare: (draft: ScanDraft, origin: ScanOrigin) => Promise<PreparedScan>): ScanService {
  return {
    prepare,
    enqueue: (cfg) => runs.enqueue(cfg),
    get: (id) => runs.get(id),
    issues: (id) => runs.issues(id),
    cancel: (id) => runs.cancel(id),
    subscribe: (listener) => {
      runs.on('update', listener)
      return () => runs.off('update', listener)
    }
  }
}
