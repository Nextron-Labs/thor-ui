import { emptyScanForm } from '../scanForm'
import { defaultShell, newDefinition, newId, PLACEHOLDER } from './steps'
import type { CleanupStep, CommandConfig, ForEachNode, ShellKind, Step, WorkflowDefinition } from './types'

/**
 * Starting points for New from example: the three scenarios the feature was made for. Scanning subdirectories works as it is. Making an image
 * readable and connecting to a remote system depend on the system and the tools of each lab, so those commands are placeholders: they say
 * what to replace and show ways to do it on Linux, Windows and macOS, fail when run, and validation keeps the workflow from starting until
 * they have been replaced.
 */

export interface ExampleInfo {
  key: 'subdirectories' | 'images' | 'remote'
  name: string
  description: string
}

/** Folders that Scan every subdirectory takes (Find folders: Most matches; For each: Most items). */
export const SUBDIRECTORY_LIMIT = 10000

export const EXAMPLES: ExampleInfo[] = [
  { key: 'subdirectories', name: 'Scan every subdirectory', description: 'One scan for each folder below a directory (up to 10,000), named after the folder, and one for the files directly in the directory. With a higher depth every file is still scanned once. Starts on all of them without asking. Works as it is.' },
  { key: 'images', name: 'Process disk images', description: 'Finds images, makes each readable with your command, scans it, publishes the report and releases the image. Replace the two example commands.' },
  { key: 'remote', name: 'Scan remote file systems', description: 'Connects to each host of a list with your command (a Windows share, or a folder over SSH), scans it and disconnects. Replace the two example commands.' }
]

const command = (key: string, title: string, config: Partial<CommandConfig> & { shell: ShellKind; script: string }, extra: Partial<Step> = {}): Step =>
  ({ id: newId(), key, kind: 'command', title, config: { inputs: [], outputs: [], timeoutMin: 60, checks: { exitCodes: [0] }, ...config }, retry: { count: 0, delaySec: 10 }, onFailure: 'stop', ...extra }) as Step

const asCleanup = (s: Step, undoes: string[]): CleanupStep => ({ ...s, when: ['success', 'failure', 'cancelled'], undoes }) as CleanupStep

/**
 * One way to do the system-specific part of an example on one system: making an image readable and letting it go again, or connecting to a
 * share and disconnecting. The examples show all of them as comments, the one for this computer first; tests/workflow-example-commands.test.ts
 * runs them for real where the system of the test allows it.
 */
export interface SystemCommands {
  id: string
  system: 'linux' | 'win32' | 'darwin'
  shell: ShellKind
  /** The way in a few words, for the step that undoes it. */
  name: string
  /** What it handles and what it needs. */
  about: string
  setUp: string
  tearDown: string
}

const SYSTEM_NAME: Record<SystemCommands['system'], string> = { linux: 'Linux', win32: 'Windows', darwin: 'macOS' }

export const IMAGE_COMMANDS: SystemCommands[] = [
  {
    id: 'linux-loop',
    name: 'losetup and mount',
    system: 'linux',
    shell: 'bash',
    about:
      'raw images (.dd, .raw, .img) through a read-only loop device, each file system of the image in a folder of its own. losetup and mount need root, and a command here cannot type a password: run THOR UI as root, or allow losetup, mount and umount without a password in sudoers. E01: ewfmount (libewf) first; VMDK and VHDX: qemu-nbd --read-only.',
    setUp: String.raw`M="$THOR_UI_WORK_DIR/mnt"
DEV=$(sudo losetup --find --show --read-only --partscan "$IMAGE") || exit 1
echo "device=$DEV" >> "$THOR_UI_OUTPUT"
for P in "$DEV" "$DEV"p*; do
  [ -b "$P" ] || continue
  T="$M/$(basename "$P")"; mkdir -p "$T"
  sudo mount -o ro,noexec,nodev,nosuid "$P" "$T" 2>/dev/null || sudo mount -o ro,noload,noexec,nodev,nosuid "$P" "$T" 2>/dev/null || rmdir "$T"
done
[ -n "$(ls -A "$M" 2>/dev/null)" ] || { echo "No file system in the image could be mounted." >&2; rmdir "$M" 2>/dev/null; exit 1; }
echo "dir=$M" >> "$THOR_UI_OUTPUT"`,
    tearDown: String.raw`M="$THOR_UI_WORK_DIR/mnt"
if [ -d "$M" ]; then
  for T in "$M"/*/; do [ -d "$T" ] && sudo umount "$T" && rmdir "$T"; done
  rmdir "$M" || exit 1
fi
# Every loop device of this image, also when the mount step failed before it could report one.
for D in $(sudo losetup -j "$IMAGE" | cut -d: -f1); do sudo losetup -d "$D" || exit 1; done`
  },
  {
    id: 'windows-builtin',
    name: 'Mount-DiskImage',
    system: 'win32',
    shell: 'powershell',
    about:
      'VHD and VHDX, which Windows mounts itself; run THOR UI as administrator. The largest partition is scanned (on the disk of a Windows system, the Windows volume); Windows does not always give a read-only disk a drive letter, so it gets one here.',
    setUp: String.raw`$disk = Mount-DiskImage -ImagePath $env:IMAGE -Access ReadOnly -PassThru | Get-Disk
if ($disk.IsOffline) { Set-Disk -Number $disk.Number -IsOffline $false }
$part = Get-Partition -DiskNumber $disk.Number | Where-Object Type -ne 'Reserved' | Sort-Object Size -Descending | Select-Object -First 1
for ($i = 0; $part -and -not $part.DriveLetter -and $i -lt 10; $i++) { Start-Sleep -Milliseconds 500; $part = Get-Partition -DiskNumber $disk.Number -PartitionNumber $part.PartitionNumber }
if ($part -and -not $part.DriveLetter) { Add-PartitionAccessPath -DiskNumber $disk.Number -PartitionNumber $part.PartitionNumber -AssignDriveLetter; $part = Get-Partition -DiskNumber $disk.Number -PartitionNumber $part.PartitionNumber }
if (-not $part.DriveLetter) { Dismount-DiskImage -ImagePath $env:IMAGE | Out-Null; Write-Error 'No partition of the image could be given a drive letter.'; exit 1 }
"dir=$($part.DriveLetter):\" | Out-File -Append -Encoding utf8 $env:THOR_UI_OUTPUT`,
    tearDown: String.raw`$ErrorActionPreference = 'Stop'
if ((Get-DiskImage -ImagePath $env:IMAGE).Attached) { Dismount-DiskImage -ImagePath $env:IMAGE | Out-Null }`
  },
  {
    id: 'windows-aim',
    name: 'Arsenal Image Mounter',
    system: 'win32',
    shell: 'powershell',
    about:
      'raw images (.dd), E01 and VMDK (aim_cli.exe on the PATH; E01 needs libewf.dll next to it); run THOR UI as administrator. The first volume with a drive letter is scanned.',
    setUp: String.raw`$out = aim_cli --mount --readonly --online --filename="$env:IMAGE" --background
$device = ($out | Select-String 'Device number (\w+)').Matches | Select-Object -First 1
if (-not $device) { Write-Error ($out -join [Environment]::NewLine); exit 1 }
"device=$($device.Groups[1].Value)" | Out-File -Append -Encoding utf8 $env:THOR_UI_OUTPUT
$at = ($out | Select-String 'Mounted at (\S.*)').Matches | Select-Object -First 1
if (-not $at) { Write-Error 'No volume of the image has a drive letter.'; exit 1 }
"dir=$($at.Groups[1].Value.Trim())" | Out-File -Append -Encoding utf8 $env:THOR_UI_OUTPUT`,
    tearDown: String.raw`$ErrorActionPreference = 'Stop'
if ($env:DEVICE) { aim_cli --dismount=$env:DEVICE; if ($LASTEXITCODE) { exit $LASTEXITCODE } }`
  },
  {
    id: 'macos-hdiutil',
    name: 'hdiutil',
    system: 'darwin',
    shell: 'bash',
    about:
      'raw images (.dd, .raw, .img), each volume of the image in a folder of its own. For a .dmg leave out -imagekey diskimage-class=CRawDiskImage. hdiutil cannot read E01 or VMDK: convert them to raw images first (ewfexport of libewf, qemu-img convert).',
    setUp: String.raw`M="$THOR_UI_WORK_DIR/mnt"
mkdir -p "$M"
OUT=$(hdiutil attach -readonly -nobrowse -noautoopen -imagekey diskimage-class=CRawDiskImage -mountroot "$M" "$IMAGE") || { rmdir "$M"; exit 1; }
echo "device=$(echo "$OUT" | awk 'NR==1 {print $1}')" >> "$THOR_UI_OUTPUT"
echo "dir=$M" >> "$THOR_UI_OUTPUT"`,
    tearDown: String.raw`M="$THOR_UI_WORK_DIR/mnt"
D="$DEVICE"
if [ -z "$D" ]; then
  # The mount step failed before it could report the device: look it up by the image (hdiutil lists it under the image's real path).
  REAL="$(cd "$(dirname "$IMAGE")" 2>/dev/null && pwd -P)/$(basename "$IMAGE")"
  D=$(hdiutil info | awk -v a="$IMAGE" -v b="$REAL" '/^image-path/ { p = substr($0, index($0, ":") + 2); next } (p == a || p == b) && $1 ~ /^\/dev\/disk[0-9]+$/ { print $1; exit }')
fi
[ -z "$D" ] || hdiutil detach "$D" || exit 1
[ ! -d "$M" ] || rmdir "$M"`
  }
]

/**
 * What the sshfs ways have in common. Over SSH the host's /proc and /sys are ordinary files to THOR: it leaves out its own by the type of
 * file system, not by name. Scanning / through sshfs as root, THOR read /proc/kcore (279 TB on the test host) and the x86 build died under
 * Rosetta trying to map it; with the two folders left out the same scan finished in 34 s. /dev stays in: its devices are not files THOR
 * reads, and /dev/shm is where malware likes to sit.
 */
const SSHFS_ABOUT =
  "a Linux or Unix host over SSH, without root on this computer. SHARE is the folder on the host, / for all of it: then the host's /proc and /sys are reported as exclude and left out of the scan, because they are its running kernel, not files (/proc/kcore alone is hundreds of terabytes). THOR reads only what the account may read, so a whole system needs root. A host seen for the first time is trusted and added to ~/.ssh/known_hosts, one whose key has changed is refused, and with an SSH key of the account THOR UI runs as the password is not used. A host that stops answering is given up after about a minute."
const SSH_OPTIONS = 'StrictHostKeyChecking=accept-new,ServerAliveInterval=15,ServerAliveCountMax=3'

export const SHARE_COMMANDS: SystemCommands[] = [
  {
    id: 'linux-cifs',
    name: 'cifs-utils',
    system: 'linux',
    shell: 'bash',
    about: 'a Windows share (cifs-utils). mount needs root, and sudo would drop the password variable: run THOR UI as root.',
    setUp: String.raw`M="$THOR_UI_WORK_DIR/mnt"
mkdir -p "$M"
PASSWD="$PASSWORD" mount -t cifs "//$HOST/$SHARE" "$M" -o ro,username="$USER_NAME" || { rmdir "$M"; exit 1; }
echo "dir=$M" >> "$THOR_UI_OUTPUT"`,
    tearDown: String.raw`M="$THOR_UI_WORK_DIR/mnt"
[ -d "$M" ] || exit 0
if mountpoint -q "$M"; then umount "$M" || exit 1; fi
rmdir "$M"`
  },
  {
    id: 'linux-sshfs',
    name: 'sshfs',
    system: 'linux',
    shell: 'bash',
    about: `${SSHFS_ABOUT} sshfs 3 (fuse3): -v passes on why ssh could not connect, and sshfs's own "read: Connection reset by peer" after it is left out, so the reason is the last line of the output.`,
    // ssh keeps the error output it was started with for as long as the host is mounted: a file, removed at once, rather than the step's
    // own output, which it would hold open until the host is let go (everything ssh wrote meanwhile would go on into the step's log).
    setUp: String.raw`M="$THOR_UI_WORK_DIR/mnt"
mkdir -p "$M"
printf '%s\n' "$PASSWORD" | sshfs -v "$USER_NAME@$HOST:$SHARE" "$M" -o ro,password_stdin,${SSH_OPTIONS} 2>"$M.err"
R=$?
grep -v '^read: Connection reset by peer$' "$M.err" >&2; rm -f "$M.err"
[ $R = 0 ] || { rmdir "$M"; exit 1; }
echo "dir=$M" >> "$THOR_UI_OUTPUT"
[ "$SHARE" != / ] || echo 'exclude=/work/mnt/(proc|sys)(/|$)' >> "$THOR_UI_OUTPUT"`,
    // A connection that broke leaves the mount point unreadable ("Transport endpoint is not connected"), so mountpoint and [ -d ] both say
    // there is nothing to release: fusermount is always tried, and rmdir says whether the folder is free again.
    tearDown: String.raw`M="$THOR_UI_WORK_DIR/mnt"
fusermount3 -u "$M" 2>/dev/null || fusermount -u "$M" 2>/dev/null
[ ! -d "$M" ] || rmdir "$M"`
  },
  {
    id: 'windows-smb',
    name: 'New-SmbMapping',
    system: 'win32',
    shell: 'powershell',
    about: 'a share without a drive letter; THOR scans the UNC path.',
    setUp: String.raw`New-SmbMapping -RemotePath "\\$env:HOST\$env:SHARE" -UserName $env:USER_NAME -Password $env:PASSWORD -ErrorAction Stop | Out-Null
"dir=\\$env:HOST\$env:SHARE" | Out-File -Append -Encoding utf8 $env:THOR_UI_OUTPUT`,
    tearDown: String.raw`if (Get-SmbMapping -RemotePath "\\$env:HOST\$env:SHARE" -ErrorAction SilentlyContinue) { Remove-SmbMapping -RemotePath "\\$env:HOST\$env:SHARE" -Force }`
  },
  {
    id: 'macos-smbfs',
    name: 'mount_smbfs',
    system: 'darwin',
    shell: 'bash',
    about:
      'a Windows share. The password is part of the address: other processes of this Mac can see it while the share connects, and characters such as @ : / % must be written URL-encoded (%40).',
    setUp: String.raw`M="$THOR_UI_WORK_DIR/mnt"
mkdir -p "$M"
mount_smbfs -o rdonly "//$USER_NAME:$PASSWORD@$HOST/$SHARE" "$M" || { rmdir "$M"; exit 1; }
echo "dir=$M" >> "$THOR_UI_OUTPUT"`,
    tearDown: String.raw`M="$THOR_UI_WORK_DIR/mnt"
[ -d "$M" ] || exit 0
if [ "$(stat -f %d "$M")" != "$(stat -f %d "$M/..")" ]; then umount "$M" || exit 1; fi
rmdir "$M"`
  },
  {
    id: 'macos-sshfs',
    name: 'sshfs',
    system: 'darwin',
    shell: 'bash',
    about: `${SSHFS_ABOUT} Needs macFUSE and its SSHFS. When it fails with nothing but "Connection reset by peer", ssh to the host in Terminal shows why.`,
    setUp: String.raw`M="$THOR_UI_WORK_DIR/mnt"
mkdir -p "$M"
printf '%s\n' "$PASSWORD" | sshfs "$USER_NAME@$HOST:$SHARE" "$M" -o ro,password_stdin,${SSH_OPTIONS} || { rmdir "$M"; exit 1; }
echo "dir=$M" >> "$THOR_UI_OUTPUT"
[ "$SHARE" != / ] || echo 'exclude=/work/mnt/(proc|sys)(/|$)' >> "$THOR_UI_OUTPUT"`,
    tearDown: String.raw`M="$THOR_UI_WORK_DIR/mnt"
umount "$M" 2>/dev/null
[ ! -d "$M" ] || rmdir "$M"`
  }
]

const SHELL_NAME: Partial<Record<ShellKind, string>> = { bash: 'Bash', powershell: 'PowerShell', pwsh: 'PowerShell' }

/**
 * A command that has to be replaced: what it should do, the ways to do it on each system as comments (this computer's first), then a line
 * that fails, so that the step cannot pass unchanged. Each paragraph is one line, which the script field wraps to its width.
 */
function placeholder(shell: ShellKind, platform: string, what: string, intro: string, ways: { system: SystemCommands['system']; shell: ShellKind; heading: string; script: string }[]): string {
  const c = shell === 'cmd' ? 'REM' : '#'
  const ordered = [...ways.filter((w) => w.system === platform), ...ways.filter((w) => w.system !== platform)]
  const lines = [
    `${c} ${PLACEHOLDER}: replace this example with the command that ${what}.`,
    `${c} ${intro}`,
    ...ordered.flatMap((w) => [
      c,
      `${c} ${SYSTEM_NAME[w.system]}, ${SHELL_NAME[w.shell] ?? w.shell}, ${w.heading}`,
      ...w.script.split('\n').map((l) => `${c}   ${l}`)
    ])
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

const setUps = (list: SystemCommands[]) => list.map((w) => ({ ...w, heading: `${w.name}: ${w.about}`, script: w.setUp }))
const tearDowns = (list: SystemCommands[]) => list.map((w) => ({ ...w, heading: `${w.name}:`, script: w.tearDown }))

export function exampleDefinition(key: ExampleInfo['key'], platform: string): WorkflowDefinition {
  const info = EXAMPLES.find((e) => e.key === key)!
  const def = newDefinition(info.name)
  def.description = info.description
  const shell = defaultShell(platform)

  if (key === 'subdirectories') {
    def.parameters = [{ name: 'folder', label: 'Directory with one folder per system', type: 'path', required: true }]
    // A case directory can hold thousands of system folders: the run starts on all of them without a list to tick, and both limits are well
    // above that. The choice is still one checkbox away in For each, for a directory where only some folders are meant.
    // Find folders splits the directory, so a higher depth never scans a file twice or leaves one out: item.evidence is the folder, or the
    // folder with :NOWALK for the files directly in a folder above the depth (and in the directory itself).
    const loop: ForEachNode = {
      kind: 'for-each', id: newId(), key: 'folder', title: 'For each folder', collection: '{{ steps.folders.folders }}', labelField: 'label', maxActive: 1, maxItems: SUBDIRECTORY_LIMIT, confirmItems: false,
      steps: [{ id: newId(), key: 'scan', kind: 'thor-scan', title: 'Scan the folder', config: { scan: { ...emptyScanForm(), host: '{{ item.name }}', roots: ['{{ item.evidence }}'] }, incompleteCoverage: 'warn' }, retry: { count: 0, delaySec: 10 }, onFailure: 'skip-item' } as Step],
      cleanup: []
    }
    def.steps = [
      { id: newId(), key: 'folders', kind: 'find-folders', title: 'Find the folders', config: { directory: '{{ params.folder }}', include: ['*'], exclude: [], depth: 1, split: true, hidden: false, limit: SUBDIRECTORY_LIMIT }, retry: { count: 0, delaySec: 10 }, onFailure: 'stop' } as Step,
      loop
    ]
    return def
  }

  if (key === 'images') {
    def.parameters = [
      { name: 'imageFolder', label: 'Folder with the images', type: 'path', required: true },
      { name: 'reportFolder', label: 'Folder for the reports', type: 'path', required: true }
    ]
    const mountScript = placeholder(
      shell,
      platform,
      'makes the image readable (read-only)',
      'The image is in the input IMAGE ($IMAGE in Bash, $env:IMAGE in PowerShell). Report the folder THOR should scan as dir, and what "Release the image" needs to let the image go as device. Ways to do it on each system, in the shell named with it:',
      setUps(IMAGE_COMMANDS)
    )
    const releaseScript = placeholder(
      shell,
      platform,
      'releases the image again',
      'It gets the image as IMAGE and the device that "Make the image readable" reported as DEVICE. The ways that go with those of "Make the image readable":',
      tearDowns(IMAGE_COMMANDS)
    )
    const loop: ForEachNode = {
      kind: 'for-each', id: newId(), key: 'image', title: 'For each image', collection: '{{ steps.images.files }}', labelField: 'name', maxActive: 1, maxItems: 1000, confirmItems: true,
      steps: [
        command('mount', 'Make the image readable', { shell, script: mountScript, inputs: [{ name: 'IMAGE', value: '{{ item.path }}' }], outputs: [{ name: 'dir', kind: 'path', required: true }, { name: 'device', kind: 'text', required: false }] }, { onFailure: 'skip-item', retry: { count: 1, delaySec: 10 } }),
        { id: newId(), key: 'scan', kind: 'thor-scan', title: 'Scan the image', config: { scan: { ...emptyScanForm(), host: '{{ item.stem }}', roots: ['{{ steps.mount.dir }}'] }, incompleteCoverage: 'warn' }, retry: { count: 0, delaySec: 10 }, onFailure: 'skip-item' } as Step,
        { id: newId(), key: 'publish', kind: 'publish-reports', title: 'Publish the report', config: { scanStep: 'scan', reports: ['html'], destination: '{{ params.reportFolder }}', fileName: '{{ scan.hostname }}_{{ scan.date }}_{{ scan.id }}_{{ file.name }}', onCollision: 'fail' }, retry: { count: 2, delaySec: 30 }, onFailure: 'skip-item' } as Step
      ],
      cleanup: [
        asCleanup(command('unmount', 'Release the image', { shell, script: releaseScript, inputs: [{ name: 'IMAGE', value: '{{ item.path }}' }, { name: 'DEVICE', value: '{{ steps.mount.device ?? "" }}' }] }, { retry: { count: 2, delaySec: 10 } }), ['mount'])
      ]
    }
    def.steps = [
      { id: newId(), key: 'images', kind: 'find-files', title: 'Find the images', config: { directory: '{{ params.imageFolder }}', include: ['*.E01', '*.dd', '*.raw', '*.img', '*.vhd', '*.vhdx', '*.vmdk', '*.dmg'], exclude: [], recursive: false, hidden: false, limit: 1000 }, retry: { count: 0, delaySec: 10 }, onFailure: 'stop' } as Step,
      loop
    ]
    return def
  }

  def.parameters = [
    { name: 'hosts', label: 'Hosts and the share or folder to scan', type: 'table', required: true, columns: ['host', 'share'], default: [['WKS001', 'C$']] },
    { name: 'user', label: 'User name', type: 'text', required: true },
    { name: 'password', label: 'Password', type: 'secret', required: true }
  ]
  const connectScript = placeholder(
    shell,
    platform,
    'connects to the host and makes its file system readable',
    'The host, the share (over SSH: the folder on the host) and the account are in the inputs HOST, SHARE, USER_NAME and PASSWORD ($HOST in Bash, $env:HOST in PowerShell). Report the folder or path THOR should scan as dir, and, if the scan has to leave something in it out, a pattern for its Exclusions as exclude. Ways to do it on each system, in the shell named with it:',
    setUps(SHARE_COMMANDS)
  )
  const disconnectScript = placeholder(shell, platform, 'disconnects from the host', 'It gets HOST and SHARE. The ways that go with those of "Connect to the host":', tearDowns(SHARE_COMMANDS))
  const loop: ForEachNode = {
    kind: 'for-each', id: newId(), key: 'host', title: 'For each host', collection: '{{ steps.hosts.items }}', labelField: 'host', maxActive: 1, maxItems: 1000, confirmItems: false,
    steps: [
      command('connect', 'Connect to the host', {
        shell,
        script: connectScript,
        inputs: [{ name: 'HOST', value: '{{ item.host }}' }, { name: 'SHARE', value: '{{ item.share }}' }, { name: 'USER_NAME', value: '{{ params.user }}' }, { name: 'PASSWORD', value: '{{ params.password }}' }],
        outputs: [{ name: 'dir', kind: 'path', required: true }, { name: 'exclude', kind: 'text', required: false }]
      }, { onFailure: 'skip-item', retry: { count: 1, delaySec: 15 } }),
      {
        id: newId(), key: 'scan', kind: 'thor-scan', title: 'Scan the share',
        description: 'Its Exclusions (under Advanced) take what "Connect to the host" reports as exclude: the host\'s /proc and /sys when sshfs mounted all of it, nothing for a Windows share.',
        config: { scan: { ...emptyScanForm(), host: '{{ item.host }}', roots: ['{{ steps.connect.dir }}'], excludes: '{{ steps.connect.exclude ?? "" }}' }, incompleteCoverage: 'warn' }, retry: { count: 0, delaySec: 10 }, onFailure: 'skip-item'
      } as Step
    ],
    cleanup: [asCleanup(command('disconnect', 'Disconnect', { shell, script: disconnectScript, inputs: [{ name: 'HOST', value: '{{ item.host }}' }, { name: 'SHARE', value: '{{ item.share }}' }] }, { retry: { count: 2, delaySec: 10 } }), ['connect'])]
  }
  def.steps = [{ id: newId(), key: 'hosts', kind: 'input-list', title: 'The hosts', config: { columns: ['host', 'share'], rows: [], parameter: 'hosts' }, retry: { count: 0, delaySec: 10 }, onFailure: 'stop' } as Step, loop]
  return def
}
