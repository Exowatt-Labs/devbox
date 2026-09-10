import { describe, expect, it } from 'vitest'
import {
  planDevboxShellReconnectAll,
  runDevboxShellReconnectAll
} from './shell-reconnect-all'
import type { DevboxShellSession } from './shell-sessions'
import type { ForcaCommandResult, ForcaCommandRunner } from './forca-terminals'

type Call = {
  binary: string
  argv: readonly string[]
  options?: { cwd?: string; timeoutMs?: number }
}

function session(id: number, attached: boolean, name?: string, lastUsed = id): DevboxShellSession {
  return {
    id,
    ...(name === undefined ? {} : { name }),
    sessionName: `devbox-roam-${id}${name === undefined ? '' : `-${name}`}`,
    created: id,
    attached,
    lastUsed,
    currentCommand: '',
    currentTitle: '',
    mostRecent: id === 1
  }
}

function response(stdout: string, exitCode = 0, stderr = ''): ForcaCommandResult {
  return { stdout, stderr, exitCode }
}

describe('shell reconnect-all planning', () => {
  it('selects here, Forca, and attached rows in id order', () => {
    const rows = planDevboxShellReconnectAll([
      session(4, false),
      session(1, true, 'main'),
      session(2, false, 'agents')
    ], 'devbox-roam-4', 'db', 'roam')
    expect(rows).toEqual([
      { id: 1, name: 'main', sessionName: 'devbox-roam-1-main', action: 'skip-attached', command: 'db shell 1 --profile roam' },
      { id: 2, name: 'agents', sessionName: 'devbox-roam-2-agents', action: 'forca', command: 'db shell 2 --profile roam' },
      { id: 4, sessionName: 'devbox-roam-4', action: 'here', command: 'db shell 4 --profile roam' }
    ])
  })
})

describe('shell reconnect-all execution', () => {
  it('lists every unattached command when Forca is missing', async () => {
    await expect(runDevboxShellReconnectAll({
      profileId: 'roam',
      sessions: [session(1, false), session(2, false)],
      hereSessionName: 'devbox-roam-1',
      cwd: '/repo',
      dryRun: false,
      env: { PATH: '' },
      forcaBinary: '',
      devboxCommand: 'db'
    })).rejects.toThrow(
      "Forca CLI (forca) not found on PATH. Reconnect manually:\n  db shell 1 --profile roam\n  db shell 2 --profile roam"
    )
  })

  it('stops before worktree lookup when the runtime probe fails', async () => {
    const calls: Call[] = []
    const run: ForcaCommandRunner = async (binary, argv, options) => {
      calls.push({ binary, argv: [...argv], options })
      return response('{"ok":true,"result":{"app":{"running":true},"runtime":{"reachable":false}}}')
    }
    await expect(runDevboxShellReconnectAll({
      profileId: 'roam',
      sessions: [session(2, false)],
      cwd: '/repo',
      dryRun: false,
      env: {},
      forcaBinary: 'forca',
      run
    })).rejects.toThrow('Forca runtime is not reachable (runtime unreachable). Reconnect manually:')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.argv).toEqual(['status', '--json'])
  })

  it('creates terminals sequentially and records launched and failed rows', async () => {
    const calls: Call[] = []
    const run: ForcaCommandRunner = async (binary, argv, options) => {
      calls.push({ binary, argv: [...argv], options })
      if (argv[0] === 'status') {
        return response('{"ok":true,"result":{"app":{"running":true},"runtime":{"reachable":true}}}')
      }
      if (argv[0] === 'worktree') {
        return response('{"ok":true,"result":{"worktree":{"path":"/repo"}}}')
      }
      if (argv[0] === 'terminal' && argv.includes('db shell 1 --profile roam')) {
        return response('{"ok":true,"result":{"terminal":{"handle":"term_1"}}}')
      }
      return response('{"ok":false,"error":{"message":"tab failed"}}')
    }
    const output = await runDevboxShellReconnectAll({
      profileId: 'roam',
      sessions: [session(4, false), session(3, false), session(1, false), session(2, true)],
      hereSessionName: 'devbox-roam-4',
      cwd: '/repo',
      dryRun: false,
      env: {},
      forcaBinary: 'forca',
      devboxCommand: 'db',
      run
    })
    expect(output.worktreeSelector).toBe('path:/repo')
    expect(output.here).toEqual({ id: 4, sessionName: 'devbox-roam-4' })
    expect(output.rows).toEqual([
      { id: 1, sessionName: 'devbox-roam-1', action: 'forca', command: 'db shell 1 --profile roam', status: 'launched', handle: 'term_1' },
      { id: 2, sessionName: 'devbox-roam-2', action: 'skip-attached', command: 'db shell 2 --profile roam', status: 'planned' },
      { id: 3, sessionName: 'devbox-roam-3', action: 'forca', command: 'db shell 3 --profile roam', status: 'failed', error: 'tab failed' },
      { id: 4, sessionName: 'devbox-roam-4', action: 'here', command: 'db shell 4 --profile roam', status: 'planned' }
    ])
    expect(calls.slice(2).map((call) => call.argv[0] === 'terminal' ? call.argv[call.argv.indexOf('--command') + 1] : call.argv[0]))
      .toEqual(['db shell 1 --profile roam', 'db shell 3 --profile roam'])
  })

  it('leaves every row planned and never calls the runner in dry-run mode', async () => {
    const run: ForcaCommandRunner = async () => { throw new Error('runner must not be called') }
    const output = await runDevboxShellReconnectAll({
      profileId: 'roam',
      sessions: [session(2, false), session(1, true)],
      cwd: '/repo',
      dryRun: true,
      env: {},
      forcaBinary: 'forca',
      run
    })
    expect(output.worktreeSelector).toBeUndefined()
    expect(output.rows.every((row) => row.status === 'planned')).toBe(true)
  })

  it('does not resolve or touch Forca when there is nothing to launch', async () => {
    let calls = 0
    const run: ForcaCommandRunner = async () => {
      calls += 1
      return response('')
    }
    const output = await runDevboxShellReconnectAll({
      profileId: 'roam',
      sessions: [session(1, true)],
      cwd: '/repo',
      dryRun: false,
      env: {},
      run
    })
    expect(calls).toBe(0)
    expect(output.rows[0]?.status).toBe('planned')
  })
})
