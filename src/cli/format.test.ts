import { afterEach, describe, expect, it, vi } from 'vitest'
import { devboxExitCode, formatDevboxError, formatDevboxStage, printDevboxError, printDevboxResult } from './format'
import { DEVBOX_BLOCKED_OPERATIONS, DevboxBlockedError } from './operations'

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

  it('redacts credential values planted in an error path before human or JSON output', () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const error = new Error('remote failure SMOKE_TOKEN=synthetic-credential-value-7f2a')
    printDevboxError('run', error, true)
    const json = String(output.mock.calls[0]?.[0])
    expect(json).not.toContain('synthetic-credential-value-7f2a')
    expect(json).toContain('[redacted:env-value]')
  })

  it('prints truthful degraded sync errors and per-session problem counts', () => {
    const output = formatDevboxStage({
      profileId: 'p1',
      state: 'degraded',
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
    }, 'status-key', 'status')
    expect(output).toContain('sync: degraded')
    expect(output).toContain('conflicts: 2; problems: 1')
    expect(output).toContain('Last error: beta scan error: remote error: exceeded allowed entry count')
  })

  it('reports blocked operation contracts and exit code three', () => {
    const error = new DevboxBlockedError(DEVBOX_BLOCKED_OPERATIONS[0]!)
    expect(formatDevboxError(error)).toContain('devbox:doctor')
    expect(formatDevboxError(error)).toContain('DevboxIpcResult')
    expect(devboxExitCode(error)).toBe(3)
    const output = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    printDevboxError('doctor', error, true)
    expect(output.mock.calls[0]?.[0]).toContain('"ok": false')
  })
})
