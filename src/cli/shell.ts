import { isAbsolute } from 'node:path'
import type { DevboxSshRunner, SshEndpoint } from '../shared/ssh-runner-types'
import { shellEscape } from '../ssh/shell-escape'
import { buildShellAttachMarkerInput, runDevboxShellInteractive } from './shell-terminal-attach'
import {
  killCurrentDevboxShell as killCurrentDevboxShellWithResolution,
  killUnattachedDevboxShells as killUnattachedDevboxShellsWithOperations
} from './shell-current'
import type { TmuxDisplayMessage } from './shell-current'
import {
  buildDevboxShellEnvironmentRefreshScript,
  buildDevboxShellSourceCommand,
  stageDevboxCredentialEnv
} from '../core/devbox-credential-env'

import { assertDevboxOwnedShellSessionName } from './shell-sessions'
import {
  buildDevboxShellKillCommand,
  buildDevboxTmuxDefaults,
  buildDevboxTmuxInvocation,
  devboxShellSocketName,
  ensureDevboxTmux
} from './shell-tmux'
import {
  canonicalSessions,
  createNextShellIdentity,
  listOwnedDevboxShellSessions,
  resolveDevboxShellTarget,
  selectMostRecentCanonicalSession
} from './shell-lifecycle'
import type { DevboxShellSocketSelection } from './shell-lifecycle'
import type { DevboxShellAttachResult, DevboxShellKillAllResult, DevboxShellKillResult, DevboxShellKillUnattachedResult, DevboxShellListResult } from './shell-sessions'
export {
  assertDevboxOwnedShellSessionName,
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
  DevboxShellKillUnattachedResult,
  DevboxShellListResult,
  DevboxShellSession,
  DevboxShellSessionIdentity
} from './shell-sessions'
export {
  buildDevboxShellKillCommand,
  buildDevboxShellListCommand,
  DEVBOX_SHELL_INSTALL_COMMAND,
  devboxShellSocketName,
  ensureDevboxTmux
} from './shell-tmux'
export { buildDevboxShellKillIfUnattachedCommand } from './shell-current'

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
  const create = `${tmux} new-session -d -s "$session" -c "$cwd"${source}`
  return [
    'set -e',
    ...(socketName === undefined ? [] : [`socket=${shellEscape(socketName)}`]),
    `session=${shellEscape(sessionName)}`,
    `cwd=${shellEscape(remoteCwd)}`,
    ...buildDevboxSessionEnsureScript(tmux, create, 'cwd', socketName),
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
  const create = `${tmux} new-session -d -s "$session" -c "$root" ${source}`
  return [
    'set -Eeuo pipefail',
    ...(socketName === undefined ? [] : [`socket=${shellEscape(socketName)}`]),
    `session=${shellEscape(sessionName)}`,
    `root=${shellEscape(remoteRoot)}`,
    ...buildDevboxSessionEnsureScript(tmux, create, 'root', socketName),
    buildDevboxShellEnvironmentRefreshScript(profileId, sessionName, socketName)
  ].join('\n')
}

function buildDevboxSessionEnsureScript(
  tmux: string,
  create: string,
  cwdVariable: 'cwd' | 'root',
  socketName?: string
): string[] {
  if (socketName === undefined) {
    return [`if ! ${tmux} has-session -t "$session" 2>/dev/null; then`, `  ${create}`, 'fi']
  }
  const defaults = buildDevboxTmuxDefaults(tmux)
  const cleanup = `${tmux} kill-session -t "$bootstrap" 2>/dev/null || true`
  return [
    `if ${tmux} has-session -t "$session" 2>/dev/null; then`,
    ...defaults.map((command) => `  ${command}`),
    'else',
    '  bootstrap="devbox-bootstrap-$$"',
    `  ${tmux} new-session -d -s "$bootstrap" -c "$${cwdVariable}"`,
    `  trap '${cleanup}' EXIT`,
    ...defaults.map((command) => `  ${command}`),
    `  ${create}`,
    `  ${cleanup}`,
    '  trap - EXIT',
    'fi'
  ]
}

export function resolveDevboxShellAttachSocket(
  profileId: string,
  existing: DevboxShellSocketSelection | undefined
): string | undefined {
  return existing === undefined ? devboxShellSocketName(profileId) : existing.socketName
}

export async function attachDevboxShell(
  profileId: string,
  target: string | undefined,
  remoteRoot: string,
  profileShellDir: string | undefined,
  runner: DevboxSshRunner,
  endpoint: SshEndpoint,
  output?: ShellOutput,
  envFile?: string,
  terminalMarkers = true
): Promise<DevboxShellAttachResult> {
  await ensureDevboxTmux(runner, output)
  const sessions = await listOwnedDevboxShellSessions(profileId, runner)
  const existing = target === undefined
    ? selectMostRecentCanonicalSession(sessions)
    : resolveDevboxShellTarget(target, sessions)
  const identity = existing?.session ?? createNextShellIdentity(profileId, canonicalSessions(sessions))
  // New sessions always use the private socket. An existing canonical session
  // keeps the socket on which lifecycle discovery found it, including legacy
  // default-socket sessions during the transition.
  const socketName = resolveDevboxShellAttachSocket(profileId, existing)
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
  const exitCode = await runDevboxShellInteractive(
    endpoint,
    buildDevboxShellAttachCommand(identity.sessionName, remoteCwd, profileId, socketName),
    buildShellAttachMarkerInput(profileId, identity, endpoint, socketName, existing?.session.currentCommand === 'phi', existing === undefined ? remoteCwd : undefined),
    { terminalMarkers }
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
  envFile?: string,
  terminalMarkers = true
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
  const exitCode = await runDevboxShellInteractive(
    endpoint,
    buildDevboxShellAttachCommand(identity.sessionName, remoteCwd, profileId, socketName),
    buildShellAttachMarkerInput(profileId, identity, endpoint, socketName, false, remoteCwd),
    { terminalMarkers }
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

export function killCurrentDevboxShell(
  profileId: string,
  runner: DevboxSshRunner,
  env: NodeJS.ProcessEnv = process.env,
  output?: ShellOutput,
  displayMessage?: TmuxDisplayMessage
): Promise<DevboxShellKillResult> {
  return killCurrentDevboxShellWithResolution(
    profileId,
    env,
    (sessionName, socketSelection) => killDevboxShell(profileId, sessionName, runner, output, socketSelection),
    displayMessage
  )
}

export async function killDevboxShell(
  profileId: string,
  target: string,
  runner: DevboxSshRunner,
  output?: ShellOutput,
  socketSelection?: DevboxShellSocketSelection
): Promise<DevboxShellKillResult> {
  await ensureDevboxTmux(runner, output)
  const sessions = await listOwnedDevboxShellSessions(profileId, runner)
  const identity = resolveDevboxShellTarget(target, sessions, true, socketSelection)
  assertDevboxOwnedShellSessionName(profileId, identity.session.sessionName)
  await runner.command(buildDevboxShellKillCommand(identity.session.sessionName, identity.socketName, true))
  return {
    ...identity.session,
    profileId,
    killed: true
  }
}

export function killUnattachedDevboxShells(
  profileId: string,
  runner: DevboxSshRunner,
  output?: ShellOutput
): Promise<DevboxShellKillUnattachedResult> {
  return killUnattachedDevboxShellsWithOperations(profileId, runner, output, {
    ensureTmux: ensureDevboxTmux,
    listOwned: listOwnedDevboxShellSessions,
    assertSessionName: assertDevboxOwnedShellSessionName
  })
}

export async function killAllDevboxShells(
  profileId: string,
  runner: DevboxSshRunner,
  output?: ShellOutput
): Promise<DevboxShellKillAllResult> {
  await ensureDevboxTmux(runner, output)
  const sessions = await listOwnedDevboxShellSessions(profileId, runner)
  for (const session of sessions) {
    assertDevboxOwnedShellSessionName(profileId, session.session.sessionName)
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
