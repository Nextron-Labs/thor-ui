import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { detectShells, runScript } from '../src/main/workflows/exec'
import { parseOutputs } from '../src/main/workflows/outputs'
import { excludeIssues, excludesEvidence, exclusionForms } from '../src/shared/excludes'
import { exampleDefinition, IMAGE_COMMANDS, SHARE_COMMANDS, type SystemCommands } from '../src/shared/workflow/examples'
import { resolveText } from '../src/shared/workflow/refs'
import type { ForEachNode, Step } from '../src/shared/workflow/types'

// The image commands that the example workflow shows for each system, run for REAL on the system they are for: a small disk image is made,
// made readable read-only, a file in it is read, and it is let go again. Mounting needs root on Linux and an administrator on Windows, so
// those run where that needs no password (the CI runners); elsewhere they are skipped. Arsenal Image Mounter is not installed on any of them.

const shells = detectShells()
const succeeds = (cmd: string, args: string[]) => {
  try {
    execFileSync(cmd, args, { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
const way = (id: string) => IMAGE_COMMANDS.find((w) => w.id === id)!
const SLOW_MS = 120000

let dir: string
let work: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-example-'))
  work = path.join(dir, 'work')
  fs.mkdirSync(work)
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

/** Runs one script of a way as a workflow step would, and returns its exit code and the values it reported. */
async function step(w: SystemCommands, part: 'setUp' | 'tearDown', env: Record<string, string>) {
  const outputFile = path.join(dir, `out-${part}.txt`)
  fs.writeFileSync(outputFile, '')
  const r = await runScript({
    shell: w.shell,
    interpreter: shells.find((s) => s.kind === w.shell)!.path!,
    script: w[part],
    scriptBase: path.join(dir, part),
    logFile: path.join(dir, `${part}.log`),
    secrets: [],
    env: { THOR_UI_OUTPUT: outputFile, THOR_UI_WORK_DIR: work, ...env }
  })
  const values = parseOutputs(fs.readFileSync(outputFile), [{ name: 'dir', kind: 'path', required: false }, { name: 'device', kind: 'text', required: false }]).values
  return { exitCode: r.exitCode, dir: values.dir as string | undefined, device: values.device as string | undefined, log: r.outputTail }
}

/** Makes it readable, finds the file in it, lets it go: the work folder is empty again. */
async function roundTrip(w: SystemCommands, image: string, file: string) {
  const up = await step(w, 'setUp', { IMAGE: image })
  expect(up.exitCode, up.log).toBe(0)
  expect(up.dir).toBeTruthy()
  try {
    expect(findFile(up.dir!, file), `${file} under ${up.dir}`).toBe(true)
  } finally {
    const down = await step(w, 'tearDown', { IMAGE: image, DEVICE: up.device ?? '' })
    expect(down.exitCode, down.log).toBe(0)
  }
  expect(fs.readdirSync(work)).toEqual([])
}

/** The file anywhere up to two folders deep (the volumes of an image are folders of their own on Linux and macOS). */
function findFile(root: string, name: string): boolean {
  const look = (d: string, depth: number): boolean =>
    fs.existsSync(path.join(d, name)) || (depth > 0 && fs.readdirSync(d, { withFileTypes: true }).some((e) => e.isDirectory() && look(path.join(d, e.name), depth - 1)))
  return look(root, 2)
}

describe.runIf(process.platform === 'darwin')('macOS: hdiutil', () => {
  it('mounts a raw image read-only and lets it go', async () => {
    const src = path.join(dir, 'src')
    fs.mkdirSync(src)
    fs.writeFileSync(path.join(src, 'marker.txt'), 'in the image\n')
    execFileSync('hdiutil', ['create', '-quiet', '-srcfolder', src, '-fs', 'MS-DOS FAT16', '-format', 'UDTO', '-layout', 'NONE', '-volname', 'EXAMPLE', path.join(dir, 'disk')])
    fs.renameSync(path.join(dir, 'disk.cdr'), path.join(dir, 'disk.dd'))
    await roundTrip(way('macos-hdiutil'), path.join(dir, 'disk.dd'), 'marker.txt')
    expect(execFileSync('hdiutil', ['info'], { encoding: 'utf8' })).not.toContain(dir)
  }, SLOW_MS)

  it('fails on an image without a file system and leaves nothing behind', async () => {
    fs.writeFileSync(path.join(dir, 'broken.dd'), Buffer.alloc(1024 * 1024, 0x5a))
    const w = way('macos-hdiutil')
    const up = await step(w, 'setUp', { IMAGE: path.join(dir, 'broken.dd') })
    expect(up.exitCode).not.toBe(0)
    expect(up.device).toBeUndefined()
    const down = await step(w, 'tearDown', { IMAGE: path.join(dir, 'broken.dd'), DEVICE: '' })
    expect(down.exitCode).toBe(0)
    expect(fs.readdirSync(work)).toEqual([])
  }, SLOW_MS)

  // Audit M-37: an image that is attached although the step that attached it reported no device (it failed half way): the release finds
  // the device by the image and lets it go.
  it('lets go of an image that is attached without a reported device', async () => {
    fs.writeFileSync(path.join(dir, 'half.dd'), Buffer.alloc(1024 * 1024, 0x5a))
    const image = path.join(dir, 'half.dd')
    execFileSync('hdiutil', ['attach', '-readonly', '-nomount', '-imagekey', 'diskimage-class=CRawDiskImage', image])
    try {
      expect(execFileSync('hdiutil', ['info'], { encoding: 'utf8' })).toContain('half.dd')
      const down = await step(way('macos-hdiutil'), 'tearDown', { IMAGE: image, DEVICE: '' })
      expect(down.exitCode, down.log).toBe(0)
      expect(execFileSync('hdiutil', ['info'], { encoding: 'utf8' })).not.toContain('half.dd')
    } finally {
      const left = /^image-path\s*:\s*(.*half\.dd)$[\s\S]*?^(\/dev\/disk\d+)\s/m.exec(execFileSync('hdiutil', ['info'], { encoding: 'utf8' }))
      if (left) execFileSync('hdiutil', ['detach', left[2]])
    }
  }, SLOW_MS)
})

// These attach disk images with root or administrator rights: on CI's throwaway machines, and elsewhere only when asked for.
const privileged = !!process.env.CI || process.env.THOR_UI_PRIVILEGED_TESTS === '1'
const linuxCanMount = privileged && process.platform === 'linux' && succeeds('sudo', ['-n', 'true']) && succeeds('mkfs.ext4', ['-V']) && succeeds('sfdisk', ['--version'])

describe.runIf(linuxCanMount)('Linux: losetup and mount', () => {
  const src = () => {
    const s = path.join(dir, 'src')
    fs.mkdirSync(s, { recursive: true })
    fs.writeFileSync(path.join(s, 'marker.txt'), 'in the image\n')
    return s
  }

  it('mounts an image of one file system read-only and lets it go', async () => {
    const image = path.join(dir, 'volume.img')
    execFileSync('mkfs.ext4', ['-q', '-F', '-d', src(), image, '8M'])
    await roundTrip(way('linux-loop'), image, 'marker.txt')
  }, SLOW_MS)

  it('mounts the partitions of a disk image read-only and lets it go', async () => {
    const image = path.join(dir, 'disk.img')
    fs.writeFileSync(image, Buffer.alloc(0))
    fs.truncateSync(image, 24 * 1024 * 1024)
    execFileSync('sfdisk', ['-q', image], { input: 'label: dos\nstart=2048, size=40960, type=83\n' })
    execFileSync('mkfs.ext4', ['-q', '-F', '-E', 'offset=1048576', '-d', src(), image, '20M'])
    await roundTrip(way('linux-loop'), image, 'marker.txt')
  }, SLOW_MS)
})

const windowsAdmin = privileged && process.platform === 'win32' && succeeds('net', ['session'])

describe.runIf(windowsAdmin)('Windows: Mount-DiskImage', () => {
  it('mounts a VHDX read-only and lets it go', async () => {
    // The long name of the temporary folder (not RUNNER~1): the disk image cmdlets know an image by its full name.
    const image = path.join(fs.realpathSync.native(dir), 'disk.vhdx')
    const letter = 'TUVWXYZRSPQ'.split('').find((l) => !fs.existsSync(`${l}:\\`))!
    const diskpart = (lines: string[]) => {
      const file = path.join(dir, 'diskpart.txt')
      fs.writeFileSync(file, lines.join('\r\n') + '\r\n')
      try {
        execFileSync('diskpart', ['/s', file], { encoding: 'utf8', stdio: 'pipe' })
      } catch (e) {
        throw new Error(`diskpart failed on ${lines.join(' / ')}:\n${(e as { stdout?: string }).stdout ?? String(e)}`)
      }
    }
    try {
      diskpart([`create vdisk file="${image}" maximum=64 type=expandable`, `select vdisk file="${image}"`, 'attach vdisk', 'convert mbr', 'create partition primary', 'format fs=ntfs quick label=EXAMPLE', `assign letter=${letter}`])
      fs.writeFileSync(`${letter}:\\marker.txt`, 'in the image\r\n')
      diskpart([`select vdisk file="${image}"`, 'detach vdisk'])
      try {
        await roundTrip(way('windows-builtin'), image, 'marker.txt')
      } catch (e) {
        // What Windows made of the disk, to see why from the CI log.
        const state = execFileSync(
          'powershell',
          [
            '-NoProfile',
            '-Command',
            `$d = Mount-DiskImage -ImagePath '${image}' -Access ReadOnly -PassThru | Get-Disk; Start-Sleep 3; $d | Format-List Number, IsOffline, IsReadOnly, PartitionStyle, OperationalStatus | Out-String; Get-Partition -DiskNumber $d.Number | Format-Table PartitionNumber, Type, Size, DriveLetter, AccessPaths -AutoSize | Out-String -Width 300; Dismount-DiskImage -ImagePath '${image}' | Out-Null`
          ],
          { encoding: 'utf8' }
        )
        throw new Error(`${(e as Error).message}\n${state}`)
      }
      const attached = execFileSync('powershell', ['-NoProfile', '-Command', `(Get-DiskImage -ImagePath '${image}').Attached`], { encoding: 'utf8' }).trim()
      expect(attached).toBe('False')
    } finally {
      // Whatever went wrong, the image must not stay attached: its folder could not be removed, and the runner would keep the disk.
      try {
        diskpart([`select vdisk file="${image}"`, 'detach vdisk'])
      } catch {
        // It was not attached.
      }
    }
  }, SLOW_MS)
})

describe('example commands', () => {
  const all = [...IMAGE_COMMANDS, ...SHARE_COMMANDS]
  const scripts = (shell: SystemCommands['shell']) => all.filter((w) => w.shell === shell).flatMap((w) => [`${w.id}-setUp`, `${w.id}-tearDown`].map((name, i) => ({ name, text: i ? w.tearDown : w.setUp })))
  const powershell = shells.find((s) => (s.kind === 'pwsh' || s.kind === 'powershell') && s.available)

  it('cover Linux, Windows and macOS, for images and for shares', () => {
    for (const list of [IMAGE_COMMANDS, SHARE_COMMANDS]) expect(new Set(list.map((w) => w.system))).toEqual(new Set(['linux', 'win32', 'darwin']))
  })

  // The share commands need a server to run against, so for them this is all that is checked.
  it.runIf(shells.find((s) => s.kind === 'bash')?.available)('are valid Bash where they are Bash', () => {
    for (const { name, text } of scripts('bash')) {
      const file = path.join(dir, `${name}.sh`)
      fs.writeFileSync(file, text)
      expect(succeeds(shells.find((s) => s.kind === 'bash')!.path!, ['-n', file]), name).toBe(true)
    }
  })

  it.runIf(!!powershell)('are valid PowerShell where they are PowerShell', () => {
    const check = path.join(dir, 'check.ps1')
    fs.writeFileSync(check, '$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($args[0], [ref]$null, [ref]$e); if ($e) { $e | ForEach-Object { $_.Message }; exit 1 }')
    for (const { name, text } of scripts('powershell')) {
      const file = path.join(dir, `${name}.ps1`)
      fs.writeFileSync(file, text)
      expect(succeeds(powershell!.path!, ['-NoProfile', '-NonInteractive', '-File', check, file]), name).toBe(true)
    }
  }, SLOW_MS)
})

// The sshfs ways need an SSH server to run against (checked by hand against a real one, see docs/workflows.md). What the scripts do around
// sshfs runs here for real, with stand-ins for sshfs, fusermount and umount on the PATH: what they report, and that nothing stays behind.
describe('sshfs', () => {
  const sshfs = SHARE_COMMANDS.filter((w) => w.id.endsWith('-sshfs'))
  const patternOf = (w: SystemCommands) => w.setUp.match(/'exclude=([^']+)'/)?.[1]
  const mnt = '/home/lab/THOR Lab Results/workflow-runs/2026-11-14_Scan remote file systems_1a2b/items/3/work/mnt'

  it('leaves out the host\'s /proc and /sys when all of it is mounted, and nothing else', () => {
    expect(sshfs.map((w) => w.system).sort()).toEqual(['darwin', 'linux'])
    for (const w of sshfs) {
      const pattern = patternOf(w)!
      expect(pattern, w.id).toBe(patternOf(sshfs[0]))
      // As THOR matches it: ignoring case, against the path as it is and with every / written as \.
      const re = new RegExp(pattern, 'i')
      const excluded = (p: string) => exclusionForms(p).some((f) => re.test(f))
      for (const p of ['proc', 'proc/kcore', 'proc/1/mem', 'sys', 'sys/kernel/debug/x']) expect(excluded(`${mnt}/${p}`), p).toBe(true)
      for (const p of ['', '/dev/shm/x', '/home/procedures/a', '/var/proc/x', '/system32', '/etc/sysctl.conf']) expect(excluded(`${mnt}${p}`), p).toBe(false)
      expect(excludesEvidence(pattern, [mnt])).toBe(false)
      expect(excludeIssues([pattern], [{ path: mnt, real: mnt }])).toEqual([])
    }
  })

  it('hands the exclusion to the scan of the remote example, which leaves nothing out without one', () => {
    const each = exampleDefinition('remote', 'linux').steps[1] as ForEachNode
    const connect = each.steps.find((s) => s.key === 'connect') as Extract<Step, { kind: 'command' }>
    const scan = each.steps.find((s) => s.key === 'scan') as Extract<Step, { kind: 'thor-scan' }>
    expect(connect.config.outputs).toContainEqual({ name: 'exclude', kind: 'text', required: false })
    const excludes = (value?: string) => resolveText(scan.config.scan.excludes, (p) => (p.join('.') === 'steps.connect.exclude' ? value : undefined)).value
    expect(excludes(undefined)).toBe('')
    expect(excludes(patternOf(sshfs[0]))).toBe(patternOf(sshfs[0]))
  })

  const bash = shells.find((s) => s.kind === 'bash')?.available && process.platform !== 'win32'
  /** Stand-ins on the PATH. A mount is a file named mounted in the mount point, which the stand-in of unmounting removes. */
  function standIns(sshfsScript: string) {
    const bin = path.join(dir, 'bin')
    fs.mkdirSync(bin)
    const tool = (name: string, body: string) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    tool('sshfs', sshfsScript)
    tool('fusermount3', 'exit 1')
    for (const name of ['fusermount', 'umount']) tool(name, 'for a; do M="$a"; done; [ -e "$M/mounted" ] || { echo "$M: not mounted" >&2; exit 1; }; rm "$M/mounted"')
    return bin
  }
  const run = (w: SystemCommands, part: 'setUp' | 'tearDown', bin: string, share: string) =>
    step(w, part, { PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOST: 'srv-linux-01', SHARE: share, USER_NAME: 'root', PASSWORD: 'pa ss:$x\'"' })

  for (const id of ['linux-sshfs', 'macos-sshfs']) {
    describe.runIf(bash)(id, () => {
      const w = () => SHARE_COMMANDS.find((x) => x.id === id)!

      it('mounts read-only with the password on standard input, reports the folder, and lets it go', async () => {
        // The stand-in records what it was given and "mounts" (the last argument but two is the mount point: ... MNT -o OPTIONS).
        const bin = standIns('cat > "$THOR_UI_WORK_DIR/../password"; echo "$@" > "$THOR_UI_WORK_DIR/../args"; M=$(eval echo "\\${$(($# - 2))}"); touch "$M/mounted"')
        for (const share of ['/', '/var/www']) {
          const up = await run(w(), 'setUp', bin, share)
          expect(up.exitCode, up.log).toBe(0)
          expect(up.dir).toBe(path.join(work, 'mnt'))
          expect(fs.readFileSync(path.join(dir, 'password'), 'utf8')).toBe('pa ss:$x\'"\n')
          const args = fs.readFileSync(path.join(dir, 'args'), 'utf8')
          expect(args).toContain(`root@srv-linux-01:${share} ${path.join(work, 'mnt')} -o ro,password_stdin,StrictHostKeyChecking=accept-new,`)
          const outputs = fs.readFileSync(path.join(dir, 'out-setUp.txt'), 'utf8')
          if (share === '/') expect(outputs).toContain(`exclude=${patternOf(w())}\n`)
          else expect(outputs).not.toContain('exclude=')
          expect(fs.readdirSync(work)).toEqual(['mnt'])
          const down = await run(w(), 'tearDown', bin, share)
          expect(down.exitCode, down.log).toBe(0)
          expect(fs.readdirSync(work)).toEqual([])
        }
      })

      it('says why it could not connect, and leaves nothing behind', async () => {
        const bin = standIns('cat > /dev/null; echo "root@srv-linux-01: Permission denied (publickey,password)." >&2; echo "read: Connection reset by peer" >&2; exit 1')
        const up = await run(w(), 'setUp', bin, '/')
        expect(up.exitCode).toBe(1)
        expect(up.dir).toBeUndefined()
        expect(up.log).toContain('Permission denied')
        // Linux passes -v, so ssh's reason comes through; sshfs's own line after it is left out there, so the reason is the last line.
        if (id === 'linux-sshfs') expect(up.log.trim().split('\n').pop()).toBe('root@srv-linux-01: Permission denied (publickey,password).')
        expect(fs.readdirSync(work)).toEqual([])
        const down = await run(w(), 'tearDown', bin, '/')
        expect(down.exitCode, down.log).toBe(0)
      })

      it('lets go of a mount that is still there, and fails while it cannot', async () => {
        const bin = standIns('exit 1')
        const m = path.join(work, 'mnt')
        fs.mkdirSync(m)
        fs.writeFileSync(path.join(m, 'mounted'), '')
        const down = await run(w(), 'tearDown', bin, '/')
        expect(down.exitCode, down.log).toBe(0)
        expect(fs.readdirSync(work)).toEqual([])
        // Something in it that unmounting does not take away (on a real mount: a busy one): rmdir refuses, the step fails and is retried.
        fs.mkdirSync(m)
        fs.writeFileSync(path.join(m, 'busy'), '')
        const busy = await run(w(), 'tearDown', bin, '/')
        expect(busy.exitCode).not.toBe(0)
        fs.rmSync(m, { recursive: true })
      })
    })
  }
})
