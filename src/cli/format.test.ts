import { afterEach, describe, expect, it, vi } from 'vitest'
import { stripAnsi, visibleWidth } from './presentation'
import { devboxExitCode, formatDevboxError, formatDevboxStage, printDevboxError, printDevboxResult } from './format'
import { DEVBOX_BLOCKED_OPERATIONS, DevboxBlockedError } from './operations'

const plain = {
  color: 'never' as const,
  env: { LANG: 'C', TERM: 'dumb' },
  isTTY: false,
  unicode: false
}

afterEach(() => vi.restoreAllMocks())

describe('Devbox CLI format', () => {
  it('emits deterministic JSON envelopes and redacts secret-shaped fields', () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const value = { profileId: 'p1', sync: { authToken: 'secret', state: 'ready' } }
    printDevboxResult('status', 'status', value, 'key', true, () => 'human')
    const first = output.mock.calls[0]?.[0] as string
    output.mockClear()
    printDevboxResult('status', 'status', value, 'key', true, () => 'human')
    expect(output.mock.calls[0]?.[0]).toBe(first)
    expect(first).toContain('"schemaVersion": 1')
    expect(first).toContain('[REDACTED]')
    expect(first).not.toContain('secret')
  })

  it('omits job log text from JSON while preserving availability', () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    printDevboxResult('jobs log', 'jobs.log', { jobId: 'j1', text: 'TOKEN=hidden' }, 'key', true, () => 'human')
    const json = output.mock.calls[0]?.[0] as string
    expect(json).toContain('"textAvailable": true')
    expect(json).not.toContain('TOKEN=hidden')
  })

  it('keeps the lifecycle hierarchy truthful for degraded status', () => {
    const output = formatDevboxStage({
      profileId: 'p1',
      state: 'degraded',
      generationId: 'g1',
      sync: {
        state: 'degraded',
        capability: 'two-way-safe',
        watchMode: 'Native',
        conflictCount: 2,
        degradation: 'mutagen-error',
        sessions: [{
          session: { name: 'working' },
          phase: 'watching-native',
          conflictCount: 2,
          problemCount: 1,
          lastError: 'beta scan error: remote error: exceeded allowed entry count'
        }]
      }
    }, 'status-key', 'status', plain)
    expect(output).toContain('Devbox profile status')
    expect(output).toContain('[warn] sync: degraded')
    expect(output).toContain('conflicts: 2')
    expect(output).toContain('problems: 1')
    expect(output).toContain('Last error: beta scan error: remote error: exceeded allowed entry count')
    expect(output).toContain('operationKey: status-key')
    expect(output.trimEnd().endsWith('operationKey: status-key')).toBe(true)
  })

  it('renders lifecycle commands with semantic completion and aligned profile fields', () => {
    const output = formatDevboxStage({ profileId: 'p1', state: 'ready', generationId: 'g7' }, 'pair-key', 'pair', plain)
    expect(output).toContain('[ok] Pair · ready')
    expect(output).toContain('profile: p1')
    expect(output).toContain('generationId: g7')
    expect(output).toContain('operationKey: pair-key')
  })

  it('renders profile lists as adaptive tables and names an empty collection', () => {
    const profiles = {
      defaultProfile: 'work',
      profiles: [
        { id: 'work', displayName: 'Workstation', username: 'felipe', host: 'work.example', localRoot: '/local/work', remoteRoot: '/remote/work' },
        { id: 'lab', displayName: 'Lab', username: 'dev', host: 'lab.example', localRoot: '/local/lab', remoteRoot: '/remote/lab' }
      ]
    }
    const wide = formatDevboxStage(profiles, 'profiles-key', 'profile list', { ...plain, width: 120 })
    expect(wide).toContain('Profiles')
    expect(wide).toContain('* work')
    expect(wide).toContain('REMOTE ROOT')
    expect(wide.split('\n').filter((line) => line.includes('|')).every((line) => visibleWidth(line) <= 120)).toBe(true)

    const empty = formatDevboxStage({ defaultProfile: null, profiles: [] }, 'empty-key', 'profile list', plain)
    expect(empty).toContain('[-]')
    expect(empty).toContain('No profiles configured.')
    expect(empty).toContain('operationKey: empty-key')
  })

  it('keeps shell tables readable at wide and narrow widths with compact UTC timestamps', () => {
    const value = {
      profileId: 'p1',
      mostRecentId: 2,
      sessions: [
        { id: 1, name: 'agents', created: 1_735_725_600, attached: false, lastUsed: 1_735_725_660, currentCommand: 'node', currentTitle: 'long running agent title', mostRecent: false },
        { id: 2, created: 1_735_725_700, attached: true, lastUsed: 1_735_725_760, currentCommand: 'bash', currentTitle: '', mostRecent: true }
      ]
    }
    const wide = formatDevboxStage(value, 'shell-wide', 'shell ls', { ...plain, width: 120 })
    expect(wide).toContain('COMMAND/TITLE')
    expect(wide).toContain('2025-01-01 10:00Z')
    expect(wide).toContain('* 2')
    expect(wide.split('\n').filter((line) => line.includes('|')).every((line) => visibleWidth(line) <= 120)).toBe(true)

    const narrow = formatDevboxStage(value, 'shell-narrow', 'shell ls', { ...plain, width: 34 })
    expect(narrow).toContain('ID')
    expect(narrow).toContain('CREATED')
    expect(narrow).not.toContain('COMMAND/TITLE')
    expect(narrow.split('\n').filter((line) => line.includes('|')).every((line) => visibleWidth(line) <= 34)).toBe(true)

    const empty = formatDevboxStage({ profileId: 'p1', mostRecentId: null, sessions: [] }, 'shell-empty', 'shell ls', plain)
    expect(empty).toContain('No shell sessions.')
  })

  it('renders settings, ignore rules, and generic results without changing their values', () => {
    const settings = formatDevboxStage({ profileId: 'p1', envFile: null }, 'env-key', 'profile env-file show', plain)
    expect(settings).toContain('Credential env-file')
    expect(settings).toContain('path: none')
    expect(settings).toContain('operationKey: env-key')

    const ignore = formatDevboxStage({
      profileId: 'p1',
      action: 'add',
      requiresRePair: true,
      patterns: [{ pattern: '.env', rootClass: 'portable-working' }],
      message: 'Apply on the next session.'
    }, 'ignore-key', 'profile ignore add', plain)
    expect(ignore).toContain('[warn] Ignore rules updated; re-pair required')
    expect(ignore).toContain('PATTERN')
    expect(ignore).toContain('.env')
    expect(ignore).toContain('Apply on the next session.')

    const generic = formatDevboxStage({ id: 'x1', state: 'ready', status: 'ok', knownHostsFile: '/tmp/known_hosts' }, 'generic-key', 'git', plain)
    expect(generic).toContain('id: x1')
    expect(generic).toContain('knownHostsFile: /tmp/known_hosts')
    expect(generic).toContain('operationKey: generic-key')
  })

  it('renders human errors as a hierarchy and preserves redaction and exit mappings', () => {
    const error = new Error('remote failure SMOKE_TOKEN=synthetic-credential-value-7f2a')
    const output = formatDevboxError(error, plain)
    expect(output).toContain('Devbox error')
    expect(output).toContain('[error] remote failure SMOKE_TOKEN=[redacted:env-value]')
    expect(output).toContain('code: unknown')
    expect(output).not.toContain('synthetic-credential-value-7f2a')
    expect(devboxExitCode({ code: 'operation_conflict' })).toBe(6)
    expect(devboxExitCode({ code: 'cancelled' })).toBe(130)
  })

  it('uses semantic ANSI color only when requested and keeps JSON ANSI-free', () => {
    const error = new Error('nope')
    const noColor = formatDevboxError(error, { ...plain, color: 'never' })
    const color = formatDevboxError(error, { ...plain, color: 'always', isTTY: true })
    expect(noColor).not.toContain('\u001b[')
    expect(color).toContain('\u001b[')
    expect(stripAnsi(color)).toContain('Devbox error')

    const output = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    printDevboxResult('status', 'status', { state: 'ready' }, 'json-key', true, () => 'unused', { ...plain, color: 'always' })
    printDevboxError('status', error, true, { ...plain, color: 'always' })
    const json = output.mock.calls.flat().map(String).join('\n')
    expect(json).not.toContain('\u001b[')
    expect(json).toContain('"ok": true')
    expect(json).toContain('"ok": false')
  })

  it('reports blocked operation contracts while retaining the blocked exit code', () => {
    const error = new DevboxBlockedError(DEVBOX_BLOCKED_OPERATIONS[0]!)
    const output = formatDevboxError(error, plain)
    expect(output).toContain('devbox:doctor')
    expect(output).toContain('DevboxIpcResult')
    expect(output).toContain('Blocked runtime operations required')
    expect(devboxExitCode(error)).toBe(3)
    const jsonOutput = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    printDevboxError('doctor', error, true)
    expect(jsonOutput.mock.calls[0]?.[0]).toContain('"ok": false')
  })
})
