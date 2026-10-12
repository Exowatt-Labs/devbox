import { describe, expect, it, vi } from 'vitest'
import { DEVBOXES_CLI, HOME, PROFILES, REAL_SESSIONS } from './__fixtures__/sync-now-fixture'
import type { ServiceExec } from './mutagen-service'
import { profileSshEndpoint } from './profile-ssh'
import { planSyncNow, type SyncNowTarget } from './sync-now-plan'
import { createSyncReach, devboxesCliOf, devboxesState, SYNC_DIRECT_BUDGET, SYNC_PROXIED_BUDGET, SYNC_WAKE_BUDGET, type SyncProbe } from './sync-now-reach'
import { parseSyncSessions } from './sync-now-session'

const targets = planSyncNow({
  sessions: parseSyncSessions(JSON.stringify(REAL_SESSIONS)),
  profiles: PROFILES,
  home: HOME,
  selection: {},
  endpointFor: (profile) => profileSshEndpoint(profile),
  isLocal: () => false
})
const byName = (name: string): SyncNowTarget => targets.find((target) => target.machine.name === name)!
const labelOnly: SyncNowTarget = { ...byName('aws'), proxyCommand: undefined, endpoint: { host: 'devbox', port: 22, username: 'farce' } }

function setup(state: string | 'fail', sshConfigProxy = 'none') {
  const calls: string[] = []
  const exec: ServiceExec = async (command, args) => {
    calls.push([command, ...args].join(' '))
    if (command === 'ssh') {return { exitCode: 0, stdout: `user farce\nproxycommand ${sshConfigProxy}\n`, stderr: '' }}
    return state === 'fail'
      ? { exitCode: 1, stdout: '', stderr: 'devbox: not logged in\nrun devbox key' }
      : { exitCode: 0, stdout: `state: ${state}\nip: 1.2.3.4\n`, stderr: '' }
  }
  const probe = vi.fn<SyncProbe>(async () => undefined)
  const waking: string[] = []
  const options = (wake = false) => ({ wake, signal: new AbortController().signal, onWaking: (detail: string) => waking.push(detail) })
  return { calls, probe, waking, options, reach: createSyncReach({ exec, home: HOME, probe }) }
}

describe('db sync reachability', () => {
  it('recognises the AWS devboxes ProxyCommand only', () => {
    expect(devboxesCliOf(`${DEVBOXES_CLI} proxy`, HOME)).toBe(DEVBOXES_CLI)
    expect(devboxesCliOf('$HOME/.local/bin/devbox proxy', HOME)).toBe(DEVBOXES_CLI)
    expect(devboxesCliOf('~/.local/bin/devbox proxy', HOME)).toBe(DEVBOXES_CLI)
    expect(devboxesCliOf('devbox proxy', HOME)).toBe('devbox')
    expect(devboxesCliOf('/usr/bin/nc %h %p', HOME)).toBeUndefined()
    expect(devboxesCliOf(`${DEVBOXES_CLI} status`, HOME)).toBeUndefined()
  })

  it('probes a direct host with the tight budget (after checking ssh config for a proxy)', async () => {
    const { reach, probe, options, calls } = setup('running')
    expect(await reach(byName('macmini'), options())).toEqual({ ok: true })
    expect(probe.mock.calls[0]![1]).toEqual(SYNC_DIRECT_BUDGET)
    expect(calls).toEqual(['ssh -G -p 22 felipearce@100.112.175.26'])
  })

  it('probes a running AWS devbox with the proxied budget', async () => {
    const { reach, probe, options, calls } = setup('running')
    expect(await reach(byName('aws'), options())).toEqual({ ok: true })
    expect(calls).toEqual([`${DEVBOXES_CLI} status`])
    expect(probe.mock.calls[0]![1]).toEqual(SYNC_PROXIED_BUDGET)
  })

  it('skips a stopped AWS devbox without probing unless --wake', async () => {
    const { reach, probe, options, waking } = setup('stopped')
    expect(await reach(byName('aws'), options())).toEqual({ ok: false, reason: 'stopped', detail: 'stopped (db sync --wake starts it)' })
    expect(probe).not.toHaveBeenCalled()
    expect(await reach(byName('aws'), options(true))).toEqual({ ok: true })
    expect(waking).toEqual(['starting the stopped box'])
    expect(probe.mock.calls[0]![1]).toEqual(SYNC_WAKE_BUDGET)
  })

  it('never probes when devbox status cannot tell whether the box runs', async () => {
    const { reach, probe, options } = setup('fail')
    const result = await reach(byName('aws'), options())
    expect(result).toMatchObject({ ok: false, reason: 'unreachable' })
    expect(result.ok ? '' : result.detail).toBe('devbox status failed (devbox: not logged in); not probing so a stopped box is not woken (db sync --wake)')
    expect(probe).not.toHaveBeenCalled()
  })

  it('gates a label-only machine whose ~/.ssh/config routes through `devbox proxy`', async () => {
    const { reach, probe, options, calls } = setup('stopped', `${DEVBOXES_CLI} proxy`)
    expect(await reach(labelOnly, options())).toMatchObject({ ok: false, reason: 'stopped' })
    expect(calls).toEqual(['ssh -G -p 22 farce@devbox', `${DEVBOXES_CLI} status`])
    expect(probe).not.toHaveBeenCalled()
  })

  it('reports a failed probe as unreachable with its one-line reason', async () => {
    const { options } = setup('running')
    const reach = createSyncReach({ exec: async () => ({ exitCode: 0, stdout: '', stderr: '' }), home: HOME, probe: async () => { throw new Error('no answer within 6.0 s\nmore') } })
    expect(await reach(byName('exodell'), options())).toEqual({ ok: false, reason: 'unreachable', detail: 'no answer within 6.0 s' })
  })

  it('parses `devbox status` output', async () => {
    const exec: ServiceExec = async () => ({ exitCode: 0, stdout: 'state: pending\n', stderr: '' })
    expect(await devboxesState(exec, DEVBOXES_CLI)).toEqual({ state: 'pending', detail: 'state: pending' })
  })
})
