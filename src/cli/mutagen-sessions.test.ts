import { describe, expect, it } from 'vitest'
import { listMutagenSessionViews, parseMutagenSessionViews, type ListMutagenSessionViewsOptions } from './mutagen-sessions'
import type { ServiceExec } from './mutagen-service'

const hub = {
  host: '100.115.247.85',
  user: 'felipe',
  remoteRoot: '/home/felipe/exowatt',
  localRoot: '/Users/felipe/exowatt'
}

const endpoint = {
  protocol: 'local',
  host: null,
  user: null,
  port: null,
  path: '/Users/felipe/exowatt',
  connected: true
}

const ssh = {
  protocol: 'ssh',
  host: '100.115.247.85',
  user: 'felipe',
  port: null,
  path: '/home/felipe/exowatt',
  connected: true
}

function session(identifier: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    identifier,
    name: identifier,
    labels: { 'devbox-backend': 'mutagen', 'devbox-profile': 'portable' },
    status: 'watching',
    paused: false,
    successfulCycles: 7,
    alpha: endpoint,
    beta: ssh,
    conflicts: [],
    ...overrides
  }
}

describe('mutagen session discovery', () => {
  it('filters ownership, counts problems/conflicts, and verifies hub topology', () => {
    const input = JSON.stringify([
      session('good', {
        alpha: { ...endpoint, scanProblems: ['one'], transitionProblems: ['two'] },
        beta: { ...ssh, scanProblems: ['three'], transitionProblems: ['four'] },
        conflicts: [{ path: 'a' }]
      }),
      session('local-local', { beta: { ...endpoint, path: '/tmp/other' }, conflicts: [{ path: 'b' }, { path: 'c' }] }),
      { identifier: 'foreign', labels: { owner: 'someone-else' }, alpha: endpoint, beta: ssh },
      { identifier: 'missing-profile', labels: { 'devbox-backend': 'mutagen' }, alpha: endpoint, beta: ssh }
    ])

    const result = parseMutagenSessionViews(input, { profileId: 'portable', hub })

    expect(result).toHaveLength(2)
    expect(result[0]).toMatchObject({ identifier: 'good', topology: 'spoke-to-hub', problemCount: 4, conflictCount: 1 })
    expect(result[1]).toMatchObject({ identifier: 'local-local', topology: 'violation', conflictCount: 2 })
    expect(result[1]?.topologyDetail).toContain('local ↔ local')
  })

  it('passes the profile selector and daemon-safe environment to sync list', async () => {
    let observed: { command: string; args: readonly string[]; env?: NodeJS.ProcessEnv } | undefined
    const exec: ServiceExec = async (command, args, options) => {
      observed = { command, args, env: options?.env }
      return { exitCode: 0, stdout: JSON.stringify([session('good')]), stderr: '' }
    }
    const options: ListMutagenSessionViewsOptions = {
      binaryPath: '/tmp/mutagen',
      dataDirectory: '/tmp/state/mutagen',
      profileId: 'portable',
      env: { HOME: '/tmp/home', TMPDIR: '/tmp/tmp', PATH: '/usr/bin' },
      exec
    }

    const result = await listMutagenSessionViews(options)

    expect(result.available).toBe(true)
    expect(observed?.command).toBe('/tmp/mutagen')
    expect(observed?.args).toEqual(['sync', 'list', '--template', '{{json .}}', '--label-selector=devbox-profile=portable'])
    expect(observed?.env).toMatchObject({ HOME: '/tmp/home', TMPDIR: '/tmp/tmp', PATH: '/usr/bin', MUTAGEN_DATA_DIRECTORY: '/tmp/state/mutagen', MUTAGEN_DISABLE_AUTOSTART: '1' })
  })

  it('accepts the same local root as a spoke of two different hubs (multi-hub)', () => {
    const exowattHub = { host: '100.115.247.85', user: 'felipe', remoteRoot: '/home/felipe/exowatt', localRoot: '/Users/felipe/exowatt' }
    const macminiHub = { host: '100.112.175.26', user: 'felipearce', remoteRoot: '/Users/felipearce/exowatt', localRoot: '/Users/felipe/exowatt' }
    const sharedAlpha = { ...endpoint, path: '/Users/felipe/exowatt' }

    const exowattSessions = parseMutagenSessionViews(
      JSON.stringify([session('exowatt-session', { labels: { 'devbox-backend': 'mutagen', 'devbox-profile': 'exowatt' }, alpha: sharedAlpha, beta: { ...ssh, host: exowattHub.host, user: exowattHub.user, path: exowattHub.remoteRoot } })]),
      { profileId: 'exowatt', hub: exowattHub }
    )
    const macminiSessions = parseMutagenSessionViews(
      JSON.stringify([session('macmini-session', { labels: { 'devbox-backend': 'mutagen', 'devbox-profile': 'macmini' }, alpha: sharedAlpha, beta: { ...ssh, host: macminiHub.host, user: macminiHub.user, path: macminiHub.remoteRoot } })]),
      { profileId: 'macmini', hub: macminiHub }
    )

    // Same local root, two distinct hubs: each profile-scoped session is independently
    // spoke-to-hub. Devbox never conflates the two hubs into one topology violation.
    expect(exowattSessions).toHaveLength(1)
    expect(macminiSessions).toHaveLength(1)
    expect(exowattSessions[0]).toMatchObject({ topology: 'spoke-to-hub' })
    expect(macminiSessions[0]).toMatchObject({ topology: 'spoke-to-hub' })
  })

  it('omits the selector without a profile and reports non-zero exits as unavailable', async () => {
    let args: readonly string[] = []
    const exec: ServiceExec = async (_command, receivedArgs) => {
      args = receivedArgs
      return { exitCode: 17, stdout: '', stderr: 'daemon is not running' }
    }

    const result = await listMutagenSessionViews({ binaryPath: '/tmp/mutagen', dataDirectory: '/tmp/state/mutagen', env: { HOME: '/tmp/home' }, exec })

    expect(args).toEqual(['sync', 'list', '--template', '{{json .}}'])
    expect(result).toEqual({ available: false, sessions: [], detail: 'daemon is not running' })
  })
})
