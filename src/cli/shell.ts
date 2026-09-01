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
import { assertDevboxShellSessionName } from './shell-sessions'
import {
  buildDevboxShellKillCommand,
  buildDevboxTmuxDefaults,
  buildDevboxTmuxInvocation,
  devboxShellSocketName
} from './shell-tmux'
import {
  canonicalSessions,
  createNextShellIdentity,
  listOwnedDevboxShellSessions,
  resolveDevboxShellTarget,
  selectMostRecentCanonicalSession
} from './shell-lifecycle'
import type {
  DevboxShellAttachResult,
  DevboxShellKillAllResult,
  DevboxShellKillResult,
  DevboxShellListResult
} from './shell-sessions'
export {
  assertDevboxShellSessionName,
  allocateDevboxShellId,
  buildDevboxLegacyShellSessionName,
  buildDevboxShellSessionName,
  devboxShellSessionPrefix,
  parseDevboxLegacyShellSessionName,
  parseDevboxShellSessionLine,
  parseDevboxShellSessionName,
  selectMostRecentDevboxShellSession,
  sanitizeDevboxShellComponent
} from './shell-sessions'
export type {
  DevboxLegacyShellSessionIdentity,
  DevboxShellAttachResult,
  DevboxShellKillAllResult,
  DevboxShellKillResult,
  DevboxShellListResult,
  DevboxShellSession,
  DevboxShellSessionIdentity
} from './shell-sessions'
export {
  buildDevboxShellKillCommand,
  buildDevboxShellListCommand,
  devboxShellSocketName
} from './shell-tmux'

export type ShellOutput = (line: string) => void

/** Build the exact remote tmux command after the session name has been validated. */
export function buildDevboxShellAttachCommand(
  sessionName: string,
  remoteCwd: string,
  profileId?: string,
  socketName?: string
): string {
  const source = profileId === undefined ? '' : ` ${shellEscape(buildDevboxShellSourceCommand(profileId))}`
  const tmux = buildDevboxTmuxInvocation(socketName, true)
  return [
    'set -e',
    ...(socketName === undefined ? [] : [`socket=${shellEscape(socketName)}`]),
    `session=${shellEscape(sessionName)}`,
    `cwd=${shellEscape(remoteCwd)}`,
    ...(socketName === undefined ? [] : buildDevboxTmuxDefaults(tmux)),
    `if ! ${tmux} has-session -t "$session" 2>/dev/null; then`,
    `  ${tmux} new-session -d -s "$session" -c "$cwd"${source}`,
    'fi',
    `exec ${tmux} attach-session -t "$session"`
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
  remoteRoot: string,
  socketName?: string
): string {
  const source = shellEscape(buildDevboxShellSourceCommand(profileId))
  const tmux = buildDevboxTmuxInvocation(socketName, true)
  return [
    'set -Eeuo pipefail',
    ...(socketName === undefined ? [] : [`socket=${shellEscape(socketName)}`]),
    `session=${shellEscape(sessionName)}`,
    `root=${shellEscape(remoteRoot)}`,
    ...(socketName === undefined ? [] : buildDevboxTmuxDefaults(tmux)),
    `if ! ${tmux} has-session -t "$session" 2>/dev/null; then`,
    `  ${tmux} new-session -d -s "$session" -c "$root" ${source}`,
    'fi',
    buildDevboxShellEnvironmentRefreshScript(profileId, sessionName, socketName)
  ].join('\n')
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
  const existing = target === undefined
    ? selectMostRecentCanonicalSession(sessions)
    : resolveDevboxShellTarget(target, sessions)
  const identity = existing?.session ?? createNextShellIdentity(profileId, canonicalSessions(sessions))
  const socketName = existing?.socketName ?? devboxShellSocketName(profileId)
  const remoteCwd = resolveDevboxShellCwd(remoteRoot, profileShellDir)
  if (existing === undefined) {
    await ensureDevboxShellDirectory(runner, remoteCwd)
  }
  if (envFile !== undefined) {
    await stageDevboxCredentialEnv(runner, profileId, envFile)
    await runner.script(
      buildDevboxShellCredentialPrepareScript(profileId, identity.sessionName, remoteCwd, socketName),
      15_000
    )
  }
  const exitCode = await runSystemSshInteractive(
    endpoint,
    buildDevboxShellAttachCommand(identity.sessionName, remoteCwd, profileId, socketName)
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
  const identity = createNextShellIdentity(profileId, canonicalSessions(sessions), name)
  const socketName = devboxShellSocketName(profileId)
  const remoteCwd = resolveDevboxShellCwd(remoteRoot, profileShellDir, cwdOverride)
  await ensureDevboxShellDirectory(runner, remoteCwd)
  if (envFile !== undefined) {
    await stageDevboxCredentialEnv(runner, profileId, envFile)
    await runner.script(
      buildDevboxShellCredentialPrepareScript(profileId, identity.sessionName, remoteCwd, socketName),
      15_000
    )
  }
  const exitCode = await runSystemSshInteractive(
    endpoint,
    buildDevboxShellAttachCommand(identity.sessionName, remoteCwd, profileId, socketName)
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
  const canonical = canonicalSessions(sessions)
  const mostRecent = selectMostRecentCanonicalSession(sessions)?.session
  const marked = canonical.map((session) => ({
    ...session,
    mostRecent: session.sessionName === mostRecent?.sessionName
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
  const identity = resolveDevboxShellTarget(target, sessions, true)
  if (identity.canonical) {
    assertDevboxShellSessionName(profileId, identity.session.sessionName)
  }
  await runner.command(buildDevboxShellKillCommand(identity.session.sessionName, identity.socketName, true))
  return {
    ...identity.session,
    profileId,
    killed: true
  }
}

export async function killAllDevboxShells(
  profileId: string,
  runner: DevboxSshRunner,
  output?: ShellOutput
): Promise<DevboxShellKillAllResult> {
  await ensureDevboxTmux(runner, output)
  const sessions = await listOwnedDevboxShellSessions(profileId, runner)
  for (const session of sessions) {
    if (session.canonical) {
      assertDevboxShellSessionName(profileId, session.session.sessionName)
    }
    // The session may disappear between list and kill. A missing target is a
    // successful cleanup outcome; never broaden this to kill-server or a glob.
    await runner.command(buildDevboxShellKillCommand(session.session.sessionName, session.socketName, true))
  }
  return {
    profileId,
    count: sessions.length,
    sessions: sessions.map((session) => session.session.sessionName),
    killed: true
  }
}
