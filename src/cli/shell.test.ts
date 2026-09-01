import { execFileSync } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import type { DevboxSshRunner } from '../shared/ssh-runner-types'
import {
  allocateDevboxShellId,
  assertDevboxShellSessionName,
  buildDevboxShellAttachCommand,
  buildDevboxShellCredentialPrepareScript,
  buildDevboxShellKillCommand,
  buildDevboxShellListCommand,
  buildDevboxShellSessionName,
  DEVBOX_SHELL_INSTALL_COMMAND,
  ensureDevboxTmux,
  ensureDevboxShellDirectory,
  listDevboxShellSessions,
  parseDevboxShellSessionLine,
  parseDevboxShellSessionName,
  sanitizeDevboxShellComponent,
  selectMostRecentDevboxShellSession,
  resolveDevboxShellCwd,
  killDevboxShell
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
  it('encodes ids and sanitized friendly names, then round-trips them strictly', () => {
    expect(sanitizeDevboxShellComponent(' worker / one ')).toBe('worker-one')
    const sessionName = buildDevboxShellSessionName('roam', 3, ' worker / one ')
    expect(sessionName).toBe('devbox-roam-3-worker-one')
    expect(parseDevboxShellSessionName('roam', sessionName)).toEqual({
      id: 3,
      name: 'worker-one',
      sessionName
    })
    const attach = buildDevboxShellAttachCommand(sessionName, '/home/felipe/roam')
    expect(attach).toContain('tmux new-session -d -s "$session" -c "$cwd"')
    expect(attach).toContain('tmux set-option -g extended-keys on')
    expect(attach).toContain('tmux set-option -s extended-keys on')
    expect(attach).toContain('tmux set-option -g mouse on')
    expect(attach).toContain('tmux set-option -g history-limit 100000')
    expect(attach.indexOf('tmux set-option -g history-limit 100000')).toBeLessThan(attach.indexOf('tmux new-session'))
    expect(() => execFileSync('bash', ['-n', '-c', attach])).not.toThrow()
    const credentialCommand = buildDevboxShellAttachCommand(sessionName, '/home/felipe/roam', 'roam')
    expect(credentialCommand).toContain("set -a; . /dev/shm/devbox-roam.env 2>/dev/null; set +a; exec $SHELL")
    expect(credentialCommand).not.toContain('synthetic-credential-value')
    const prepare = buildDevboxShellCredentialPrepareScript('roam', sessionName, '/home/felipe/roam')
    expect(prepare).toContain('set-environment -t')
    // Why: `tmux -C` with no attach target mints a session per invocation; the
    // credential prepare path must never reintroduce it (leaked 293 orphans).
    expect(prepare).not.toContain('tmux -C')
    expect(prepare).toContain('tmux set-option -g extended-keys on')
    expect(prepare).toContain('tmux set-option -g mouse on')
    expect(prepare).toContain('tmux set-option -g history-limit 100000')
    expect(prepare.indexOf('tmux set-option -g history-limit 100000')).toBeLessThan(prepare.indexOf('tmux new-session'))
    expect(buildDevboxShellListCommand()).toContain("tmux list-sessions -F '#{session_name}\t")
    expect(buildDevboxShellKillCommand(sessionName)).toBe(
      "tmux kill-session -t 'devbox-roam-3-worker-one'"
    )
  })

  it('resolves cwd in override, profile, then root order and validates absolute paths', () => {
    expect(resolveDevboxShellCwd('/remote/root', '/profile/default', '/one-off')).toBe('/one-off')
    expect(resolveDevboxShellCwd('/remote/root', '/profile/default')).toBe('/profile/default')
    expect(resolveDevboxShellCwd('/remote/root')).toBe('/remote/root')
    expect(() => resolveDevboxShellCwd('/remote/root', 'relative')).toThrow('absolute remote path')
  })

  it('refuses foreign or malformed names on ownership checks', () => {
    expect(() => assertDevboxShellSessionName('roam', 'other-main')).toThrow('outside the Devbox prefix')
    expect(() => assertDevboxShellSessionName('roam', 'devbox-roam-foo/bar')).toThrow(
      'outside the Devbox naming policy'
    )
    expect(parseDevboxShellSessionName('roam', 'devbox-roam-1-')).toBeUndefined()
    expect(parseDevboxShellSessionName('roam', 'devbox-other-1')).toBeUndefined()
  })

  it('allocates the lowest free positive id and reuses ids after removal', () => {
    expect(allocateDevboxShellId([{ id: 2 }, { id: 4 }])).toBe(1)
    expect(allocateDevboxShellId([{ id: 1 }, { id: 3 }, { id: 4 }])).toBe(2)
    expect(allocateDevboxShellId([])).toBe(1)
  })

  it('selects MRU from tmux activity, with creation and id tie breaks', () => {
    const sessions = [
      parseDevboxShellSessionLine('roam', 'devbox-roam-1\t1710000000\t0\t1710000010\tbash\tone')!,
      parseDevboxShellSessionLine('roam', 'devbox-roam-2-agents\t1710000001\t1\t1710000020\tpython\ttwo')!,
      parseDevboxShellSessionLine('roam', 'devbox-roam-3\t1710000002\t0\t1710000005\tzsh\tthree')!
    ]
    expect(selectMostRecentDevboxShellSession(sessions)?.id).toBe(2)
  })
})

describe('devbox shell tmux prerequisite and listing', () => {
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

  it('validates that a selected cwd exists remotely and is a directory', async () => {
    const { runner, calls } = runnerFor(async () => '')
    await ensureDevboxShellDirectory(runner, '/home/felipe')
    expect(calls).toEqual(["test -d '/home/felipe'"])
    const missing = runnerFor(async () => { throw new Error('missing') })
    await expect(ensureDevboxShellDirectory(missing.runner, '/missing')).rejects.toThrow('does not exist remotely')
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

  it('lists only profile-owned sessions with ids, names, activity, and pane metadata', async () => {
    const { runner } = runnerFor(async (command) => {
      if (command === 'command -v tmux') {return '/usr/bin/tmux\n'}
      return [
        'devbox-roam-1\t1710000000\t1\t1710000010\tbash\tmain',
        'devbox-roam-2-worker\t1710000001\t0\t1710000020\tphi\tworker',
        'devbox-other-9\t1710000002\t0\t1710000030\tzsh\tforeign',
        'devbox-roam-malformed\t1710000003\t0\t1710000040\tbad\tbad',
        ''
      ].join('\n')
    })
    await expect(listDevboxShellSessions('roam', runner)).resolves.toEqual({
      profileId: 'roam',
      mostRecentId: 2,
      sessions: [
        {
          id: 1,
          sessionName: 'devbox-roam-1',
          created: 1710000000,
          attached: true,
          lastUsed: 1710000010,
          currentCommand: 'bash',
          currentTitle: 'main',
          mostRecent: false
        },
        {
          id: 2,
          name: 'worker',
          sessionName: 'devbox-roam-2-worker',
          created: 1710000001,
          attached: false,
          lastUsed: 1710000020,
          currentCommand: 'phi',
          currentTitle: 'worker',
          mostRecent: true
        }
      ]
    })
  })

  it('lists existing sessions when an attach target is unknown', async () => {
    const { runner } = runnerFor(async (command) => {
      if (command === 'command -v tmux') {return '/usr/bin/tmux\n'}
      return 'devbox-roam-1\t1710000000\t0\t1710000001\tbash\tmain\n'
    })
    await expect(killDevboxShell('roam', 'missing', runner)).rejects.toThrow(
      "No Devbox shell session matches 'missing'. Existing sessions: 1"
    )
  })
})
