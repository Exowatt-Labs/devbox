import { CliArgumentError } from './args'
import { getOptionalPositiveIntegerFlag, getOptionalStringFlag, getRequiredStringFlag } from './flags'
import { formatDevboxStage, printDevboxResult } from './format'
import { operationKey, type DevboxServiceLike } from './operations'
import type { CommandHandler } from './handlers'
import type { MutagenServiceAction, MutagenSessionAction } from './hub-types'

export const DEVBOX_MUTAGEN_HANDLERS: Record<string, CommandHandler> = {
  'mutagen status': async (ctx) => {
    const service = requireMethod(ctx.service, 'mutagenStatus', 'mutagen status')
    const profileId = getOptionalStringFlag(ctx.flags, 'profile')
    const value = await service(profileId, { remote: ctx.flags.get('no-remote') !== true })
    printResult('mutagen status', 'mutagen.status', value, ctx)
    const result = value as { topology?: { verdict?: string }; service?: { installed?: boolean }; daemon?: { running?: boolean; origin?: string } }
    const unhealthy = result.topology?.verdict === 'violation' || (result.service?.installed === true && result.daemon?.running === false && result.daemon?.origin !== 'unknown')
    process.exitCode = unhealthy ? 1 : 0
  },
  'mutagen setup': async (ctx) => {
    const service = requireMethod(ctx.service, 'mutagenSetup', 'mutagen setup')
    const profileId = getOptionalStringFlag(ctx.flags, 'profile')
    const value = await service(profileId, {
      service: ctx.flags.get('no-service') !== true,
      remote: ctx.flags.get('no-remote') !== true
    })
    printResult('mutagen setup', 'mutagen.setup', value, ctx)
  },
  'mutagen start': (ctx) => runServiceAction('mutagen start', 'start', ctx),
  'mutagen stop': (ctx) => runServiceAction('mutagen stop', 'stop', ctx),
  'mutagen restart': (ctx) => runServiceAction('mutagen restart', 'restart', ctx),
  'mutagen delete': (ctx) => runServiceAction('mutagen delete', 'delete', ctx),
  'mutagen uninstall': (ctx) => runServiceAction('mutagen delete', 'delete', ctx),
  'mutagen logs': async (ctx) => {
    const service = requireMethod(ctx.service, 'mutagenLogs', 'mutagen logs')
    const lines = getOptionalPositiveIntegerFlag(ctx.flags, 'lines') ?? 80
    const value = await service(lines)
    printResult('mutagen logs', 'mutagen.logs', value, ctx)
  },
  'mutagen flush': (ctx) => runSessionAction('flush', ctx),
  'mutagen pause': (ctx) => runSessionAction('pause', ctx),
  'mutagen resume': (ctx) => runSessionAction('resume', ctx),
  'mutagen spokes': async (ctx) => {
    const service = requireMethod(ctx.service, 'mutagenSpokes', 'mutagen spokes')
    const profileId = getRequiredStringFlag(ctx.flags, 'profile')
    const value = await service(profileId)
    printResult('mutagen spokes', 'mutagen.spokes', value, ctx)
  }
}

function runServiceAction(
  command: string,
  action: MutagenServiceAction,
  ctx: Parameters<CommandHandler>[0]
): Promise<void> {
  const service = requireMethod(ctx.service, 'mutagenServiceAction', command)
  return service(action).then((value) => {
    printResult(command, `mutagen.${action}`, value, ctx)
    if (action === 'stop') {
      process.exitCode = 0
    }
  })
}

async function runSessionAction(
  action: MutagenSessionAction,
  ctx: Parameters<CommandHandler>[0]
): Promise<void> {
  const service = requireMethod(ctx.service, 'mutagenSessionAction', `mutagen ${action}`)
  const profileId = getRequiredStringFlag(ctx.flags, 'profile')
  const value = await service(profileId, action)
  printResult(`mutagen ${action}`, `mutagen.${action}`, value, ctx)
}

function requireMethod<Name extends keyof DevboxServiceLike>(
  service: DevboxServiceLike,
  name: Name,
  command: string
): NonNullable<DevboxServiceLike[Name]> {
  const method = service[name]
  if (typeof method !== 'function') {
    throw new CliArgumentError(`devbox ${command} is unavailable in this service.`)
  }
  return method.bind(service) as NonNullable<DevboxServiceLike[Name]>
}

function printResult(
  command: string,
  operation: string,
  value: unknown,
  ctx: Parameters<CommandHandler>[0]
): void {
  printDevboxResult(
    command,
    operation,
    value,
    operationKey(operation, value, getOptionalStringFlag(ctx.flags, 'operation-key')),
    ctx.json,
    formatDevboxStage,
    ctx.presentation
  )
}
