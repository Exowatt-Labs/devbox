import { isAbsolute } from 'node:path'
import type { DevboxSshRunner, SshEndpoint } from '../shared/ssh-runner-types'
import { runSystemSshInteractive } from '../ssh/system-ssh-runner'
import { shellEscape } from '../ssh/shell-escape'
import {
  buildDevboxShellEnvironmentRefreshScript,
  buildDevboxShellSourceCommand,
  stageDevboxCredentialEnv
} from '../core/devbox-credential-env'

export const DEVBOX_SHELL_INSTALL_COMMAND =
  'sudo -n apt-get install -y --no-install-recommends tmux'
import {
  DEVBOX_SHELL_SESSION_ID_PATTERN,
  assertDevboxShellSessionName,
  allocateDevboxShellId,
  buildDevboxShellSessionName,
  parseDevboxShellSessionLine,
  selectMostRecentDevboxShellSession,
  sanitizeDevboxShellComponent
} from './shell-sessions'
import type {
  DevboxShellAttachResult,
  DevboxShellKillAllResult,
  DevboxShellKillResult,
  DevboxShellListResult,
  DevboxShellSession,
  DevboxShellSessionIdentity
} from './shell-sessions'
export {
  assertDevboxShellSessionName,
  allocateDevboxShellId,
  buildDevboxShellSessionName,
  devboxShellSessionPrefix,
  parseDevboxShellSessionLine,
  parseDevboxShellSessionName,
  selectMostRecentDevboxShellSession,
  sanitizeDevboxShellComponent
} from './shell-sessions'
export type {
  DevboxShellAttachResult,
  DevboxShellKillAllResult,
  DevboxShellKillResult,
  DevboxShellListResult,
  DevboxShellSession,
  DevboxShellSessionIdentity
} from './shell-sessions'

type ShellOutput = (line: string) => void

/** Build the exact remote tmux command after the session name has been validated. */
export function buildDevboxShellAttachCommand(
  sessionName: string,
  remoteCwd: string,
  profileId?: string
): string {
  const source = profileId === undefined ? '' : ` ${shellEscape(buildDevboxShellSourceCommand(profileId))}`
  return [
    'set -e',
    `session=${shellEscape(sessionName)}`,
    `cwd=${shellEscape(remoteCwd)}`,
    ...buildDevboxTmuxDefaults(),
    'if ! tmux has-session -t "$session" 2>/dev/null; then',
    `  tmux new-session -d -s "$session" -c "$cwd"${source}`,
    'fi',
    'exec tmux attach-session -t "$session"'
  ].join('\n')
}

export function resolveDevboxShellCwd(
  remoteRoot: string,
  profileShellDir?: string,
  cwdOverride?: string
): string {
  return validateDevboxShellPath(cwdOverride ?? profileShellDir ?? remoteRoot)
}

export function validateDevboxShellPath(remoteCwd: string): string {
  if (!isAbsolute(remoteCwd) || remoteCwd.includes('\u0000')) {
    throw new Error(`Devbox shell directory must be an absolute remote path: ${remoteCwd}`)
  }
  return remoteCwd
}

export async function ensureDevboxShellDirectory(
  runner: DevboxSshRunner,
  remoteCwd: string
): Promise<void> {
  const validated = validateDevboxShellPath(remoteCwd)
  try {
    await runner.command(`test -d ${shellEscape(validated)}`, 10_000)
  } catch {
    throw new Error(`Devbox shell directory does not exist remotely or is not a directory: ${validated}`)
  }
}

export function buildDevboxShellCredentialPrepareScript(
  profileId: string,
  sessionName: string,
  remoteRoot: string
): string {
  const source = shellEscape(buildDevboxShellSourceCommand(profileId))
  return [
    'set -Eeuo pipefail',
    `session=${shellEscape(sessionName)}`,
    `root=${shellEscape(remoteRoot)}`,
    ...buildDevboxTmuxDefaults(),
    'if ! tmux has-session -t "$session" 2>/dev/null; then',
    `  tmux new-session -d -s "$session" -c "$root" ${source}`,
    'fi',
    buildDevboxShellEnvironmentRefreshScript(profileId, sessionName)
  ].join('\n')
}

function buildDevboxTmuxDefaults(): string[] {
  return [
    'tmux set-option -g extended-keys on 2>/dev/null || tmux set-option -s extended-keys on',
    'tmux set-option -g mouse on 2>/dev/null || tmux set-option -s mouse on',
    'tmux set-option -g history-limit 100000'
  ]
}

export function buildDevboxShellListCommand(): string {
  const format = '#{session_name}\t#{session_created}\t#{session_attached}\t#{session_activity}\t#{pane_current_command}\t#{pane_title}'
  return `tmux list-sessions -F ${shellEscape(format)} 2>/dev/null || true`
}

export function buildDevboxShellKillCommand(sessionName: string): string {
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
  target: string | undefined,
  remoteRoot: string,
  profileShellDir: string | undefined,
  runner: DevboxSshRunner,
  endpoint: SshEndpoint,
  output?: ShellOutput,
  envFile?: string
): Promise<DevboxShellAttachResult> {
  await ensureDevboxTmux(runner, output)
  const sessions = await listOwnedDevboxShellSessions(profileId, runner)
  const existing = target === undefined ? selectMostRecentDevboxShellSession(sessions) : resolveDevboxShellTarget(target, sessions)
  const identity = existing ?? createNextShellIdentity(profileId, sessions)
  const remoteCwd = resolveDevboxShellCwd(remoteRoot, profileShellDir)
  if (existing === undefined) {
    await ensureDevboxShellDirectory(runner, remoteCwd)
  }
  if (envFile !== undefined) {
    await stageDevboxCredentialEnv(runner, profileId, envFile)
    await runner.script(buildDevboxShellCredentialPrepareScript(profileId, identity.sessionName, remoteCwd), 15_000)
  }
  const exitCode = await runSystemSshInteractive(
    endpoint,
    buildDevboxShellAttachCommand(identity.sessionName, remoteCwd, envFile === undefined ? undefined : profileId)
  )
  return { ...identity, profileId, exitCode }
}

export async function newDevboxShell(
  profileId: string,
  name: string | undefined,
  remoteRoot: string,
  profileShellDir: string | undefined,
  cwdOverride: string | undefined,
  runner: DevboxSshRunner,
  endpoint: SshEndpoint,
  output?: ShellOutput,
  envFile?: string
): Promise<DevboxShellAttachResult> {
  await ensureDevboxTmux(runner, output)
  const sessions = await listOwnedDevboxShellSessions(profileId, runner)
  const identity = createNextShellIdentity(profileId, sessions, name)
  const remoteCwd = resolveDevboxShellCwd(remoteRoot, profileShellDir, cwdOverride)
  await ensureDevboxShellDirectory(runner, remoteCwd)
  if (envFile !== undefined) {
    await stageDevboxCredentialEnv(runner, profileId, envFile)
    await runner.script(buildDevboxShellCredentialPrepareScript(profileId, identity.sessionName, remoteCwd), 15_000)
  }
  const exitCode = await runSystemSshInteractive(
    endpoint,
    buildDevboxShellAttachCommand(identity.sessionName, remoteCwd, envFile === undefined ? undefined : profileId)
  )
  return { ...identity, profileId, exitCode }
}

export async function listDevboxShellSessions(
  profileId: string,
  runner: DevboxSshRunner,
  output?: ShellOutput
): Promise<DevboxShellListResult> {
  await ensureDevboxTmux(runner, output)
  const sessions = await listOwnedDevboxShellSessions(profileId, runner)
  const mostRecent = selectMostRecentDevboxShellSession(sessions)
  const marked = sessions.map((session) => ({
    ...session,
    mostRecent: session.id === mostRecent?.id
  }))
  return { profileId, mostRecentId: mostRecent?.id ?? null, sessions: marked }
}

export async function killDevboxShell(
  profileId: string,
  target: string,
  runner: DevboxSshRunner,
  output?: ShellOutput
): Promise<DevboxShellKillResult> {
  await ensureDevboxTmux(runner, output)
  const sessions = await listOwnedDevboxShellSessions(profileId, runner)
  const identity = resolveDevboxShellTarget(target, sessions)
  await runner.command(buildDevboxShellKillCommand(identity.sessionName))
  return { ...identity, profileId, killed: true }
}

export async function killAllDevboxShells(
  profileId: string,
  runner: DevboxSshRunner,
  output?: ShellOutput
): Promise<DevboxShellKillAllResult> {
  await ensureDevboxTmux(runner, output)
  const sessions = await listOwnedDevboxShellSessions(profileId, runner)
  for (const session of sessions) {
    assertDevboxShellSessionName(profileId, session.sessionName)
    await runner.command(buildDevboxShellKillCommand(session.sessionName))
  }
  return {
    profileId,
    count: sessions.length,
    sessions: sessions.map((session) => session.sessionName),
    killed: true
  }
}

async function listOwnedDevboxShellSessions(
  profileId: string,
  runner: DevboxSshRunner
): Promise<DevboxShellSession[]> {
  const sessions = (await runner.command(buildDevboxShellListCommand()))
    .split('\n')
    .map((line) => parseDevboxShellSessionLine(profileId, line))
    .filter((session): session is DevboxShellSession => session !== undefined)
  return sessions.sort((left, right) => left.id - right.id)
}

function createNextShellIdentity(
  profileId: string,
  sessions: readonly DevboxShellSession[],
  name?: string
): DevboxShellSessionIdentity {
  const id = allocateDevboxShellId(sessions)
  return { id, ...(name === undefined ? {} : { name: sanitizeDevboxShellComponent(name) }), sessionName: buildDevboxShellSessionName(profileId, id, name) }
}

function resolveDevboxShellTarget(
  target: string,
  sessions: readonly DevboxShellSession[]
): DevboxShellSessionIdentity {
  const numericTarget = DEVBOX_SHELL_SESSION_ID_PATTERN.test(target) ? Number(target) : undefined
  const match = numericTarget === undefined
    ? findSessionByName(target, sessions)
    : sessions.find((session) => session.id === numericTarget)
  if (match) {return match}
  const existing = sessions.length === 0
    ? 'none'
    : sessions.map((session) => `${session.id}${session.name === undefined ? '' : ` (${session.name})`}`).join(', ')
  throw new Error(`No Devbox shell session matches '${target}'. Existing sessions: ${existing}`)
}

function findSessionByName(
  target: string,
  sessions: readonly DevboxShellSession[]
): DevboxShellSession | undefined {
  let sanitized: string
  try {
    sanitized = sanitizeDevboxShellComponent(target)
  } catch {
    return undefined
  }
  return sessions.find((session) => session.name === sanitized)
}
