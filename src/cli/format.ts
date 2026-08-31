import type { DevboxError } from '../shared/devbox-errors'
import { CliArgumentError } from './args'
import { DEVBOX_BLOCKED_OPERATIONS, DevboxBlockedError } from './operations'
import { redactStringValue } from '../core/devbox-redactor-strings'

export const DEVBOX_CLI_SCHEMA_VERSION = 1 as const

export type DevboxJsonEnvelope = {
  schemaVersion: typeof DEVBOX_CLI_SCHEMA_VERSION
  command: string
  ok: boolean
  operationKey?: string
  result?: unknown
  error?: { code: string; message: string; retryable: boolean; context?: unknown; blocked?: unknown }
}

const SECRET_KEY = /auth|credential|password|private|secret|token|capability|cookie/i
const PUBLIC_STATUS_KEYS = new Set(['authorityScope', 'defaultAuthority', 'topology', 'owner', 'epochSequence', 'transition', 'witnesses', 'manifest', 'localGit', 'remoteGit', 'repositories', 'dirtyRepositories', 'unpublishedRepositories', 'passiveRefresh', 'syncBarrier', 'fence', 'enabled', 'parkedGitName', 'refreshStrategy', 'requireCleanHandoff', 'requirePublishedHead', 'excludeWorktrees', 'capability'])
const ERROR_ENV_VALUE = /\b([A-Z_][A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD|AUTH|CREDENTIAL)[A-Z0-9_]*)\s*=\s*\S+/gu

export function printDevboxResult(
  command: string,
  _operation: string,
  value: unknown,
  operationId: string,
  json: boolean,
  formatter: (value: unknown, operationId: string, command: string) => string
): void {
  if (json) {
    console.log(JSON.stringify(sortObject({
      schemaVersion: DEVBOX_CLI_SCHEMA_VERSION,
      command,
      ok: true,
      operationKey: operationId,
      result: sanitizeResult(command, value) ?? null
    }), null, 2))
    return
  }
  console.log(formatter(value, operationId, command))
}

export function printDevboxError(command: string, error: unknown, json: boolean): void {
  const details = errorDetails(error)
  const envelope: DevboxJsonEnvelope = {
    schemaVersion: DEVBOX_CLI_SCHEMA_VERSION,
    command,
    ok: false,
    error: {
      code: details.code,
      message: details.message,
      retryable: details.retryable,
      ...(details.context === undefined ? {} : { context: sanitize(details.context) }),
      ...(details.blocked === undefined ? {} : { blocked: details.blocked })
    }
  }
  if (json) {console.log(JSON.stringify(sortObject(envelope), null, 2))}
  else {console.error(formatDevboxError(error))}
}

export function formatDevboxError(error: unknown): string {
  const details = errorDetails(error)
  const lines = [details.message]
  if (details.blocked) {
    lines.push('Blocked runtime operations required:')
    for (const operation of DEVBOX_BLOCKED_OPERATIONS) {
      lines.push(`  ${operation.command}: ${operation.channel}`)
      lines.push(`    args: ${formatShape(operation.args)}`)
      lines.push(`    response: ${operation.response}`)
    }
  }
  return lines.join('\n')
}

export function devboxExitCode(error: unknown): number {
  switch (errorCode(error)) {
    case 'invalid_argument':
      return 2
    case 'devbox_operation_blocked':
      return 3
    case 'auth_required':
    case 'bridge_denied':
    case 'bridge_scope_denied':
      return 5
    case 'operation_conflict':
      return 6
    case 'cancelled':
      return 130
    default:
      return 1
  }
}

export function formatDevboxStage(value: unknown, operationId: string, command: string): string {
  const lines = [`stage: ${command}`, `operationKey: ${operationId}`]
  const record = asRecord(value)
  if (['pair', 'status', 'disable', 'sync'].includes(command)) {
    lines.push(`profile: ${stringValue(record.profileId)}`)
    lines.push(`state: ${stringValue(record.state)}`)
    lines.push(`generationId: ${stringValue(record.generationId, 'none')}`)
    const sync = asRecord(record.sync)
    if (Object.keys(sync).length > 0) {
      lines.push(`sync: ${stringValue(sync.state)} (${stringValue(sync.capability)}; ${stringValue(sync.watchMode)} watch)`)
      lines.push(`  conflicts: ${stringValue(sync.conflictCount, '0')}; problems: ${syncProblemCount(sync)}`)
      if (sync.degradation !== undefined) {
        lines.push(`  degradation: ${stringValue(sync.degradation)}`)
      }
      const sessions = Array.isArray(sync.sessions) ? sync.sessions : []
      for (const item of sessions) {
        const session = asRecord(item)
        const identity = asRecord(session.session)
        const name = stringValue(identity.name, stringValue(identity.sessionId, 'session'))
        lines.push(`  session ${name}: ${stringValue(session.phase)}; conflicts ${stringValue(session.conflictCount, '0')}; problems ${stringValue(session.problemCount, '0')}`)
        if (typeof session.lastError === 'string' && session.lastError.length > 0) {
          lines.push(`    Last error: ${session.lastError}`)
        }
      }
    }
    const roaming = asRecord(record.gitRoaming)
    if (Object.keys(roaming).length > 0) {
      lines.push(`git roaming: ${stringValue(roaming.owner)} authority, ${stringValue(roaming.transition)} (${stringValue(roaming.repositories)} repositories)`)
      lines.push(`  topology: working-tree-only; local .git ${stringValue(roaming.localGit)}, remote .git ${stringValue(roaming.remoteGit)}`)
      lines.push(`  dirty: ${stringValue(roaming.dirtyRepositories, '0')}; unpublished: ${stringValue(roaming.unpublishedRepositories, '0')}; witnesses: ${stringValue(roaming.witnesses)}`)
      const warnings = Array.isArray(roaming.warnings) ? roaming.warnings : []
      if (warnings.length > 0) {
        lines.push(`  warnings: ${warnings.length}`)
        for (const warning of warnings.slice(0, 8)) {
          const item = asRecord(warning)
          lines.push(`    ${stringValue(item.repository, 'profile')}: ${stringValue(item.message)}`)
        }
      }
      lines.push('  private .git metadata; working-tree-only sync; fencing: cooperative')
    }
  } else if (command === 'handoff') {
    lines.push(`profile: ${stringValue(record.profileId)}`)
    lines.push(`owner: ${stringValue(record.owner)}`)
    lines.push(`target: ${stringValue(record.targetOwner)}`)
    lines.push(`transition: ${stringValue(record.transition)}`)
    lines.push(`elapsedMs: ${stringValue(record.elapsedMs)}`)
  } else if (command === 'run') {
    lines.push(`attached: ${String(record.attached === true)}`)
    lines.push(`jobId: ${stringValue(asRecord(record.job).id)}`)
    lines.push(`generationId: ${stringValue(record.generationId, 'unknown')}`)
  } else if (command === 'jobs status') {
    lines.push(`jobId: ${stringValue(record.id)}`)
    lines.push(`status: ${stringValue(record.status)}`)
  } else if (command === 'jobs log') {
    lines.push(`jobId: ${stringValue(record.jobId)}`)
    if (typeof record.text === 'string') {lines.push(record.text)}
  } else if (command === 'profile list') {
    lines.push(`default: ${stringValue(record.defaultProfile, 'none')}`)
    const profiles = Array.isArray(record.profiles) ? record.profiles : []
    for (const item of profiles) {
      const profile = asRecord(item)
      const marker = profile.id === record.defaultProfile ? '*' : ' '
      lines.push(`${marker} ${stringValue(profile.id)} — ${stringValue(profile.username)}@${stringValue(profile.host)}`)
      lines.push(`  local: ${stringValue(profile.localRoot)}`)
      lines.push(`  remote: ${stringValue(profile.remoteRoot)}`)
    }
  } else if (command === 'profile use') {
    lines.push(`default: ${stringValue(record.defaultProfile, 'none')}`)
  } else if (command.startsWith('profile env-file')) {
    lines.push(`profile: ${stringValue(record.profileId)}`)
    lines.push(`envFile: ${stringValue(record.envFile, 'none')}`)
  } else if (command === 'ports open') {
    lines.push(`localPort: ${stringValue(record.localPort)}`)
    lines.push(`remotePort: ${stringValue(record.remotePort)}`)
  } else if (command === 'shell ls') {
    lines.push(`profile: ${stringValue(record.profileId)}`)
    lines.push('ID  NAME  CREATED  ATTACHED  LAST-USED  COMMAND/TITLE')
    const sessions = Array.isArray(record.sessions) ? record.sessions : []
    for (const item of sessions) {
      const session = asRecord(item)
      const marker = session.mostRecent === true ? '*' : ' '
      const name = stringValue(session.name, '-')
      const commandTitle = [stringValue(session.currentCommand, 'unknown'), stringValue(session.currentTitle, '')]
        .filter((value) => value.length > 0)
        .join(' / ')
      lines.push(`${marker} ${stringValue(session.id)}  ${name}  ${formatShellTimestamp(session.created)}  ${session.attached === true ? 'yes' : 'no'}  ${formatShellTimestamp(session.lastUsed)}  ${commandTitle}`)
    }
  } else if (command === 'shell rm') {
    lines.push(`profile: ${stringValue(record.profileId)}`)
    lines.push(`session: ${stringValue(record.sessionName)}`)
    lines.push(`killed: ${String(record.killed === true)}`)
  } else if (command === 'shell rm --all') {
    lines.push(`profile: ${stringValue(record.profileId)}`)
    lines.push(`sessions: ${stringValue(record.count, '0')}`)
    lines.push(`killed: ${String(record.killed === true)}`)
  } else if (Object.keys(record).length === 0) {
    lines.push('completed: true')
  } else {
    for (const key of ['id', 'state', 'status', 'knownHostsFile']) {
      if (record[key] !== undefined) {lines.push(`${key}: ${stringValue(record[key])}`)}
    }
  }
  return lines.join('\n')
}

type ErrorDetails = { code: string; message: string; retryable: boolean; context?: unknown; blocked?: unknown }

function errorDetails(error: unknown): ErrorDetails {
  if (error instanceof DevboxBlockedError) {
    return { code: error.code, message: safeErrorMessage(error.message), retryable: false, blocked: DEVBOX_BLOCKED_OPERATIONS }
  }
  if (error instanceof CliArgumentError) {return { code: error.code, message: safeErrorMessage(error.message), retryable: false }}
  if (isDevboxError(error)) {return { code: error.code, message: safeErrorMessage(error.message), retryable: error.retryable, context: error.context }}
  if (error instanceof Error) {return { code: errorCode(error), message: safeErrorMessage(error.message), retryable: false }}
  return { code: 'unknown', message: safeErrorMessage(String(error)), retryable: false }
}

function safeErrorMessage(message: string): string {
  const redacted = redactStringValue(message, 16_384)
  const text = typeof redacted === 'string' ? redacted : '[REDACTED]'
  return text.replace(ERROR_ENV_VALUE, '$1=[redacted:env-value]')
}

function errorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : 'unknown'
}

function isDevboxError(error: unknown): error is DevboxError {
  return typeof error === 'object' && error !== null && 'code' in error && 'message' in error && 'retryable' in error
}

function sanitizeResult(command: string, value: unknown): unknown {
  if (command === 'jobs log' && isRecord(value)) {
    const { text: _text, ...rest } = value
    return { ...rest, textAvailable: typeof _text === 'string' }
  }
  return sanitize(value)
}

function sanitize(value: unknown, key?: string): unknown {
  if (key && SECRET_KEY.test(key) && !PUBLIC_STATUS_KEYS.has(key)) {return '[REDACTED]'}
  if (Array.isArray(value)) {return value.map((item) => sanitize(item))}
  if (isRecord(value)) {return Object.fromEntries(Object.keys(value).sort().map((name) => [name, sanitize(value[name], name)]))}
  return value
}

function sortObject(value: unknown): unknown {
  if (Array.isArray(value)) {return value.map(sortObject)}
  if (!isRecord(value)) {return value}
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortObject(value[key])]))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

function syncProblemCount(sync: Record<string, unknown>): string {
  const sessions = Array.isArray(sync.sessions) ? sync.sessions : []
  const total = sessions.reduce((sum, item) => {
    const session = asRecord(item)
    return sum + (typeof session.problemCount === 'number' ? session.problemCount : 0)
  }, 0)
  return String(total)
}

function stringValue(value: unknown, fallback = 'unknown'): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : fallback
}

function formatShellTimestamp(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {return '-'}
  return new Date(value * 1000).toISOString()
}

function formatShape(value: Record<string, string | boolean>): string {
  return `{ ${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${key}: ${item}`).join(', ')} }`
}
