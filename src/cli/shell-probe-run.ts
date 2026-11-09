import { spawn, type ChildProcess } from 'node:child_process'
import type { SshEndpoint } from '../shared/ssh-runner-types'
import { createLocalRunner } from '../ssh/local-runner'
import { hasProxyCommandOption } from '../ssh/ssh-proxy'
import { buildSystemSshArgv } from '../ssh/system-ssh-runner'

/**
 * Listing budgets. `shell ls` is read-only and interactive, so a dead host must
 * cost seconds, not the 10-30 s mutating commands keep. A ProxyCommand endpoint
 * (the AWS `devbox proxy` helper) gets a longer cap because the proxy itself
 * makes an API round trip, and an extended one once it reports that it is
 * waking a stopped box.
 */
export type DevboxShellProbeBudget = {
  connectTimeoutMs: number
  capMs: number
  wakeCapMs: number
}

export const DEVBOX_SHELL_LIST_DIRECT_BUDGET: DevboxShellProbeBudget = { connectTimeoutMs: 3_000, capMs: 5_000, wakeCapMs: 5_000 }
export const DEVBOX_SHELL_LIST_PROXIED_BUDGET: DevboxShellProbeBudget = { connectTimeoutMs: 180_000, capMs: 10_000, wakeCapMs: 180_000 }

export function devboxShellListBudget(endpoint: SshEndpoint): DevboxShellProbeBudget {
  return hasProxyCommandOption(endpoint.extraOptions) ? DEVBOX_SHELL_LIST_PROXIED_BUDGET : DEVBOX_SHELL_LIST_DIRECT_BUDGET
}

export type DevboxShellProbeTarget = {
  endpoint: SshEndpoint
  local: boolean
}

export type DevboxShellProbeHooks = {
  /** The proxy reported a power transition (stopped box being started, booting, ...). */
  onWaking?: (message: string) => void
}

export type DevboxShellProbeSpawn = (command: string, args: readonly string[]) => ChildProcess

export class DevboxShellProbeError extends Error {
  constructor(message: string, readonly reason: 'connect-timeout' | 'timeout' | 'unreachable' | 'failed') {
    super(message)
    this.name = 'DevboxShellProbeError'
  }
}

const WAKE_LINE = /^devbox:\s+(.+?)(?:\.\.\.)?\s*$/u
/**
 * devbox CLI 13 proxy hints ("Tailscale is off ...", "... Diagnose: devbox doctor") explain a
 * failure; they are not a power transition, so they never extend the deadline. Every other
 * `devbox:` line (including "Tailscale was off ...; started it again") counts as waking.
 */
const HINT_LINE = /Tailscale is off|devbox doctor/u
/** Indented `devbox:   <info>` lines add detail to the state line before them. */
const INFO_LINE = /^devbox:\s{2,}/u

export function runDevboxShellProbe(
  target: DevboxShellProbeTarget,
  remoteCommand: string,
  budget: DevboxShellProbeBudget = devboxShellListBudget(target.endpoint),
  hooks: DevboxShellProbeHooks = {},
  spawnImpl: DevboxShellProbeSpawn = (command, args) => spawn(command, [...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
): Promise<string> {
  if (target.local) {
    return createLocalRunner().command(remoteCommand, budget.capMs)
  }
  const args = buildSystemSshArgv(target.endpoint, remoteCommand, budget.connectTimeoutMs)
  return new Promise((resolve, reject) => {
    const child = spawnImpl('ssh', args)
    const started = Date.now()
    let stdout = ''
    let stderr = ''
    let waking = false
    /** Last proxy state line (`devbox: running at <ip>, waiting for ssh...`) and last hint line. */
    let stateLine: string | undefined
    let hintLine: string | undefined
    let settled = false
    let timer = setTimeout(onDeadline, budget.capMs)
    function finish(error: Error | null): void {
      if (settled) {return}
      settled = true
      clearTimeout(timer)
      if (error) {
        try { child.kill('SIGKILL') } catch { /* already gone */ }
        reject(error)
      } else {
        resolve(stdout)
      }
    }
    function onDeadline(): void {
      const seconds = formatSeconds(Date.now() - started)
      const head = !waking
        ? `no answer within ${seconds}`
        : stateLine !== undefined && /running at/u.test(stateLine)
          ? `box running but ssh not answering after ${seconds}`
          : `box still waking after ${seconds}`
      finish(new DevboxShellProbeError(withProxyNote(head, hintLine ?? stateLine), 'timeout'))
    }
    child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      stderr += text
      for (const raw of text.split(/\r?\n/u)) {
        const line = raw.trim()
        const match = WAKE_LINE.exec(line)
        if (match === null) {continue}
        if (HINT_LINE.test(line)) {
          hintLine = line
          continue
        }
        if (!INFO_LINE.test(line)) {stateLine = line}
        if (stdout.length > 0) {continue}
        if (!waking) {
          waking = true
          clearTimeout(timer)
          timer = setTimeout(onDeadline, Math.max(0, started + budget.wakeCapMs - Date.now()))
        }
        hooks.onWaking?.(match[1]!)
      }
    })
    child.once('error', (error) => finish(new DevboxShellProbeError(`ssh failed to start: ${error.message}`, 'failed')))
    child.once('close', (code) => {
      if (code === 0) {
        finish(null)
        return
      }
      finish(classifyFailure(code, stderr, budget, hintLine ?? stateLine))
    })
  })
}

function classifyFailure(code: number | null, stderr: string, budget: DevboxShellProbeBudget, proxyLine: string | undefined): DevboxShellProbeError {
  const lines = stderr.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line.length > 0 && !line.startsWith('Warning: Permanently added'))
  const last = lines.at(-1) ?? ''
  if (code === 255) {
    if (/timed out/iu.test(stderr)) {
      return new DevboxShellProbeError(withProxyNote(`connect timed out after ${formatSeconds(budget.connectTimeoutMs)}`, proxyLine), 'connect-timeout')
    }
    const sshLast = lines.findLast((line) => !WAKE_LINE.test(line)) ?? ''
    return new DevboxShellProbeError(withProxyNote(sshLast.replace(/^ssh:\s*/u, '') || 'ssh connection failed', proxyLine), 'unreachable')
  }
  return new DevboxShellProbeError(`remote probe failed (exit ${code ?? 'signal'})${last ? `: ${last}` : ''}`, 'failed')
}

/** `message (devbox: <last proxy line>)`: the proxy's own words say why ssh never answered. */
function withProxyNote(message: string, proxyLine: string | undefined): string {
  return proxyLine === undefined ? message : `${message} (${proxyLine.replace(/\.\.\.$/u, '')})`
}

export function formatSeconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)} s`
}
