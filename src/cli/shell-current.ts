import { basename } from 'node:path'
import { execFileSync } from 'node:child_process'
import type { DevboxSshRunner } from '../shared/ssh-runner-types'
import { shellEscape } from '../ssh/shell-escape'
import type {
  DevboxShellKillResult
} from './shell-sessions'
import { parseDevboxLegacyShellSessionName, parseDevboxShellSessionName } from './shell-sessions'
import type { OwnedShell, DevboxShellSocketSelection } from './shell-lifecycle'
import { buildDevboxTmuxInvocation, type DevboxShellSocket } from './shell-tmux'

export type TmuxDisplayMessage = (
  args: readonly string[],
  env: NodeJS.ProcessEnv
) => string

export type CurrentDevboxShellTarget = {
  sessionName: string
  socketSelection: DevboxShellSocketSelection
}

type ShellOutput = (line: string) => void

type UnattachedShellOperations = {
  ensureTmux: (runner: DevboxSshRunner, output?: ShellOutput) => Promise<void>
  listOwned: (profileId: string, runner: DevboxSshRunner) => Promise<OwnedShell[]>
  assertSessionName: (profileId: string, sessionName: string) => void
}

/**
 * Resolve the session for the shell that invoked the CLI.
 *
 * This intentionally uses execFileSync rather than a shell command: TMUX and
 * TMUX_PANE are inherited process environment, not values that should be
 * interpolated into a local shell script.
 */
export function resolveCurrentDevboxShellTarget(
  env: NodeJS.ProcessEnv = process.env,
  displayMessage: TmuxDisplayMessage = runTmuxDisplayMessage
): CurrentDevboxShellTarget {
  const tmux = env.TMUX?.trim()
  const pane = env.TMUX_PANE?.trim()
  if (!tmux || !pane) {
    throw new Error('Devbox shell rm this requires inherited TMUX and TMUX_PANE.')
  }

  let output: string
  try {
    output = displayMessage(['display-message', '-p', '-t', pane, '#{session_name}'], env)
  } catch {
    throw new Error('Devbox shell rm this could not resolve the current tmux session.')
  }

  const sessions = output
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  if (sessions.length !== 1) {
    throw new Error('Devbox shell rm this could not resolve exactly one current tmux session.')
  }
  return {
    sessionName: sessions[0]!,
    socketSelection: { socketName: inferTmuxSocketName(tmux) }
  }
}

export function resolveCurrentDevboxShellSession(
  env: NodeJS.ProcessEnv = process.env,
  displayMessage: TmuxDisplayMessage = runTmuxDisplayMessage
): string {
  return resolveCurrentDevboxShellTarget(env, displayMessage).sessionName
}

/** Build the race-safe exact-session kill used by rm --unattached. */
export function buildDevboxShellKillIfUnattachedCommand(
  sessionName: string,
  socketName?: DevboxShellSocket
): string {
  const target = shellEscape(sessionName)
  const tmux = buildDevboxTmuxInvocation(socketName, false)
  // Print evidence before killing the session: tmux cannot display a message
  // from a session after that kill removes the server's final session.
  const successBranch = [
    `display-message -p -t ${target} ${shellEscape('#{session_name}')}`,
    `kill-session -t ${target}`
  ].join('; ')
  return `${tmux} if-shell -F -t ${target} ${shellEscape('#{==:#{session_attached},0}')} ${shellEscape(successBranch)} 2>/dev/null || true`
}

export async function killCurrentDevboxShell(
  profileId: string,
  env: NodeJS.ProcessEnv,
  kill: (sessionName: string, socketSelection: DevboxShellSocketSelection) => Promise<DevboxShellKillResult>,
  displayMessage?: TmuxDisplayMessage
): Promise<DevboxShellKillResult> {
  const current = resolveCurrentDevboxShellTarget(env, displayMessage)
  if (!parseDevboxShellSessionName(profileId, current.sessionName) && !parseDevboxLegacyShellSessionName(profileId, current.sessionName)) {
    throw new Error(`Current tmux session '${current.sessionName}' is not owned by selected Devbox profile '${profileId}'.`)
  }
  return kill(current.sessionName, current.socketSelection)
}

export async function killUnattachedDevboxShells(
  profileId: string,
  runner: DevboxSshRunner,
  output: ShellOutput | undefined,
  operations: UnattachedShellOperations
): Promise<{ profileId: string; count: number; sessions: readonly string[]; killed: true }> {
  await operations.ensureTmux(runner, output)
  const sessions = await operations.listOwned(profileId, runner)
  const killedSessions: string[] = []
  for (const owned of sessions) {
    const attached = owned.canonical ? owned.session.attached : owned.attached
    // Lifecycle parsing treats every value other than the exact tmux value 0
    // as attached. This fails closed for unknown or malformed metadata.
    if (attached) {continue}
    const sessionName = owned.session.sessionName
    operations.assertSessionName(profileId, sessionName)
    const evidence = await runner.command(
      buildDevboxShellKillIfUnattachedCommand(sessionName, owned.socketName)
    )
    if (evidence.split(/\r?\n/u).some((line) => line.trim() === sessionName)) {
      killedSessions.push(sessionName)
    }
  }
  return {
    profileId,
    count: killedSessions.length,
    sessions: killedSessions,
    killed: true
  }
}

function inferTmuxSocketName(tmux: string): DevboxShellSocket {
  const socket = basename(tmux.split(',', 1)[0]!.trim())
  return socket.startsWith('devbox-') && socket.length > 'devbox-'.length
    ? socket
    : undefined
}

function runTmuxDisplayMessage(args: readonly string[], env: NodeJS.ProcessEnv): string {
  return execFileSync('tmux', [...args], {
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
}
