/**
 * Sync the device and run the transcript probe over ssh, healing what it can:
 *   - db sync skipped the device, or ssh could not connect => unreachable (ssh alone is retried
 *     twice first, after 5 s and 10 s);
 *   - unreachable once => `devbox [--box extra] doctor --fix` (AWS devboxes, devbox CLI 13+),
 *     then one more sync + probe;
 *   - still unreachable => a plain-language message from doctor's first problem and its fix.
 */
import {
  classifySshFailure,
  devboxBoxArgs,
  doctorSupported,
  isAwsDevboxHost,
  parseDoctor,
  parseVerdict,
  sshFailureText,
  syncVerdict,
  unreachableMessage,
  type DoctorCheck
} from './diagnose.ts'
import type { DbDevice } from './lib.ts'
import { Cancelled, failureText, run, sleep, which } from './run.ts'

const PROBE_RETRY_MS = [5_000, 10_000]
const DOCTOR_TIMEOUT_MS = 90_000

export type Steps = {
  step(message: string): void
  done(message: string): void
  signal: AbortSignal
}

export type ReachResult = { kind: 'ok'; stdout: string } | { kind: 'failed'; message: string }
type Attempt = ReachResult | { kind: 'unreachable'; reason: string }

/** `(label, probe script) => probe stdout`; doctor runs at most once per transfer. */
export function createReach(db: string, device: DbDevice, progress: Steps): (label: string, script: string) => Promise<ReachResult> {
  const { signal } = progress
  const check = (): void => {
    if (signal.aborted) {throw new Cancelled()}
  }
  let doctorRan = false
  let doctor: DoctorCheck[] | undefined
  let verdict: string | undefined

  const syncAndProbe = async (label: string, script: string): Promise<Attempt> => {
    progress.step(`${label}…`)
    const sync = await run(db, ['sync', '--device', device.device, '--wake', '--plain'], {
      timeoutMs: 20 * 60_000,
      signal,
      onLine: (line) => progress.step(`db sync · ${line.replace(/^\S+Z\s+/u, '')}`)
    })
    check()
    const verdict = syncVerdict(sync.stderr, device.device)
    if (sync.code !== 0) {
      const why = verdict.state === 'failed' && verdict.detail !== '' ? `${device.device} failed ${verdict.detail}` : failureText(sync)
      return { kind: 'failed', message: `db sync failed: ${why}` }
    }
    if (verdict.state === 'skipped') {return { kind: 'unreachable', reason: `db sync skipped it: ${verdict.detail}` }}
    progress.done(label)

    for (let retry = 0; ; retry++) {
      progress.step(`Verifying the transcript on ${device.device}…`)
      const probe = await run('ssh', [...sshArgs(device), 'sh', '-s'], { timeoutMs: 60_000, signal, input: script })
      check()
      if (probe.code === 0) {return { kind: 'ok', stdout: probe.stdout }}
      const why = sshFailureText(probe, device.host)
      if (classifySshFailure(probe) !== 'connection') {return { kind: 'failed', message: why }}
      const wait = PROBE_RETRY_MS[retry]
      if (wait === undefined) {return { kind: 'unreachable', reason: why }}
      progress.step(`${why}; retrying in ${String(wait / 1000)} s…`)
      await sleep(wait, signal)
    }
  }

  /** true when doctor ran and exited 0 (worth one more try); else the final message. */
  const heal = async (reason: string): Promise<true | string> => {
    doctorRan = true
    const devbox = isAwsDevboxHost(device.host) ? which('devbox') : undefined
    const help = devbox === undefined ? undefined : await run(devbox, ['help'], { timeoutMs: 15_000, signal })
    check()
    if (devbox === undefined || help === undefined || !doctorSupported(`${help.stdout}\n${help.stderr}`)) {
      return unreachableMessage({ device: device.device, host: device.host, reason })
    }
    progress.step(`${device.device} did not answer (${reason}); running devbox doctor --fix…`)
    const result = await run(devbox, [...devboxBoxArgs(device.host), 'doctor', '--fix'], {
      timeoutMs: DOCTOR_TIMEOUT_MS,
      signal,
      onLine: (line) => progress.step(`devbox doctor · ${line}`)
    })
    check()
    const checks = parseDoctor(`${result.stdout}\n${result.stderr}`)
    doctor = checks.length > 0 ? checks : undefined
    verdict = parseVerdict(result.stdout)
    if (result.code === 0) {
      const summary = result.stdout.trim().split('\n').at(-1)?.replace(/^devbox doctor:\s*/u, '') ?? ''
      progress.done(`devbox doctor --fix: ${summary || 'done'}`)
      return true
    }
    return unreachableMessage({ device: device.device, host: device.host, reason, ...(doctor === undefined ? {} : { doctor }), ...(verdict === undefined ? {} : { verdict }) })
  }

  return async (label, script) => {
    let attempt = await syncAndProbe(label, script)
    if (attempt.kind === 'unreachable' && !doctorRan) {
      const healed = await heal(attempt.reason)
      if (healed !== true) {return { kind: 'failed', message: healed }}
      attempt = await syncAndProbe(`${label} (after devbox doctor --fix)`, script)
    }
    if (attempt.kind !== 'unreachable') {return attempt}
    return { kind: 'failed', message: unreachableMessage({ device: device.device, host: device.host, reason: attempt.reason, ...(doctor === undefined ? {} : { doctor }), ...(verdict === undefined ? {} : { verdict }) }) }
  }
}

function sshArgs(device: DbDevice): string[] {
  const target = device.username.length > 0 ? `${device.username}@${device.host}` : device.host
  return ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-p', String(device.port), target]
}
