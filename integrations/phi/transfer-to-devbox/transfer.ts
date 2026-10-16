/** The /transfer-to-devbox pipeline: preflight, sync + verify, split, confirm. No phi UI here. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { homedir } from 'node:os'
import {
  MIN_DB_VERSION,
  buildProbeScript,
  buildRunCommand,
  buildShellNewCommand,
  compareCopies,
  homeRelative,
  listShellSessions,
  parseDbVersion,
  parseDevices,
  parseProbe,
  pickDevice,
  remoteSessionArg,
  shellNameFor,
  uniqueShellName,
  versionAtLeast,
  type DbDevice
} from './lib.ts'
import { failureText, run, which } from './run.ts'

export const DEFAULT_LAUNCHER = 'opus'
export const CONFIRM_TIMEOUT_MS = 150_000
const POLL_MS = 1_500

export type Outcome =
  | { kind: 'handoff'; name: string; device: string; split: string; forca: string; note?: string }
  | { kind: 'unconfirmed'; name: string; device: DbDevice; split: string; db: string; forca: string }
  | { kind: 'failed'; message: string }
  | { kind: 'cancelled' }

export type Progress = {
  step(message: string): void
  done(message: string): void
  signal: AbortSignal
}

export class Cancelled extends Error {}

export type TransferInput = {
  sessionFile: string
  sessionId: string
  sessionName: string | undefined
  cwd: string
  launcher: string
  requestedDevice: string | undefined
}

export async function transfer(input: TransferInput, progress: Progress): Promise<Outcome> {
  const { signal } = progress
  const check = (): void => {
    if (signal.aborted) {throw new Cancelled()}
  }

  // 0. Forca pane + tools.
  progress.step('Checking Forca and the devbox CLI…')
  const terminal = process.env.ORCA_TERMINAL_HANDLE
  const forca = which(process.env.ORCA_CLI_COMMAND ?? 'forca') ?? which('forca')
  if (terminal === undefined || terminal.length === 0 || forca === undefined) {
    return { kind: 'failed', message: 'Not running in a Forca pane (no ORCA_TERMINAL_HANDLE / forca CLI), so the pane cannot be split.' }
  }
  const db = which('db') ?? which('devbox-cli')
  if (db === undefined) {return { kind: 'failed', message: 'The Devbox CLI `db` is not on PATH.' }}
  const versionRun = await run(db, ['--version'], { timeoutMs: 15_000, signal })
  check()
  const version = parseDbVersion(versionRun.stdout)
  if (version === undefined) {return { kind: 'failed', message: `Could not read \`db --version\`: ${failureText(versionRun)}` }}
  if (!versionAtLeast(version, MIN_DB_VERSION)) {
    return { kind: 'failed', message: `Devbox ${version.join('.')} is too old: /transfer-to-devbox needs ${MIN_DB_VERSION.join('.')}+ (db shell new --run). Update db first.` }
  }

  // 1. Device.
  const deviceRun = await run(db, ['device', '--json'], { timeoutMs: 20_000, signal })
  check()
  const picked = pickDevice(parseDevices(safeJson(deviceRun.stdout)), input.requestedDevice)
  if ('error' in picked) {return { kind: 'failed', message: picked.error }}
  const device = picked
  progress.done(`db ${version.join('.')} · device ${device.device} (${device.username}@${device.host})`)

  // 2. Sync + verify (one re-sync when the devbox copy is behind or the local file moved).
  const home = homedir()
  const sessionRel = homeRelative(input.sessionFile, home)
  const cwdRel = homeRelative(input.cwd, home)
  let launcher = input.launcher
  let note: string | undefined
  let probe: ReturnType<typeof parseProbe> | undefined
  let local: { size: number; sha: string } | undefined
  for (let attempt = 1; attempt <= 2; attempt++) {
    local = await fileDigest(input.sessionFile)
    check()
    progress.step(attempt === 1 ? 'db sync (workspace + phi transcripts)…' : 'db sync again…')
    const sync = await run(db, ['sync', '--device', device.device, '--wake', '--plain'], {
      timeoutMs: 20 * 60_000,
      signal,
      onLine: (line) => progress.step(`db sync · ${line.replace(/^\S+Z\s+/u, '')}`)
    })
    check()
    if (sync.code !== 0) {return { kind: 'failed', message: `db sync failed: ${failureText(sync)}` }}
    progress.done(attempt === 1 ? 'db sync' : 'db sync (retry)')

    progress.step(`Verifying the transcript on ${device.device}…`)
    const probeRun = await run('ssh', [...sshArgs(device), 'sh', '-s'], {
      timeoutMs: 60_000,
      signal,
      input: buildProbeScript({ sessionFile: input.sessionFile, ...(sessionRel === undefined ? {} : { sessionRel }), cwd: input.cwd, ...(cwdRel === undefined ? {} : { cwdRel }), launcher })
    })
    check()
    if (probeRun.code !== 0) {return { kind: 'failed', message: `ssh ${device.username}@${device.host} failed: ${failureText(probeRun)}` }}
    probe = parseProbe(probeRun.stdout)
    const state = compareCopies(local, probe)
    const after = await fileDigest(input.sessionFile)
    const movedLocally = after.sha !== local.sha
    if (state === 'match' && !movedLocally) {break}
    if (state === 'ahead') {
      return { kind: 'failed', message: `The devbox copy is newer (${String(probe.size)} B vs ${String(local.size)} B here): this session already continued on ${device.device}. Resume it there instead.` }
    }
    if (state === 'diverged') {
      return { kind: 'failed', message: 'The devbox copy has the same size but different content; refusing to overwrite either side.' }
    }
    if (attempt === 2) {
      const why = movedLocally ? 'the local transcript kept changing' : state === 'missing' ? 'the transcript never reached the devbox (is the phi-sessions lane set up?)' : 'the devbox copy is still behind'
      return { kind: 'failed', message: `Transcript not in sync after two passes: ${why}.` }
    }
  }
  if (probe === undefined || local === undefined || probe.path === undefined) {return { kind: 'failed', message: 'Internal: no probe result.' }}
  if (probe.cwd === undefined) {
    return { kind: 'failed', message: `Neither ${input.cwd} nor ~/${cwdRel ?? '?'} exists on ${device.device}.` }
  }
  if (!probe.launcher) {
    if (launcher === DEFAULT_LAUNCHER && probe.phi) {
      launcher = 'phi'
      note = `(no "${DEFAULT_LAUNCHER}" alias on ${device.device}; started plain phi)`
    } else {
      return { kind: 'failed', message: `"${launcher.split(/\s+/u)[0] ?? launcher}" does not resolve in the devbox shell (set PHI_TRANSFER_LAUNCHER).` }
    }
  }
  progress.done(`Transcript verified on ${device.device} (${formatBytes(local.size)}, sha256 ${local.sha.slice(0, 12)})`)

  // 3. Name the devbox shell after the session.
  progress.step('Picking a devbox shell name…')
  const lsRun = await run(db, ['shell', 'ls', '--device', device.device, '--json'], { timeoutMs: 30_000, signal })
  check()
  const taken = new Set(listShellSessions(safeJson(lsRun.stdout)).map((s) => s.name).filter((n): n is string => n !== undefined))
  const name = uniqueShellName(shellNameFor(input.sessionName, input.sessionId), taken)
  const sessionArg = remoteSessionArg({ sessionId: input.sessionId, localSessionFile: input.sessionFile, localCwd: input.cwd, remotePath: probe.path, remoteCwd: probe.cwd })
  const command = buildShellNewCommand({ db, name, device: device.device, cwd: probe.cwd, run: buildRunCommand(launcher, sessionArg) })

  // 4. Split this pane down and start the devbox shell there.
  progress.step('Opening a Forca split…')
  const splitRun = await run(forca, ['terminal', 'split', '--terminal', terminal, '--direction', 'horizontal', '--command', command, '--json'], { timeoutMs: 30_000, signal })
  check()
  const split = readSplitHandle(safeJson(splitRun.stdout))
  if (splitRun.code !== 0 || split === undefined) {return { kind: 'failed', message: `forca terminal split failed: ${failureText(splitRun)}` }}
  progress.done(`Split opened: db shell new ${name} → ${buildRunCommand(launcher, sessionArg)}`)

  // 5. Wait for phi in that devbox shell (two consecutive sightings), rolling back on Esc.
  progress.step(`Waiting for phi in devbox shell "${name}"…`)
  const deadline = Date.now() + CONFIRM_TIMEOUT_MS
  let sightings = 0
  try {
    while (Date.now() < deadline) {
      await sleep(POLL_MS, signal)
      const poll = await run(db, ['shell', 'ls', '--device', device.device, '--json'], { timeoutMs: 20_000, signal })
      check()
      const mine = listShellSessions(safeJson(poll.stdout)).find((s) => s.name === name)
      const running = mine?.currentCommand !== undefined && /^(phi|pi|node|bun|opus)$/u.test(mine.currentCommand)
      sightings = running ? sightings + 1 : 0
      progress.step(mine === undefined ? `Waiting for devbox shell "${name}"…` : `Devbox shell "${name}" is running ${mine.currentCommand ?? '?'}…`)
      if (sightings >= 2) {
        progress.done(`phi is running in devbox shell "${name}"`)
        return { kind: 'handoff', name, device: device.device, split, forca, ...(note === undefined ? {} : { note }) }
      }
    }
  } catch (error) {
    if (error instanceof Cancelled) {
      await rollback(forca, split, db, name, device.device)
    }
    throw error
  }
  return { kind: 'unconfirmed', name, device, split, db, forca }
}

/** Undo a started handoff: close the split pane and remove the devbox shell it created. */
export async function rollback(forca: string, split: string, db: string, name: string, device: string): Promise<void> {
  await run(forca, ['terminal', 'close', '--terminal', split, '--json'], { timeoutMs: 15_000 })
  await run(db, ['shell', 'rm', name, '--device', device], { timeoutMs: 30_000 })
}

function sshArgs(device: DbDevice): string[] {
  const target = device.username.length > 0 ? `${device.username}@${device.host}` : device.host
  return ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-p', String(device.port), target]
}

function readSplitHandle(json: unknown): string | undefined {
  if (typeof json !== 'object' || json === null) {return undefined}
  const result = (json as { result?: { split?: { handle?: unknown } } }).result
  const handle = result?.split?.handle
  return typeof handle === 'string' && handle.length > 0 ? handle : undefined
}

function fileDigest(path: string): Promise<{ size: number; sha: string }> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    let size = 0
    createReadStream(path)
      .on('data', (chunk: string | Buffer) => {
        const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
        size += buffer.length
        hash.update(buffer)
      })
      .on('error', reject)
      .on('end', () => resolve({ size, sha: hash.digest('hex') }))
  })
}

function safeJson(text: string): unknown {
  const start = text.indexOf('{')
  if (start < 0) {return undefined}
  try {
    return JSON.parse(text.slice(start))
  } catch {
    return undefined
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Cancelled())
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Cancelled())
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {return `${String(bytes)} B`}
  if (bytes < 1024 * 1024) {return `${(bytes / 1024).toFixed(1)} KB`}
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
