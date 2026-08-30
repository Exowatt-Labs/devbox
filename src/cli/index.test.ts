import { afterEach, describe, expect, it, vi } from 'vitest'
import { main, scheduleExitGuard } from './index'

afterEach(() => {
  vi.restoreAllMocks()
  delete process.env.DEVBOX_PROFILE
  process.exitCode = undefined
  vi.useRealTimers()
})

describe('standalone CLI entry', () => {
  it('exposes a short unref exit guard seam for CLI teardown', () => {
    vi.useFakeTimers()
    const exit = vi.fn(() => undefined as never)
    scheduleExitGuard(7, exit)
    vi.advanceTimersByTime(249)
    expect(exit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(exit).toHaveBeenCalledWith(7)
  })

  it('allows help and version with an empty environment', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    await main(['--help'])
    await main(['--version'])
    expect(output.mock.calls.map(([line]) => String(line)).join('\n')).toContain('Devbox standalone CLI')
    expect(stdout.mock.calls.map(([line]) => String(line)).join('\n')).toContain('devbox 0.1.7')
  })

  it('prints usage and the command list for an unknown command', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const makeService = vi.fn(() => { throw new Error('must not construct') })
    await main(['wat'], '/tmp', makeService)
    const output = error.mock.calls.flat().map(String).join('\n')
    expect(makeService).not.toHaveBeenCalled()
    expect(output).toContain('Unknown command: wat')
    expect(output).toContain('Usage: devbox <command> [flags]')
    expect(output).toContain('devbox status')
    expect(process.exitCode).toBe(2)
  })
})
