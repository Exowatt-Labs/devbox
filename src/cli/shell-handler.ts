import { CliArgumentError } from './args'
import { formatDevboxStage, printDevboxResult } from './format'
import { operationKey } from './operations'
import { parseDevboxShellCommand } from './shell-command'
import type { HandlerContext } from './handlers'

export async function handleShell({ flags, service, positionalArgs, rawArgs, json, cwd }: HandlerContext): Promise<void> {
  if (rawArgs && rawArgs.length > 0) {
    throw new CliArgumentError('devbox shell does not accept passthrough arguments; use a shell verb or target.')
  }
  const command = parseDevboxShellCommand(positionalArgs ?? [], flags)
  const profileId = requiredProfile(flags)

  if (command.verb === 'list') {
    const value = await service.shellList(profileId)
    printShellResult('shell ls', 'shell.list', value, flags, json)
    return
  }
  if (command.verb === 'remove') {
    if (command.all) {
      const value = await service.shellKillAll(profileId)
      printShellResult('shell rm --all', 'shell.kill-all', value, flags, json)
      return
    }
    if (command.unattached) {
      const value = await service.shellKillUnattached(profileId)
      printShellResult('shell rm --unattached', 'shell.kill-unattached', value, flags, json)
      return
    }
    const value = command.target === 'this'
      ? await service.shellKillCurrent(profileId)
      : await service.shellKill(profileId, command.target!)
    printShellResult('shell rm', 'shell.kill', value, flags, json)
    return
  }
  if (command.verb === 'resume') {
    const value = await service.shellResume(profileId, !json, !command.noReconnect, !command.noLoginRelay)
    process.exitCode = value.exitCode
    return
  }
  if (command.verb === 'reconnect-all') {
    const value = await service.shellReconnectAll(profileId, {
      cwd,
      dryRun: command.dryRun,
      worktreeOverride: command.worktree,
      allowHere: !json && process.stdout.isTTY === true
    })
    printShellResult('shell reconnect --all', 'shell.reconnect-all', value, flags, json)
    if (!json && !command.dryRun) {
      const hereRow = value.rows.find((row) => row.action === 'here')
      if (hereRow !== undefined && hereRow.status !== 'failed') {
        const attached = await service.shellAttach(profileId, String(hereRow.id), true, true)
        process.exitCode = attached.exitCode
      }
    }
    return
  }
  const value = command.verb === 'new'
    ? await service.shellNew(profileId, command.name, command.cwd, !json, !command.noReconnect, !command.noLoginRelay)
    : await service.shellAttach(profileId, command.target, !json, !command.noReconnect, !command.noLoginRelay)
  process.exitCode = value.exitCode
}

function requiredProfile(flags: ReadonlyMap<string, string | boolean>): string {
  const value = flags.get('profile')
  if (typeof value === 'string' && value.length > 0) {return value}
  throw new CliArgumentError('Missing required --profile')
}

function printShellResult(
  command: string,
  operation: string,
  value: unknown,
  flags: Map<string, string | boolean>,
  json: boolean
): void {
  const key = flags.get('operation-key')
  const explicit = typeof key === 'string' && key.length > 0 ? key : undefined
  printDevboxResult(command, operation, value, operationKey(operation, value, explicit), json, formatDevboxStage)
}
