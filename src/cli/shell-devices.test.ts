import { describe, expect, it, vi } from 'vitest'
import type { DevboxProfileV1 } from '../shared/devbox-types'
import type { DevboxShellListResult } from './shell-sessions'
import { groupDevboxProfilesByDevice, listDevboxShellSessionsEverywhere } from './shell-devices'

function profile(id: string, host: string, device?: string): DevboxProfileV1 {
  return {
    schemaVersion: 3,
    id,
    displayName: id,
    ...(device === undefined ? {} : { device }),
    sshTarget: { targetId: id, identity: { host, port: 22, username: 'felipe', hostKeyFingerprint: 'SHA256:abc' } },
    roots: { localRoot: `/tmp/${id}`, remoteRoot: `/home/felipe/${id}` },
    pathMap: [],
    toolchain: { lockId: 'toolchain', lockSha256: 'a'.repeat(64) },
    sync: { classes: [{ id: 'working', kind: 'portable-working', backend: 'mutagen', mode: 'two-way-safe', excludes: [] }], defaultClassId: 'working', excludes: [] },
    gitRoaming: { enabled: false, topology: 'working-tree-only', authorityScope: 'profile', parkedGitName: '.git.devbox-parked', refreshStrategy: 'origin', requireCleanHandoff: true, requirePublishedHead: true, excludeWorktrees: true, ignorePatterns: [] },
    credentials: [], defaultAuthority: 'local', projectDefaults: { remoteTerminals: true, remoteAgents: true, remoteAutomations: true }, featureDefaults: { detachedJobs: true, closedSessionHistory: true }, slo: { syncLagTargetMs: 1, reconnectTargetMs: 1, operationRecoveryTargetMs: 1, offlineEdits: 'warn' }
  }
}

function listed(profileId: string, id: number, lastUsed: number): DevboxShellListResult {
  return { profileId, mostRecentId: id, sessions: [{ id, sessionName: `devbox-${profileId}-${id}`, created: lastUsed - 10, attached: false, lastUsed, currentCommand: 'bash', currentTitle: '', mostRecent: true }] }
}

describe('device-aware shell inventory', () => {
  it('groups endpoint-shared profiles and puts the default device first', () => {
    const profiles = [profile('macmini', '100.112.175.26'), profile('exowatt', '100.115.247.85', 'exodell'), profile('roam', '100.115.247.85', 'exodell')]
    const groups = groupDevboxProfilesByDevice(profiles, 'roam')
    expect(groups.map((group) => group.device)).toEqual(['exodell', 'macmini'])
    expect(groups[0]?.profiles.map((item) => item.id)).toEqual(['roam', 'exowatt'])
  })

  it('lists every profile concurrently, preserving unreachable errors and global recency', async () => {
    const profiles = [profile('roam', 'host-a', 'exodell'), profile('macmini', 'host-b')]
    const groups = groupDevboxProfilesByDevice(profiles, 'roam')
    const list = vi.fn(async (id: string) => {
      if (id === 'macmini') {throw new Error('connection refused\nextra')}
      return listed(id, 2, 200)
    })
    const result = await listDevboxShellSessionsEverywhere({ groups, defaultProfileId: 'roam', list })
    expect(list).toHaveBeenCalledTimes(2)
    expect(result.sessionCount).toBe(1)
    expect(result.mostRecent).toMatchObject({ profileId: 'roam', device: 'exodell', id: 2 })
    expect(result.devices[1]?.profiles[0]).toMatchObject({ profileId: 'macmini', reachable: false, error: 'connection refused' })
  })
})
