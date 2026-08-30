#!/usr/bin/env node
import { realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DevboxProfileConfigStore } from '../core/devbox-profile-config'
import { DevboxProfileStore } from '../core/devbox-profile-store'
import { findCommandSpec, parseArgs, resolveHelpPath, validateCommandAndFlags } from './args'
import { DEVBOX_HANDLERS, type HandlerContext } from './handlers'
import { devboxExitCode, printDevboxError } from './format'
import { DevboxService, resolveDevboxStateRoot } from './operations'
import { resolveDevboxProfile } from './profile-resolution'
import { COMMAND_SPECS } from './specs'
import { DEVBOX_VERSION } from './version'

export { COMMAND_SPECS }
export { DEVBOX_VERSION }

export type ServiceFactory = () => DevboxService
export type MainOptions = {
  exitGuard?: (code: number) => void
}

const defaultServiceFactory: ServiceFactory = () => new DevboxService()

export function scheduleExitGuard(
  code: number,
  exit: (code: number) => never = process.exit
): void {
  const timer = setTimeout(() => exit(code), 250)
  timer.unref()
}

export async function main(
  argv = process.argv.slice(2),
  cwd = process.cwd(),
  makeService: ServiceFactory = defaultServiceFactory,
  options: MainOptions = {}
): Promise<void> {
  if (argv[0] === '--version' || argv[0] === '-v' || argv[0] === 'version') {
    process.stdout.write(`devbox ${DEVBOX_VERSION} (previously devbox 0.1.8)\n`)
    return
  }
  const parsed = parseArgs(argv)
  const helpPath = resolveHelpPath(parsed)
  if (helpPath !== null) {
    printHelp(helpPath)
    return
  }
  if (parsed.commandPath.length === 0) {
    printHelp([])
    return
  }
  if (!findCommandSpec(COMMAND_SPECS, parsed.commandPath)) {
    console.error(`Unknown command: ${parsed.commandPath.join(' ')}`)
    printHelp([], console.error)
    process.exitCode = 2
    return
  }
  const json = parsed.flags.get('json') === true
  try {
    validateCommandAndFlags(COMMAND_SPECS, parsed)
    const handler = DEVBOX_HANDLERS[parsed.commandPath.join(' ')]
    if (!handler) {throw new Error(`Unknown command: ${parsed.commandPath.join(' ')}`)}
    const service = makeService()
    try {
      const selection = profileScopedCommand(parsed.commandPath)
        ? resolveDevboxProfile(parsed.flags, {
            profiles: new DevboxProfileStore({
              rootDir: join(resolveDevboxStateRoot(process.env), 'profiles'),
              env: process.env
            }).listProfiles(),
            env: process.env,
            configuredDefault: new DevboxProfileConfigStore(
              join(resolveDevboxStateRoot(process.env), 'config.json')
            ).getDefaultProfile()
          })
        : undefined
      if (selection) {
        parsed.flags.set('profile', selection.profileId)
      }
      const context: HandlerContext = {
        flags: parsed.flags,
        service,
        cwd,
        json,
        profile: selection?.profile,
        positionalArgs: parsed.positionalArgs,
        rawArgs: parsed.passthroughArgs,
        holdForeground: parsed.commandPath.join(' ') === 'ports open' ? waitForTerminationSignal : undefined
      }
      await handler(context)
    } catch (error) {
      printDevboxError(parsed.commandPath.join(' '), error, json)
      process.exitCode = devboxExitCode(error)
    } finally {
      try {
        await service.dispose?.()
      } catch (error) {
        printDevboxError(parsed.commandPath.join(' '), error, json)
        process.exitCode = devboxExitCode(error)
      }
      process.exitCode ??= 0
      const code = typeof process.exitCode === 'number' ? process.exitCode : 0
      const exitGuard = options.exitGuard ?? (makeService === defaultServiceFactory ? scheduleExitGuard : undefined)
      exitGuard?.(code)
    }
  } catch (error) {
    printDevboxError(parsed.commandPath.join(' '), error, json)
    process.exitCode = devboxExitCode(error)
  }
}

function waitForTerminationSignal(): Promise<void> {
  return new Promise((resolve) => {
    const finish = (): void => {
      process.removeListener('SIGINT', finish)
      process.removeListener('SIGTERM', finish)
      process.exitCode = 0
      resolve()
    }
    process.once('SIGINT', finish)
    process.once('SIGTERM', finish)
  })
}

function printHelp(path: readonly string[], write: (line: string) => void = console.log): void {
  const spec = findCommandSpec(COMMAND_SPECS, path)
  if (spec) {
    write(`${spec.summary}\n\nUsage: ${spec.usage}`)
    for (const note of spec.notes ?? []) {write(`\n${note}`)}
    if (spec.examples && spec.examples.length > 0) {
      write('\nExamples:')
      for (const example of spec.examples) {write(`  ${example}`)}
    }
    return
  }
  write(`Devbox standalone CLI

Usage: devbox <command> [flags]

Everyday commands (single profile: no --profile needed):
  devbox status
  devbox pair
  devbox run -- /bin/sh -c 'echo hello'
  devbox shell
  devbox jobs log --job-id <id>
  devbox ports open --remote-port 8080
`)
  for (const specItem of COMMAND_SPECS) {
    write(`  ${specItem.usage.padEnd(92)} ${specItem.summary}`)
  }
  write('\nGlobal flags: --help --json --version')
}

function profileScopedCommand(path: readonly string[]): boolean {
  return path.length > 0 && !(path[0] === 'profile' && ['create', 'list', 'use'].includes(path[1] ?? ''))
}

if (isMainModule()) {void main()}

function isMainModule(): boolean {
  if (!process.argv[1]) {
    return false
  }
  try {
    return realpathSync(import.meta.filename) === realpathSync(resolve(process.argv[1]))
  } catch {
    return false
  }
}
