/**
 * Pure reachability helpers for /transfer-to-devbox (reach.ts does the I/O): did `db sync`
 * really sync the device, what an ssh failure means in plain words, and what `devbox doctor`
 * found. Tested in test/lib.test.ts.
 */

export type SyncVerdict = { state: 'synced' | 'skipped' | 'failed' | 'unknown'; detail: string }

/**
 * The device's own outcome line in `db sync --plain` stderr (`<ts>  aws  synced in 0:42 …`,
 * `… skipped: unreachable (…)`, `… failed after 0:42: …`). db exits 0 on a skip, so this is
 * the only way to see that the device was not synced. `unknown`: no such line (nothing to sync).
 */
export function syncVerdict(stderr: string, device: string): SyncVerdict {
  const name = device.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`)
  const outcome = new RegExp(String.raw`^${name}\s+(synced|skipped|failed)\b:?\s*(.*)$`, 'u')
  let verdict: SyncVerdict = { state: 'unknown', detail: '' }
  for (const line of stderr.split('\n')) {
    const match = outcome.exec(line.trim().replace(/^\d{4}-\d\d-\d\dT\S+Z\s+/u, ''))
    const state = match?.[1]
    if (state === 'synced' || state === 'skipped' || state === 'failed') {verdict = { state, detail: match?.[2]?.trim() ?? '' }}
  }
  return verdict
}

export type SshFailure = { code: number | null; stderr: string; timedOut: boolean }
export type SshFailureKind = 'connection' | 'auth' | 'hostkey' | 'other'

const PROXY_LINE = /^devbox:\s+/u
const PROXY_HINT = /Tailscale is off|devbox doctor/u
const CONNECTION_ERROR = /timed out|connection refused|connection reset|connection closed|UNKNOWN port 65535|no route to host|network is unreachable|banner exchange|kex_exchange_identification/iu

/** ssh's own stderr lines (the `devbox proxy` ProxyCommand prints `devbox: …` lines there too). */
function sshLines(stderr: string): string[] {
  return stderr.split('\n').map((line) => line.trim()).filter((line) => line.length > 0 && !PROXY_LINE.test(line) && !line.startsWith('Warning: Permanently added'))
}

/** Only `connection` is worth retrying / healing; a refused key or a changed host key is not. */
export function classifySshFailure(failure: SshFailure): SshFailureKind {
  const text = sshLines(failure.stderr).join('\n')
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/iu.test(text)) {return 'hostkey'}
  if (/Permission denied/iu.test(text)) {return 'auth'}
  if (failure.timedOut || (failure.code === 255 && CONNECTION_ERROR.test(text))) {return 'connection'}
  return 'other'
}

/** Last `devbox: …` proxy line, preferring a hint (it explains a failure best). */
export function lastProxyLine(stderr: string): string | undefined {
  const lines = stderr.split('\n').map((line) => line.trim()).filter((line) => PROXY_LINE.test(line))
  const line = lines.findLast((candidate) => PROXY_HINT.test(candidate)) ?? lines.at(-1)
  return line?.replace(/\.\.\.$/u, '')
}

/** A failed ssh run in plain words, never ssh's bare `Connection to UNKNOWN port 65535 timed out`. */
export function sshFailureText(failure: SshFailure, host: string): string {
  const aws = isAwsDevboxHost(host)
  const last = sshLines(failure.stderr).at(-1)?.replace(/^ssh:\s*/u, '') ?? `exit ${String(failure.code)}`
  let text: string
  switch (classifySshFailure(failure)) {
    case 'hostkey':
      text = aws ? `the devbox host key changed; run ${devboxCommand(host, 'reset-hostkey')}` : `the host key of ${host} changed (see ~/.ssh/known_hosts)`
      break
    case 'auth':
      text = aws ? `ssh key not accepted; run ${devboxCommand(host, 'key')}, then ${devboxCommand(host, 'restart')}` : `ssh key not accepted by ${host}`
      break
    case 'connection':
      if (failure.timedOut) {text = `ssh to ${host} did not finish in time`} else if (/UNKNOWN port 65535/u.test(last) && /timed out/iu.test(last)) {
        text = `ssh to ${host} timed out before the box answered (through the devbox proxy)`
      } else {text = `ssh to ${host} failed: ${last}`}
      break
    case 'other':
      text = `ssh to ${host} failed: ${last}`
      break
  }
  const proxy = lastProxyLine(failure.stderr)
  return proxy === undefined ? text : `${text} (${proxy})`
}

/** The AWS devboxes `ssh devbox` / `ssh devbox-extra` aliases (served by the `devbox` CLI). */
export function isAwsDevboxHost(host: string): boolean {
  return host === 'devbox' || host === 'devbox-extra'
}

export function devboxBoxArgs(host: string): string[] {
  return host === 'devbox-extra' ? ['--box', 'extra'] : []
}

function devboxCommand(host: string, command: string): string {
  return ['devbox', ...devboxBoxArgs(host), command].join(' ')
}

/** `devbox help` of the AWS devboxes CLI (not Devbox `db`) that lists `doctor` (CLI 13+). */
export function doctorSupported(help: string): boolean {
  return /\bdoctor\b/u.test(help) && /devbox proxy/u.test(help)
}

export type DoctorCheck = { level: 'ok' | 'warn' | 'FAIL'; check: string; detail: string; fix?: string }

/** `ok    <check>: <detail>` / `warn  …` / `FAIL  …` lines, each problem followed by `      fix: <action>`. */
export function parseDoctor(output: string): DoctorCheck[] {
  const checks: DoctorCheck[] = []
  for (const line of output.split('\n')) {
    const fix = /^\s+fix:\s*(.+)$/u.exec(line)
    const last = checks.at(-1)
    if (fix !== null) {
      if (last !== undefined && last.fix === undefined) {last.fix = fix[1]?.trim()}
      continue
    }
    const match = /^(ok|warn|FAIL)\s+([^:]+?):\s*(.*)$/u.exec(line.trimEnd())
    if (match?.[1] === 'ok' || match?.[1] === 'warn' || match?.[1] === 'FAIL') {
      checks.push({ level: match[1], check: match[2] ?? '', detail: (match[3] ?? '').trim() })
    }
  }
  return checks
}

/** doctor's plain-language `verdict: <sentence>` line, when it printed one. */
export function parseVerdict(output: string): string | undefined {
  return /^verdict:\s*(.+)$/mu.exec(output)?.[1]?.trim()
}

/** Final message when the device stays unreachable: doctor's verdict, else its first problem and fix, else what to run. */
export function unreachableMessage(input: { device: string; host: string; reason: string; doctor?: DoctorCheck[]; verdict?: string }): string {
  if (input.verdict !== undefined && input.verdict !== '') {return `Can't reach the devbox: ${input.verdict}`}
  const problem = input.doctor?.find((check) => check.level === 'FAIL') ?? input.doctor?.find((check) => check.level === 'warn')
  if (problem !== undefined) {
    const fix = problem.fix === undefined ? '' : ` Fix: ${problem.fix}`
    return `Can't reach the devbox (${problem.check}): ${problem.detail.replace(/\.$/u, '')}.${fix}`
  }
  if (input.doctor !== undefined) {
    return `The devbox did not answer (${input.reason}); devbox doctor found nothing to fix. Try again in a minute.`
  }
  if (isAwsDevboxHost(input.host)) {return `The devbox did not answer (${input.reason}). Try: devbox update && ${devboxCommand(input.host, 'doctor')}`}
  return `${input.device} did not answer (${input.reason}).`
}
