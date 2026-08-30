import type { DevboxSshRunner, SshEndpoint } from '../shared/ssh-runner-types'
import { runSystemSshInteractive } from '../ssh/system-ssh-runner'
import { shellEscape } from '../ssh/shell-escape'

export const DEVBOX_SHELL_INSTALL_COMMAND =
  'sudo -n apt-get install -y --no-install-recommends tmux'
const DEFAULT_SHELL_NAME = 'main'
const SESSION_COMPONENT_MAX_LENGTH = 96

type ShellOutput = (line: string) => void

export type DevboxShellSession = {
  name: string
  created: number
  attached: boolean
  currentCommand: string
}

export type DevboxShellListResult = {
  profileId: string
  sessions: readonly DevboxShellSession[]
}

export type DevboxShellKillResult = {
  profileId: string
  name: string
  killed: true
}

export type DevboxShellAttachResult = {
  profileId: string
  name: string
  exitCode: number
}

export function sanitizeDevboxShellComponent(value: string, label = 'shell name'): string {
  const sanitized = value
    .trim()
    .replace(/[^A-Za-z0-9._-]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, SESSION_COMPONENT_MAX_LENGTH)
  if (sanitized.length === 0) {
    throw new Error(`${label} must contain at least one safe character.`)
  }
  return sanitized
}

export function devboxShellSessionPrefix(profileId: string): string {
  return `devbox-${sanitizeDevboxShellComponent(profileId, 'profile id')}-`
}

export function buildDevboxShellSessionName(profileId: string, name = DEFAULT_SHELL_NAME): string {
  return `${devboxShellSessionPrefix(profileId)}${sanitizeDevboxShellComponent(name)}`
}

export function assertDevboxShellSessionName(profileId: string, sessionName: string): void {
  const prefix = devboxShellSessionPrefix(profileId)
  if (!sessionName.startsWith(prefix) || sessionName.length === prefix.length) {
    throw new Error(`Refusing tmux session outside the Devbox prefix: ${sessionName}`)
  }
  const suffix = sessionName.slice(prefix.length)
  if (buildDevboxShellSessionName(profileId, suffix) !== sessionName) {
    throw new Error(`Refusing tmux session outside the Devbox naming policy: ${sessionName}`)
  }
}

export function buildDevboxShellAttachCommand(profileId: string, name: string, remoteRoot: string): string {
  return `tmux new-session -A -s ${shellEscape(buildDevboxShellSessionName(profileId, name))} -c ${shellEscape(remoteRoot)}`
}

export function buildDevboxShellListCommand(): string {
  const format = '#{session_name}\t#{session_created}\t#{session_attached}\t#{pane_current_command}'
  return `tmux list-sessions -F ${shellEscape(format)} 2>/dev/null || true`
}

export function buildDevboxShellKillCommand(profileId: string, name: string): string {
  const sessionName = buildDevboxShellSessionName(profileId, name)
  assertDevboxShellSessionName(profileId, sessionName)
  return `tmux kill-session -t ${shellEscape(sessionName)}`
}

export async function ensureDevboxTmux(
  runner: DevboxSshRunner,
  output: ShellOutput = (line) => console.error(line)
): Promise<void> {
  try {
    if ((await runner.command('command -v tmux')).trim().length > 0) {
      return
    }
  } catch {
    // A missing command exits non-zero. Probe passwordless sudo before deciding
    // whether the operator has a non-interactive installation path.
  }

  try {
    await runner.command('sudo -n true')
  } catch {
    throw new Error(
      `tmux is not installed and passwordless sudo is unavailable. Install it with: ${DEVBOX_SHELL_INSTALL_COMMAND}`
    )
  }

  output(`tmux not found; installing with: ${DEVBOX_SHELL_INSTALL_COMMAND}`)
  try {
    await runner.command(DEVBOX_SHELL_INSTALL_COMMAND)
  } catch (error) {
    const detail = error instanceof Error ? `: ${error.message}` : ''
    throw new Error(`tmux installation failed${detail}`)
  }

  try {
    if ((await runner.command('command -v tmux')).trim().length > 0) {
      return
    }
  } catch {
    // Fall through to the same actionable remediation.
  }
  throw new Error(
    `tmux installation completed but tmux is still unavailable. Install it with: ${DEVBOX_SHELL_INSTALL_COMMAND}`
  )
}

export async function attachDevboxShell(
  profileId: string,
  name: string,
  remoteRoot: string,
  runner: DevboxSshRunner,
  endpoint: SshEndpoint,
  output?: ShellOutput
): Promise<DevboxShellAttachResult> {
  await ensureDevboxTmux(runner, output)
  const sessionName = buildDevboxShellSessionName(profileId, name)
  const exitCode = await runSystemSshInteractive(
    endpoint,
    buildDevboxShellAttachCommand(profileId, name, remoteRoot)
  )
  return { profileId, name: sessionName, exitCode }
}

export async function listDevboxShellSessions(
  profileId: string,
  runner: DevboxSshRunner,
  output?: ShellOutput
): Promise<DevboxShellListResult> {
  await ensureDevboxTmux(runner, output)
  const prefix = devboxShellSessionPrefix(profileId)
  const sessions = (await runner.command(buildDevboxShellListCommand()))
    .split('\n')
    .map(parseSession)
    .filter((session): session is DevboxShellSession => session !== undefined)
    .filter((session) => session.name.startsWith(prefix) && isOwnedSession(profileId, session.name))
    .sort((left, right) => left.name.localeCompare(right.name))
  return { profileId, sessions }
}

export async function killDevboxShell(
  profileId: string,
  name: string,
  runner: DevboxSshRunner,
  output?: ShellOutput
): Promise<DevboxShellKillResult> {
  const sessionName = buildDevboxShellSessionName(profileId, name)
  assertDevboxShellSessionName(profileId, sessionName)
  await ensureDevboxTmux(runner, output)
  await runner.command(buildDevboxShellKillCommand(profileId, name))
  return { profileId, name: sessionName, killed: true }
}

function isOwnedSession(profileId: string, sessionName: string): boolean {
  try {
    assertDevboxShellSessionName(profileId, sessionName)
    return true
  } catch {
    return false
  }
}

function parseSession(line: string): DevboxShellSession | undefined {
  const trimmed = line.trim()
  if (trimmed.length === 0) {
    return undefined
  }
  const fields = trimmed.split('\t')
  if (fields.length < 4 || fields[0]!.length === 0) {
    return undefined
  }
  const created = Number(fields[1])
  return {
    name: fields[0]!,
    created: Number.isFinite(created) ? created : 0,
    attached: fields[2] === '1',
    currentCommand: fields.slice(3).join('\t')
  }
}
