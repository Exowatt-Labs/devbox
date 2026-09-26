import type { DevboxSshRunner, SshEndpoint } from '../shared/ssh-runner-types'
import { buildShellAttachMarkerInput, runDevboxShellInteractive } from './shell-terminal-attach'
import {
  formatDevboxShellReconnectLabel,
  isDevboxShellReconnectEnabled,
  runDevboxShellWithReconnect
} from './shell-reconnect'
import {
  resolveDevboxResumeTarget,
  type DevboxShellAttachHistory
} from './shell-attach-history'
import { buildDevboxShellAttachCommand, buildDevboxShellCredentialPrepareScript } from './shell-scripts'
import { ensureDevboxShellDirectory, resolveDevboxShellCwd } from './shell-paths'
import {
  killCurrentDevboxShellLocally,
  killUnattachedDevboxShells as killUnattachedDevboxShellsWithOperations
} from './shell-current'

export {
  buildDevboxShellAttachCommand,
  buildDevboxShellCredentialPrepareScript
} from './shell-scripts'
import type { TmuxDisplayMessage } from './shell-current'
import { stageDevboxCredentialEnv } from '../core/devbox-credential-env'

import { assertDevboxOwnedShellSessionName } from './shell-sessions'
import {
  buildDevboxShellKillCommand,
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
  DEVBOX_DARWIN_SHELL_INSTALL_COMMAND,
  DEVBOX_SHELL_INSTALL_COMMAND,
  devboxShellSocketName,
  ensureDevboxTmux
} from './shell-tmux'
export { buildDevboxShellKillIfUnattachedCommand } from './shell-current'
export { ensureDevboxShellDirectory, resolveDevboxShellCwd, validateDevboxShellPath } from './shell-paths'

export type ShellOutput = (line: string) => void
export type DevboxShellAttachOptions = {
  reconnect?: boolean
  history?: DevboxShellAttachHistory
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
  terminalMarkers = true,
  options: DevboxShellAttachOptions = {}
): Promise<DevboxShellAttachResult> {
  await ensureDevboxTmux(runner, output)
  const sessions = await listOwnedDevboxShellSessions(profileId, runner)
  const existing = target === undefined
    ? selectMostRecentCanonicalSession(sessions)
    : resolveDevboxShellTarget(target, sessions)
  const identity = existing?.session ?? createNextShellIdentity(profileId, canonicalSessions(sessions))
  try {
    await options.history?.record({ profileId, sessionName: identity.sessionName, id: identity.id, ...(identity.name === undefined ? {} : { name: identity.name }) })
  } catch {
    // Attach history is best effort and must never block the shell.
  }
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
  const markerInput = buildShellAttachMarkerInput(profileId, identity, endpoint, socketName, existing?.session.currentCommand === 'phi', existing === undefined ? remoteCwd : undefined)
  const outcome = await runDevboxShellWithReconnect({
    attempt: () => runDevboxShellInteractive(
      endpoint,
      buildDevboxShellAttachCommand(identity.sessionName, remoteCwd, profileId, socketName),
      markerInput,
      { terminalMarkers }
    ),
    label: formatDevboxShellReconnectLabel({ id: identity.id, name: identity.name, username: endpoint.username, host: endpoint.host }),
    enabled: options.reconnect !== false && terminalMarkers !== false && isDevboxShellReconnectEnabled(process.env, process.stdin, process.stderr)
  })
  return {
    ...identity,
    profileId,
    exitCode: outcome.exitCode,
    ...(outcome.attempts > 1 ? { reconnectAttempts: outcome.attempts - 1 } : {})
  }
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
  terminalMarkers = true,
  options: DevboxShellAttachOptions = {}
): Promise<DevboxShellAttachResult> {
  await ensureDevboxTmux(runner, output)
  const sessions = await listOwnedDevboxShellSessions(profileId, runner)
  const identity = createNextShellIdentity(profileId, canonicalSessions(sessions), name)
  try {
    await options.history?.record({ profileId, sessionName: identity.sessionName, id: identity.id, ...(identity.name === undefined ? {} : { name: identity.name }) })
  } catch {
    // Attach history is best effort and must never block the shell.
  }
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
  const markerInput = buildShellAttachMarkerInput(profileId, identity, endpoint, socketName, false, remoteCwd)
  const outcome = await runDevboxShellWithReconnect({
    attempt: () => runDevboxShellInteractive(
      endpoint,
      buildDevboxShellAttachCommand(identity.sessionName, remoteCwd, profileId, socketName),
      markerInput,
      { terminalMarkers }
    ),
    label: formatDevboxShellReconnectLabel({ id: identity.id, name: identity.name, username: endpoint.username, host: endpoint.host }),
    enabled: options.reconnect !== false && terminalMarkers !== false && isDevboxShellReconnectEnabled(process.env, process.stdin, process.stderr)
  })
  return {
    ...identity,
    profileId,
    exitCode: outcome.exitCode,
    ...(outcome.attempts > 1 ? { reconnectAttempts: outcome.attempts - 1 } : {})
  }
}

export async function resumeDevboxShell(
  profileId: string,
  remoteRoot: string,
  profileShellDir: string | undefined,
  runner: DevboxSshRunner,
  endpoint: SshEndpoint,
  history: DevboxShellAttachHistory,
  output?: ShellOutput,
  envFile?: string,
  terminalMarkers = true,
  options: DevboxShellAttachOptions = {}
): Promise<DevboxShellAttachResult> {
  await ensureDevboxTmux(runner, output)
  const sessions = await listOwnedDevboxShellSessions(profileId, runner)
  const target = await resolveDevboxResumeTarget(history, profileId, canonicalSessions(sessions))
  if (target === undefined) {
    return attachDevboxShell(profileId, undefined, remoteRoot, profileShellDir, runner, endpoint, output, envFile, terminalMarkers, options)
  }
  if (target.source !== 'terminal') {
    const name = target.session.name === undefined ? '' : ` (${target.session.name})`
    const suffix = target.source === 'profile' ? ' — last used from this machine' : ' — no record for this terminal'
    try {
      process.stderr.write(`devbox: resuming most recent shell #${target.session.id}${name}${suffix}\n`)
    } catch {
      // Resume notices are best effort.
    }
  }
  return attachDevboxShell(profileId, target.session.sessionName, remoteRoot, profileShellDir, runner, endpoint, output, envFile, terminalMarkers, options)
}

export async function listDevboxShellSessions(
  profileId: string,
  runner: DevboxSshRunner,
  output?: ShellOutput | number,
  timeoutMs?: number
): Promise<DevboxShellListResult> {
  const progress = typeof output === 'function' ? output : undefined
  const timeout = typeof output === 'number' ? output : timeoutMs
  await ensureDevboxTmux(runner, progress)
  const sessions = await listOwnedDevboxShellSessions(profileId, runner, timeout)
  const canonical = canonicalSessions(sessions)
  const mostRecent = selectMostRecentCanonicalSession(sessions)?.session
  const marked = canonical.map((session) => ({
    ...session,
    mostRecent: session.sessionName === mostRecent?.sessionName
  }))
  return { profileId, mostRecentId: mostRecent?.id ?? null, sessions: marked }
}

export function killCurrentDevboxShell(
  profileId: string | undefined,
  _runner?: DevboxSshRunner,
  env: NodeJS.ProcessEnv = process.env,
  _output?: ShellOutput,
  displayMessage?: TmuxDisplayMessage
): Promise<DevboxShellKillResult> {
  return Promise.resolve(killCurrentDevboxShellLocally(env, undefined, profileId, displayMessage))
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
