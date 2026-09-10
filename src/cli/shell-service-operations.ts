import type { DevboxSshRunner } from '../shared/ssh-runner-types'
import type { DevboxShellAttachHistory } from './shell-attach-history'
import { createDevboxShellAttachHistory, readDevboxTtyPath, resolveDevboxTerminalKey } from './shell-attach-history'
import { resolveDevboxSelfCommand } from './forca-terminals'
import { listDevboxShellSessions } from './shell'
import { runDevboxShellReconnectAll, type DevboxShellReconnectAllResult } from './shell-reconnect-all'

export function createDevboxServiceShellHistory(
  stateRoot: string,
  env: NodeJS.ProcessEnv
): DevboxShellAttachHistory {
  return createDevboxShellAttachHistory({
    stateRoot,
    env,
    terminalKey: resolveDevboxTerminalKey(env, readDevboxTtyPath)
  })
}

export async function runDevboxServiceShellReconnectAll(input: {
  profileId: string
  runner: DevboxSshRunner
  history: DevboxShellAttachHistory
  cwd: string
  dryRun: boolean
  worktreeOverride?: string
  allowHere: boolean
  env: NodeJS.ProcessEnv
}): Promise<DevboxShellReconnectAllResult> {
  const sessions = await listDevboxShellSessions(input.profileId, input.runner)
  const hereSessionName = input.allowHere
    ? (await input.history.lastForTerminal(input.profileId))?.sessionName
    : undefined
  return runDevboxShellReconnectAll({
    profileId: input.profileId,
    sessions: sessions.sessions,
    hereSessionName,
    cwd: input.cwd,
    dryRun: input.dryRun,
    worktreeOverride: input.worktreeOverride,
    env: input.env,
    devboxCommand: resolveDevboxSelfCommand()
  })
}
