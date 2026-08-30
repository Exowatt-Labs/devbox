import { afterEach, describe, expect, it, vi } from 'vitest'
import { main, scheduleExitGuard } from './index'

afterEach(() => {
  vi.restoreAllMocks()
  delete process.env.DEVBOX_PROFILES
  delete process.env.DEVBOX_PROFILE
  process.exitCode = undefined
  vi.useRealTimers()
})

describe('standalone CLI entry', () => {
  it('checks the feature gate before constructing the service', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const makeService = vi.fn(() => { throw new Error('must not construct') })
    await main(['status', '--profile', 'p1'], '/tmp', makeService)
    expect(makeService).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(2)
    expect(error.mock.calls[0]?.[0]).toContain('DEVBOX_PROFILES')
  })

  it('exposes a short unref exit guard seam for CLI teardown', () => {
    vi.useFakeTimers()
    const exit = vi.fn(() => undefined as never)
    scheduleExitGuard(7, exit)
    vi.advanceTimersByTime(249)
    expect(exit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(exit).toHaveBeenCalledWith(7)
  })

  it('allows help and version while the gate is off', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    await main(['--help'])
    await main(['--version'])
    expect(output.mock.calls.map(([line]) => String(line)).join('\n')).toContain('Devbox standalone CLI')
    expect(stdout.mock.calls.map(([line]) => String(line)).join('\n')).toContain('devbox 0.1.4')
  })
})
