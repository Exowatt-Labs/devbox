import { spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

export type RunResult = {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  aborted: boolean
  /** Spawn failure (ENOENT, EACCES, ...). */
  error?: string
}

export type RunOptions = {
  timeoutMs: number
  signal?: AbortSignal
  input?: string
  onLine?: (line: string) => void
}

/**
 * Run a command without a shell. The child gets its own process group so a timeout or
 * Esc can stop the whole tree: SIGINT first (db sync re-pauses every Mutagen session on
 * SIGINT), then SIGTERM, then SIGKILL.
 */
export function run(command: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let pending = ''
    let timedOut = false
    let aborted = false
    let settled = false
    const timers: NodeJS.Timeout[] = []

    const child = spawn(command, [...args], {
      detached: true,
      stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' }
    })

    const stop = (): void => {
      if (child.pid === undefined || child.exitCode !== null) {return}
      const signalGroup = (sig: NodeJS.Signals): void => {
        try { process.kill(-(child.pid as number), sig) } catch { /* already gone */ }
      }
      signalGroup('SIGINT')
      timers.push(setTimeout(() => signalGroup('SIGTERM'), 8_000))
      timers.push(setTimeout(() => signalGroup('SIGKILL'), 20_000))
    }

    const onAbort = (): void => {
      aborted = true
      stop()
    }
    if (options.signal?.aborted === true) {onAbort()}
    options.signal?.addEventListener('abort', onAbort, { once: true })
    timers.push(setTimeout(() => {
      timedOut = true
      stop()
    }, options.timeoutMs))

    const emitLines = (chunk: string): void => {
      if (options.onLine === undefined) {return}
      pending += chunk
      const parts = pending.split(/\r?\n|\r/u)
      pending = parts.pop() ?? ''
      for (const part of parts) {
        const line = part.trim()
        if (line.length > 0) {options.onLine(line)}
      }
    }

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk
      emitLines(chunk)
    })
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk
      emitLines(chunk)
    })
    if (options.input !== undefined && child.stdin !== null) {
      child.stdin.on('error', () => { /* child exited before reading stdin */ })
      child.stdin.end(options.input)
    }

    const finish = (result: RunResult): void => {
      if (settled) {return}
      settled = true
      for (const timer of timers) {clearTimeout(timer)}
      options.signal?.removeEventListener('abort', onAbort)
      resolve(result)
    }
    child.on('error', (error) => {
      finish({ code: null, stdout, stderr, timedOut, aborted, error: error.message })
    })
    child.on('close', (code) => {
      finish({ code, stdout, stderr, timedOut, aborted })
    })
  })
}

/** Thrown when the user pressed Esc; the transfer stops (rolling back what it started). */
export class Cancelled extends Error {}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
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

/** Absolute path of an executable on PATH (plus the usual user/brew bins), or undefined. */
export function which(name: string): string | undefined {
  const dirs = [
    ...(process.env.PATH ?? '').split(delimiter),
    join(homedir(), '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin'
  ]
  for (const dir of dirs) {
    if (dir.length === 0) {continue}
    const candidate = join(dir, name)
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch {
      // keep looking
    }
  }
  return undefined
}

/** First non-empty line of a failed run, for one-line error messages. */
export function failureText(result: RunResult): string {
  if (result.error !== undefined) {return result.error}
  if (result.timedOut) {return 'timed out'}
  if (result.aborted) {return 'cancelled'}
  const text = `${result.stderr}\n${result.stdout}`
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  return text.at(-1) ?? `exit ${String(result.code)}`
}
