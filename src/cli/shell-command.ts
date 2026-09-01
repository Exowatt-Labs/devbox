import { CliArgumentError, type FlagValue } from './args'

export type DevboxShellCommand =
  | { verb: 'attach'; target?: string }
  | { verb: 'new'; name?: string; cwd?: string }
  | { verb: 'list' }
  | { verb: 'remove'; target?: string; all: boolean; unattached?: boolean }

/**
 * Parse the shell-only verbs while keeping the top-level CLI parser small.
 * Legacy v0.1.5 flags deliberately remain accepted here as hidden aliases.
 */
export function parseDevboxShellCommand(
  positionalArgs: readonly string[],
  flags: ReadonlyMap<string, FlagValue>
): DevboxShellCommand {
  const list = readBooleanFlag(flags, 'list')
  const all = readBooleanFlag(flags, 'all')
  const unattached = readBooleanFlag(flags, 'unattached')
  const name = readValueFlag(flags, 'name', '--name requires a value.')
  const kill = readValueFlag(flags, 'kill', '--kill requires a session name.')
  const cwd = readValueFlag(flags, 'cwd', '--cwd requires a remote directory.')

  if (name !== undefined && kill !== undefined) {
    throw new CliArgumentError('devbox shell --kill cannot be combined with --name.')
  }
  if (list && (name !== undefined || kill !== undefined || all || unattached || cwd !== undefined)) {
    throw new CliArgumentError('devbox shell --list cannot be combined with --name, --kill, --all, --unattached, or --cwd.')
  }
  if (unattached && (name !== undefined || kill !== undefined || all || cwd !== undefined)) {
    throw new CliArgumentError('devbox shell --unattached cannot be combined with --name, --kill, --all, or --cwd.')
  }

  const [verb, ...rest] = positionalArgs
  if (verb === undefined) {
    if (list) {return { verb: 'list' }}
    if (kill !== undefined) {return { verb: 'remove', target: kill, all: false }}
    if (all) {return { verb: 'remove', all: true }}
    if (unattached) {
      throw new CliArgumentError("Usage: devbox shell rm --unattached")
    }
    if (name !== undefined) {
      if (cwd !== undefined) {throw new CliArgumentError("--cwd is only supported with 'devbox shell new'.")}
      return { verb: 'attach', target: name }
    }
    if (cwd !== undefined) {throw new CliArgumentError("--cwd is only supported with 'devbox shell new'.")}
    return { verb: 'attach' }
  }

  if (list || name !== undefined || kill !== undefined || (cwd !== undefined && verb !== 'new') || (unattached && verb !== 'rm')) {
    throw new CliArgumentError('Shell flags --list, --name, --kill, --cwd, and --unattached are only supported without a shell verb, except --unattached on rm.')
  }

  switch (verb) {
    case 'ls':
      if (rest.length > 0 || all) {throw new CliArgumentError('Usage: devbox shell ls [--json]')}
      return { verb: 'list' }
    case 'new': {
      if (rest.length > 1 || all) {throw new CliArgumentError('Usage: devbox shell new [name] [--cwd <remote-dir>]')}
      return { verb: 'new', ...(rest[0] === undefined ? {} : { name: rest[0] }), ...(cwd === undefined ? {} : { cwd }) }
    }
    case 'rm':
      if (rest.length > 1 || (all && rest.length > 0) || (unattached && rest.length > 0) || (all && unattached)) {
        throw new CliArgumentError('Usage: devbox shell rm <id-or-name> | --all | --unattached | this')
      }
      if (all) {return { verb: 'remove', all: true }}
      if (unattached) {return { verb: 'remove', all: false, unattached: true }}
      if (rest[0] === undefined) {throw new CliArgumentError('Usage: devbox shell rm <id-or-name> | --all | --unattached | this')}
      return { verb: 'remove', target: rest[0], all: false }
    default:
      if (rest.length > 0 || all) {
        throw new CliArgumentError('Usage: devbox shell <id-or-name>')
      }
      return { verb: 'attach', target: verb }
  }
}

function readBooleanFlag(flags: ReadonlyMap<string, FlagValue>, name: string): boolean {
  const value = flags.get(name)
  if (value === undefined) {return false}
  if (value !== true) {throw new CliArgumentError(`--${name} does not take a value.`)}
  return true
}

function readValueFlag(
  flags: ReadonlyMap<string, FlagValue>,
  name: string,
  missingMessage: string
): string | undefined {
  const value = flags.get(name)
  if (value === undefined) {return undefined}
  if (typeof value !== 'string' || value.length === 0) {throw new CliArgumentError(missingMessage)}
  return value
}
