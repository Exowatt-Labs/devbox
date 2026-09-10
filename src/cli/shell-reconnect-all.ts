import type { DevboxShellSession } from './shell-sessions'
import {
  buildDevboxShellAttachCommandLine,
  createForcaTerminal,
  findForcaCli,
  probeForcaRuntime,
  resolveDevboxSelfCommand,
  resolveForcaWorktreeSelector,
  runForcaCommand,
  type ForcaCommandRunner
} from './forca-terminals'

export type DevboxShellReconnectAllPlanRow = {
  id: number
  name?: string
  sessionName: string
  action: 'here' | 'forca' | 'skip-attached'
  command: string
}

export type DevboxShellReconnectAllResult = {
  profileId: string
  worktreeSelector?: string
  dryRun: boolean
  rows: (DevboxShellReconnectAllPlanRow & {
    status: 'planned' | 'launched' | 'failed'
    handle?: string
    error?: string
  })[]
  here?: { id: number; sessionName: string }
}

type ReconnectAllInput = {
  profileId: string
  sessions: readonly DevboxShellSession[]
  hereSessionName?: string
  cwd: string
  dryRun: boolean
  worktreeOverride?: string
  env: NodeJS.ProcessEnv
  run?: ForcaCommandRunner
  forcaBinary?: string
  devboxCommand?: string
}

type ReconnectAllResultRow = DevboxShellReconnectAllPlanRow & {
  status: 'planned' | 'launched' | 'failed'
  handle?: string
  error?: string
}

export function planDevboxShellReconnectAll(
  sessions: readonly DevboxShellSession[],
  hereSessionName: string | undefined,
  devboxCommand: string,
  profileId: string
): DevboxShellReconnectAllPlanRow[] {
  return [...sessions]
    .sort((left, right) => left.id - right.id)
    .map((session) => ({
      id: session.id,
      ...(session.name === undefined ? {} : { name: session.name }),
      sessionName: session.sessionName,
      action: session.attached
        ? 'skip-attached' as const
        : session.sessionName === hereSessionName ? 'here' as const : 'forca' as const,
      command: buildDevboxShellAttachCommandLine(devboxCommand, profileId, session.id)
    }))
}

export async function runDevboxShellReconnectAll(
  input: ReconnectAllInput
): Promise<DevboxShellReconnectAllResult> {
  const devboxCommand = input.devboxCommand ?? resolveDevboxSelfCommand()
  const plan = planDevboxShellReconnectAll(input.sessions, input.hereSessionName, devboxCommand, input.profileId)
  const rows: ReconnectAllResultRow[] = plan.map((row) => ({ ...row, status: 'planned' }))
  const hereRow = rows.find((row) => row.action === 'here')
  const base: DevboxShellReconnectAllResult = {
    profileId: input.profileId,
    dryRun: input.dryRun,
    rows,
    ...(hereRow === undefined ? {} : { here: { id: hereRow.id, sessionName: hereRow.sessionName } })
  }
  const forcaRows = rows.filter((row) => row.action === 'forca')
  if (forcaRows.length === 0) {return base}

  const binary = input.forcaBinary ?? findForcaCli(input.env)
  if (input.dryRun) {return base}
  const manual = manualReconnectCommands(rows)
  if (binary === undefined || binary.length === 0) {
    throw new Error(`Forca CLI (forca) not found on PATH. Reconnect manually:\n${manual}`)
  }

  const run = input.run ?? runForcaCommand
  const runtime = await probeForcaRuntime(run, binary)
  if (!runtime.ok) {
    throw new Error(`Forca runtime is not reachable (${runtime.reason}). Reconnect manually:\n${manual}`)
  }

  const worktreeSelector = await resolveForcaWorktreeSelector(
    run,
    binary,
    input.cwd,
    input.worktreeOverride
  )
  base.worktreeSelector = worktreeSelector
  for (const row of forcaRows) {
    try {
      const created = await createForcaTerminal(run, binary, {
        worktreeSelector,
        command: row.command,
        cwd: input.cwd
      })
      if (created.ok) {
        row.status = 'launched'
        if (created.handle !== undefined) {row.handle = created.handle}
      } else {
        row.status = 'failed'
        row.error = created.reason
      }
    } catch (error) {
      row.status = 'failed'
      row.error = error instanceof Error ? error.message : String(error)
    }
  }
  return base
}

function manualReconnectCommands(
  rows: readonly ReconnectAllResultRow[]
): string {
  return rows
    .filter((row) => row.action !== 'skip-attached')
    .map((row) => `  ${row.command}`)
    .join('\n')
}
