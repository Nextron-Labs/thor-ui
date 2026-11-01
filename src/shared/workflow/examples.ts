import { emptyScanForm } from '../scanForm'
import { defaultShell, newDefinition, newId, PLACEHOLDER } from './steps'
import type { CleanupStep, CommandConfig, ForEachNode, ShellKind, Step, WorkflowDefinition } from './types'

/**
 * Starting points for New from example: the three scenarios the feature was made for. Scanning subdirectories works as it is. Making an image
 * readable and connecting to a remote system depend on the tools of each lab, so those commands are placeholders: they say what to replace,
 * fail when run, and validation keeps the workflow from starting until they have been replaced.
 */

export interface ExampleInfo {
  key: 'subdirectories' | 'images' | 'remote'
  name: string
  description: string
}

export const EXAMPLES: ExampleInfo[] = [
  { key: 'subdirectories', name: 'Scan every subdirectory', description: 'One scan for each folder below a directory, named after the folder. Works as it is.' },
  { key: 'images', name: 'Process disk images', description: 'Finds images, makes each readable with your command, scans it, publishes the report and releases the image. Replace the two example commands.' },
  { key: 'remote', name: 'Scan remote file systems', description: 'Connects to each host of a list with your command, scans the share and disconnects. Replace the two example commands.' }
]

const command = (key: string, title: string, config: Partial<CommandConfig> & { shell: ShellKind; script: string }, extra: Partial<Step> = {}): Step =>
  ({ id: newId(), key, kind: 'command', title, config: { inputs: [], outputs: [], timeoutMin: 60, checks: { exitCodes: [0] }, ...config }, retry: { count: 0, delaySec: 10 }, onFailure: 'stop', ...extra }) as Step

const asCleanup = (s: Step, undoes: string[]): CleanupStep => ({ ...s, when: ['success', 'failure', 'cancelled'], undoes }) as CleanupStep

function placeholder(shell: ShellKind, what: string, examples: string[], report?: string): string {
  const c = shell === 'cmd' ? 'REM' : '#'
  const lines = [
    `${c} ${PLACEHOLDER}: replace this example with the command that ${what}.`,
    ...(examples.length ? [`${c} For example:`, ...examples.map((e) => `${c}   ${e}`)] : []),
    ...(report ? [`${c} Then report the folder THOR should scan:`, `${c}   ${report}`] : [])
  ]
  const fail =
    shell === 'cmd'
      ? ['echo Replace the example command of this step with your own. 1>&2', 'exit /b 1']
      : shell === 'pwsh' || shell === 'powershell'
        ? ['Write-Error "Replace the example command of this step with your own."', 'exit 1']
        : shell === 'python'
          ? ['import sys', 'sys.exit("Replace the example command of this step with your own.")']
          : ['echo "Replace the example command of this step with your own." >&2', 'exit 1']
  return [...lines, ...fail].join('\n')
}

const ps = (shell: ShellKind) => shell === 'pwsh' || shell === 'powershell'

export function exampleDefinition(key: ExampleInfo['key'], platform: string): WorkflowDefinition {
  const info = EXAMPLES.find((e) => e.key === key)!
  const def = newDefinition(info.name)
  def.description = info.description
  const shell = defaultShell(platform)
  const outLine = ps(shell) ? '"dir=$folder" | Out-File -Append -Encoding utf8 $env:THOR_UI_OUTPUT' : shell === 'cmd' ? 'echo dir=!FOLDER!>> "!THOR_UI_OUTPUT!"' : 'echo "dir=$THOR_UI_WORK_DIR/mnt" >> "$THOR_UI_OUTPUT"'

  if (key === 'subdirectories') {
    def.parameters = [{ name: 'folder', label: 'Directory with one folder per system', type: 'path', required: true }]
    const loop: ForEachNode = {
      kind: 'for-each', id: newId(), key: 'folder', title: 'For each folder', collection: '{{ steps.folders.folders }}', labelField: 'name', maxActive: 1, maxItems: 1000, confirmItems: true,
      steps: [{ id: newId(), key: 'scan', kind: 'thor-scan', title: 'Scan the folder', config: { scan: { ...emptyScanForm(), host: '{{ item.name }}', roots: ['{{ item.path }}'] }, incompleteCoverage: 'warn' }, retry: { count: 0, delaySec: 10 }, onFailure: 'skip-item' } as Step],
      cleanup: []
    }
    def.steps = [
      { id: newId(), key: 'folders', kind: 'find-folders', title: 'Find the folders', config: { directory: '{{ params.folder }}', include: ['*'], exclude: [], depth: 1, hidden: false, limit: 1000 }, retry: { count: 0, delaySec: 10 }, onFailure: 'stop' } as Step,
      loop
    ]
    return def
  }

  if (key === 'images') {
    def.parameters = [
      { name: 'imageFolder', label: 'Folder with the images', type: 'path', required: true },
      { name: 'reportFolder', label: 'Folder for the reports', type: 'path', required: true }
    ]
    const mountExamples = ps(shell)
      ? ['$disk = Mount-DiskImage -ImagePath $env:IMAGE -Access ReadOnly -PassThru', '$folder = ((Get-Partition -DiskNumber ($disk | Get-Disk).Number | Get-Volume).DriveLetter | Select-Object -First 1) + ":\\"']
      : platform === 'darwin'
        ? ['hdiutil attach -readonly -nobrowse -mountpoint "$THOR_UI_WORK_DIR/mnt" "$IMAGE"']
        : ['mkdir -p "$THOR_UI_WORK_DIR/mnt" && sudo mount -o ro,loop,noexec "$IMAGE" "$THOR_UI_WORK_DIR/mnt"']
    const unmountExamples = ps(shell) ? ['Dismount-DiskImage -ImagePath $env:IMAGE'] : platform === 'darwin' ? ['hdiutil detach "$DIR"'] : ['sudo umount "$DIR"']
    const loop: ForEachNode = {
      kind: 'for-each', id: newId(), key: 'image', title: 'For each image', collection: '{{ steps.images.files }}', labelField: 'name', maxActive: 1, maxItems: 1000, confirmItems: true,
      steps: [
        command('mount', 'Make the image readable', { shell, script: placeholder(shell, 'makes the image readable (read-only)', mountExamples, outLine), inputs: [{ name: 'IMAGE', value: '{{ item.path }}' }], outputs: [{ name: 'dir', kind: 'path', required: true }] }, { onFailure: 'skip-item', retry: { count: 1, delaySec: 10 } }),
        { id: newId(), key: 'scan', kind: 'thor-scan', title: 'Scan the image', config: { scan: { ...emptyScanForm(), host: '{{ item.stem }}', roots: ['{{ steps.mount.dir }}'] }, incompleteCoverage: 'warn' }, retry: { count: 0, delaySec: 10 }, onFailure: 'skip-item' } as Step,
        { id: newId(), key: 'publish', kind: 'publish-reports', title: 'Publish the report', config: { scanStep: 'scan', reports: ['html'], destination: '{{ params.reportFolder }}', fileName: '{{ scan.hostname }}_{{ scan.date }}_{{ scan.id }}_{{ file.name }}', onCollision: 'fail' }, retry: { count: 2, delaySec: 30 }, onFailure: 'skip-item' } as Step
      ],
      cleanup: [
        asCleanup(command('unmount', 'Release the image', { shell, script: placeholder(shell, 'releases the image again', unmountExamples), inputs: [{ name: 'IMAGE', value: '{{ item.path }}' }, { name: 'DIR', value: '{{ steps.mount.dir ?? "" }}' }] }, { retry: { count: 2, delaySec: 10 } }), ['mount'])
      ]
    }
    def.steps = [
      { id: newId(), key: 'images', kind: 'find-files', title: 'Find the images', config: { directory: '{{ params.imageFolder }}', include: ['*.E01', '*.dd', '*.raw', '*.img', '*.vhd', '*.vhdx', '*.vmdk', '*.dmg'], exclude: [], recursive: false, hidden: false, limit: 1000 }, retry: { count: 0, delaySec: 10 }, onFailure: 'stop' } as Step,
      loop
    ]
    return def
  }

  def.parameters = [
    { name: 'hosts', label: 'Hosts and the share to scan', type: 'table', required: true, columns: ['host', 'share'], default: [['WKS001', 'C$']] },
    { name: 'user', label: 'User name', type: 'text', required: true },
    { name: 'password', label: 'Password', type: 'secret', required: true }
  ]
  const connectExamples = ps(shell)
    ? ['$cred = New-Object PSCredential($env:USER_NAME, (ConvertTo-SecureString $env:PASSWORD -AsPlainText -Force))', 'New-PSDrive -Name ("T" + $env:THOR_UI_ITEM_INDEX) -PSProvider FileSystem -Root "\\\\$env:HOST\\$env:SHARE" -Credential $cred -Persist', '$folder = "\\\\$env:HOST\\$env:SHARE"']
    : platform === 'darwin'
      ? ['mkdir -p "$THOR_UI_WORK_DIR/mnt" && mount_smbfs "//$USER_NAME@$HOST/$SHARE" "$THOR_UI_WORK_DIR/mnt"']
      : ['mkdir -p "$THOR_UI_WORK_DIR/mnt" && sshfs -o ro "$USER_NAME@$HOST:/" "$THOR_UI_WORK_DIR/mnt"']
  const disconnectExamples = ps(shell) ? ['Remove-PSDrive -Name ("T" + $env:THOR_UI_ITEM_INDEX)'] : platform === 'darwin' ? ['umount "$DIR"'] : ['fusermount -u "$DIR"']
  const loop: ForEachNode = {
    kind: 'for-each', id: newId(), key: 'host', title: 'For each host', collection: '{{ steps.hosts.items }}', labelField: 'host', maxActive: 1, maxItems: 1000, confirmItems: false,
    steps: [
      command('connect', 'Connect to the host', {
        shell,
        script: placeholder(shell, 'connects to the host and makes its file system readable', connectExamples, outLine),
        inputs: [{ name: 'HOST', value: '{{ item.host }}' }, { name: 'SHARE', value: '{{ item.share }}' }, { name: 'USER_NAME', value: '{{ params.user }}' }, { name: 'PASSWORD', value: '{{ params.password }}' }],
        outputs: [{ name: 'dir', kind: 'path', required: true }]
      }, { onFailure: 'skip-item', retry: { count: 1, delaySec: 15 } }),
      { id: newId(), key: 'scan', kind: 'thor-scan', title: 'Scan the share', config: { scan: { ...emptyScanForm(), host: '{{ item.host }}', roots: ['{{ steps.connect.dir }}'] }, incompleteCoverage: 'warn' }, retry: { count: 0, delaySec: 10 }, onFailure: 'skip-item' } as Step
    ],
    cleanup: [asCleanup(command('disconnect', 'Disconnect', { shell, script: placeholder(shell, 'disconnects from the host', disconnectExamples), inputs: [{ name: 'HOST', value: '{{ item.host }}' }, { name: 'DIR', value: '{{ steps.connect.dir ?? "" }}' }] }, { retry: { count: 2, delaySec: 10 } }), ['connect'])]
  }
  def.steps = [{ id: newId(), key: 'hosts', kind: 'input-list', title: 'The hosts', config: { columns: ['host', 'share'], rows: [], parameter: 'hosts' }, retry: { count: 0, delaySec: 10 }, onFailure: 'stop' } as Step, loop]
  return def
}
