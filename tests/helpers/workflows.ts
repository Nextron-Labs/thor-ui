import { emptyScanForm } from '../../src/shared/scanForm'
import type { CleanupStep, CommandConfig, ForEachNode, Step, StepConfigs, StepKind, WorkflowDefinition } from '../../src/shared/workflow/types'

// Builders for workflow definitions in tests. The three scenarios of the brief use controlled stand-in commands: nothing is mounted and
// no remote system is contacted; "preparing" a target copies or creates a folder in the item's work folder.

let n = 0
const id = () => `s${++n}`

export function step<K extends StepKind>(kind: K, key: string, config: Partial<StepConfigs[K]>, extra: Partial<Step> = {}): Step {
  const defaults: StepConfigs = {
    'input-list': { columns: ['value'], rows: [] },
    'find-files': { directory: '', include: ['*'], exclude: [], recursive: false, hidden: false, limit: 1000 },
    'find-folders': { directory: '', include: ['*'], exclude: [], depth: 1, hidden: false, limit: 1000 },
    command: { shell: 'bash', script: '', inputs: [], outputs: [], timeoutMin: 1, checks: { exitCodes: [0] } },
    'thor-scan': { scan: emptyScanForm(), incompleteCoverage: 'warn' },
    'publish-reports': { scanStep: '', reports: ['html'], destination: '', fileName: '{{ scan.hostname }}_{{ scan.id }}_{{ file.name }}', onCollision: 'fail' }
  }
  return { id: id(), key, kind, title: key, config: { ...defaults[kind], ...config }, retry: { count: 0, delaySec: 0 }, onFailure: 'stop', ...extra } as Step
}

export const command = (key: string, script: string, config: Partial<CommandConfig> = {}, extra: Partial<Step> = {}) => step('command', key, { script, ...config }, extra)

export function scan(key: string, host: string, root: string, extra: Partial<Step> = {}): Step {
  return step('thor-scan', key, { scan: { ...emptyScanForm(), host, roots: [root] } }, extra)
}

export function cleanup(s: Step, undoes: string[] = [], when: CleanupStep['when'] = ['success', 'failure', 'cancelled']): CleanupStep {
  return { ...s, when, undoes } as CleanupStep
}

export function loop(key: string, collection: string, steps: Step[], cleanupSteps: CleanupStep[] = [], extra: Partial<ForEachNode> = {}): ForEachNode {
  return { kind: 'for-each', id: id(), key, title: 'For each item', collection, maxActive: 1, maxItems: 1000, confirmItems: false, steps, cleanup: cleanupSteps, ...extra }
}

export function definition(steps: WorkflowDefinition['steps'], extra: Partial<WorkflowDefinition> = {}): WorkflowDefinition {
  return { format: 'thor-ui-workflow', schema: 1, id: `wf${++n}`, name: 'Test workflow', description: '', parameters: [], steps, cleanup: [], createdAt: '2026-10-31T10:00:00.000Z', updatedAt: '2026-10-31T10:00:00.000Z', ...extra }
}

/** Subdirectory scanning: every immediate subdirectory becomes a scan of its own, named after the folder. */
export const subdirectories = (dir: string) =>
  definition([step('find-folders', 'find', { directory: dir }), loop('each', '{{ steps.find.folders }}', [scan('scan', '{{ item.name }}', '{{ item.path }}')])], { name: 'Scan subdirectories' })

/**
 * Image processing: find the "images" (plain files standing in for disk images), "make each readable" by copying it into a folder in the
 * work folder, scan that folder, publish the HTML report and remove the folder again.
 */
export const images = (dir: string, dest: string) =>
  definition(
    [
      step('find-files', 'images', { directory: dir, include: ['*.img'] }),
      loop(
        'each',
        '{{ steps.images.files }}',
        [
          command('prepare', 'mkdir -p "$THOR_UI_WORK_DIR/mnt" && cp "$IMAGE" "$THOR_UI_WORK_DIR/mnt/" && echo "dir=$THOR_UI_WORK_DIR/mnt" >> "$THOR_UI_OUTPUT"', {
            inputs: [{ name: 'IMAGE', value: '{{ item.path }}' }],
            outputs: [{ name: 'dir', kind: 'path', required: true }]
          }),
          scan('scan', '{{ item.stem }}', '{{ steps.prepare.dir }}'),
          step('publish-reports', 'publish', { scanStep: 'scan', destination: dest })
        ],
        [cleanup(command('release', 'rm -r "$DIR"', { inputs: [{ name: 'DIR', value: '{{ steps.prepare.dir }}' }] }), ['prepare'])]
      )
    ],
    { name: 'Process images' }
  )

/** Remote filesystems: a host list with shares; "connecting" creates a stand-in mount folder, "disconnecting" removes it. */
export const remote = (shareRoot: string) =>
  definition(
    [
      step('input-list', 'hosts', { parameter: 'hosts' }),
      loop(
        'each',
        '{{ steps.hosts.items }}',
        [
          command('connect', 'mkdir -p "$THOR_UI_WORK_DIR/share" && cp -R "$SHARE_ROOT/$SHARE/." "$THOR_UI_WORK_DIR/share/" && echo "mount=$THOR_UI_WORK_DIR/share" >> "$THOR_UI_OUTPUT"', {
            inputs: [
              { name: 'SHARE', value: '{{ item.share }}' },
              { name: 'SHARE_ROOT', value: shareRoot }
            ],
            outputs: [{ name: 'mount', kind: 'path', required: true }]
          }),
          scan('scan', '{{ item.host }}', '{{ steps.connect.mount }}')
        ],
        [cleanup(command('disconnect', 'rm -r "$MOUNT"', { inputs: [{ name: 'MOUNT', value: '{{ steps.connect.mount }}' }] }), ['connect'])],
        { labelField: 'host' }
      )
    ],
    { name: 'Scan remote filesystems', parameters: [{ name: 'hosts', label: 'Hosts', type: 'table', required: true, columns: ['host', 'share'] }] }
  )
