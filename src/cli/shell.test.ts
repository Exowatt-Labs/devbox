import { describe, expect, it, vi } from 'vitest'
import type { DevboxSshRunner } from '../shared/ssh-runner-types'
import {
  assertDevboxShellSessionName,
  buildDevboxShellAttachCommand,
  buildDevboxShellKillCommand,
  buildDevboxShellListCommand,
  buildDevboxShellSessionName,
  DEVBOX_SHELL_INSTALL_COMMAND,
  ensureDevboxTmux,
  listDevboxShellSessions,
  sanitizeDevboxShellComponent
} from './shell'

function runnerFor(
  implementation: (command: string) => Promise<string>
): { runner: DevboxSshRunner; calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    runner: {
      command: vi.fn(async (command: string) => {
        calls.push(command)
        return implementation(command)
      }),
      script: vi.fn(async () => '')
    }
  }
}

describe('devbox shell session names and remote argv', () => {
  it('sanitizes profile/name components while retaining the owned prefix', () => {
    expect(sanitizeDevboxShellComponent(' worker / one ')).toBe('worker-one')
    expect(buildDevboxShellSessionName('roam', ' worker / one ')).toBe('devbox-roam-worker-one')
    expect(buildDevboxShellAttachCommand('roam', 'main', '/home/felipe/roam')).toBe(
      "tmux new-session -A -s 'devbox-roam-main' -c '/home/felipe/roam'"
    )
    expect(buildDevboxShellListCommand()).toContain("tmux list-sessions -F '#{session_name}\t")
    expect(buildDevboxShellKillCommand('roam', 'main')).toBe(
      "tmux kill-session -t 'devbox-roam-main'"
    )
  })

  it('refuses foreign or malformed names on kill/list ownership checks', () => {
    expect(() => assertDevboxShellSessionName('roam', 'other-main')).toThrow('outside the Devbox prefix')
    expect(() => assertDevboxShellSessionName('roam', 'devbox-roam-foo/bar')).toThrow(
      'outside the Devbox naming policy'
    )
  })
})

describe('devbox shell tmux prerequisite', () => {
  it('installs tmux through non-interactive sudo when it is missing', async () => {
    let checked = false
    const output: string[] = []
    const { runner, calls } = runnerFor(async (command) => {
      if (command === 'command -v tmux') {
        if (!checked) {
          checked = true
          throw new Error('not found')
        }
        return '/usr/bin/tmux\n'
      }
      return ''
    })
    await ensureDevboxTmux(runner, (line) => output.push(line))
    expect(calls).toEqual(['command -v tmux', 'sudo -n true', DEVBOX_SHELL_INSTALL_COMMAND, 'command -v tmux'])
    expect(output[0]).toContain(DEVBOX_SHELL_INSTALL_COMMAND)
  })

  it('returns exact remediation when passwordless sudo is unavailable', async () => {
    const { runner } = runnerFor(async (command) => {
      if (command === 'command -v tmux' || command === 'sudo -n true') {
        throw new Error('missing')
      }
      return ''
    })
    await expect(ensureDevboxTmux(runner)).rejects.toThrow(
      `Install it with: ${DEVBOX_SHELL_INSTALL_COMMAND}`
    )
  })

  it('lists only profile-owned sessions with stable parsed fields', async () => {
    const { runner } = runnerFor(async (command) => {
      if (command === 'command -v tmux') {return '/usr/bin/tmux\n'}
      return [
        'devbox-roam-main\t1710000000\t1\tbash',
        'devbox-roam-worker\t1710000001\t0\tphi',
        'devbox-other-main\t1710000002\t0\tzsh',
        ''
      ].join('\n')
    })
    await expect(listDevboxShellSessions('roam', runner)).resolves.toEqual({
      profileId: 'roam',
      sessions: [
        { name: 'devbox-roam-main', created: 1710000000, attached: true, currentCommand: 'bash' },
        { name: 'devbox-roam-worker', created: 1710000001, attached: false, currentCommand: 'phi' }
      ]
    })
  })
})
