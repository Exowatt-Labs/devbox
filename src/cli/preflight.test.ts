import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEVBOX_HANDLERS, type HandlerContext } from './handlers'
import type { DevboxServiceLike } from './operations'

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = undefined
})

describe('preflight CLI', () => {
  it('prints blockers and exits one when the service reports blocked', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const service = {
      preflight: vi.fn(async () => ({
        status: 'blocked',
        blockedReason: 'ssh-unreachable',
        blockers: [{ id: 'ssh-reachability', remediation: 'Reconnect and retry.' }]
      }))
    } as unknown as DevboxServiceLike
    const context: HandlerContext = {
      flags: new Map([['profile', 'p1']]),
      service,
      cwd: '/tmp',
      json: false
    }
    await DEVBOX_HANDLERS.preflight(context)
    expect(output.mock.calls.join('\n')).toContain('ssh-reachability')
    expect(process.exitCode).toBe(1)
  })
})
