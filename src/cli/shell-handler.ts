import { CliArgumentError } from './args'
import { getOptionalStringFlag } from './flags'
import { formatDevboxStage, printDevboxResult } from './format'
import { operationKey } from './operations'
import type { HandlerContext } from './handlers'

export async function handleShell({ flags, service, rawArgs, json }: HandlerContext): Promise<void> {
  const profileId = requiredProfile(flags)
  if (rawArgs && rawArgs.length > 0) {
    throw new CliArgumentError('devbox shell does not accept command arguments; use --name, --list, or --kill.')
  }
  if (flags.has('list') && flags.get('list') !== true) {
    throw new CliArgumentError('--list does not take a value.')
  }
  if (flags.has('name') && typeof flags.get('name') !== 'string') {
    throw new CliArgumentError('--name requires a value.')
  }
  if (flags.has('kill') && typeof flags.get('kill') !== 'string') {
    throw new CliArgumentError('--kill requires a session name.')
  }
  const list = flags.get('list') === true
  const kill = getOptionalStringFlag(flags, 'kill')
  const name = getOptionalStringFlag(flags, 'name')
  if (list && (kill !== undefined || name !== undefined)) {
    throw new CliArgumentError('devbox shell --list cannot be combined with --name or --kill.')
  }
  if (kill !== undefined && name !== undefined) {
    throw new CliArgumentError('devbox shell --kill cannot be combined with --name.')
  }
  if (list) {
    const value = await service.shellList(profileId)
    printShellResult('shell --list', 'shell.list', value, flags, json)
    return
  }
  if (kill !== undefined) {
    const value = await service.shellKill(profileId, kill)
    printShellResult('shell --kill', 'shell.kill', value, flags, json)
    return
  }
  const value = await service.shellAttach(profileId, name ?? 'main')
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
