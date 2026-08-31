import { mkdtemp, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProfile, type ScannedKey } from './profile-create'

const env = {}
const key: ScannedKey = {
  type: 'ssh-ed25519',
  blob: Buffer.from('fixture-host-key'),
  line: 'example.test ssh-ed25519 Zml4dHVyZS1ob3N0LWtleQ==\n'
}

describe('profile create', () => {
  it('rejects a fingerprint that is not returned by ssh-keyscan', async () => {
    const root = await mkdtemp(join(tmpdir(), 'devbox-cli-'))
    await expect(createProfile({
      profileId: 'p1', host: 'example.test', port: 22, username: 'dev',
      localRoot: '/workspace', remoteRoot: '/workspace',
      fingerprint: 'SHA256:not-the-host', yes: true, force: false
    }, { profileRoot: root, env, keyscan: async () => [key] })).rejects.toMatchObject({
      code: 'ssh_identity_mismatch'
    })
  })

  it('dry-runs roaming inventory without writing profile or known_hosts state', async () => {
    const root = await mkdtemp(join(tmpdir(), 'devbox-cli-dry-run-'))
    const result = await createProfile({ profileId: 'roam', host: 'example.test', port: 22, username: 'dev', localRoot: '/workspace', remoteRoot: '/remote/workspace', yes: true, force: false, gitRoaming: true, dryRun: true }, { profileRoot: root, env, keyscan: async () => [key], roamingPreflight: async (profile, keys) => ({ status: 'ready', profileId: profile.id, keyCount: keys.length }) })
    expect(result.dryRun).toBe(true)
    expect(result.inventory).toEqual({ status: 'ready', profileId: 'roam', keyCount: 1 })
    await expect(readFile(join(root, 'roam.json'), 'utf8')).rejects.toThrow()
    await expect(stat(join(root, 'roam', 'known_hosts'))).rejects.toThrow()
  })

  it('persists repeatable create-time ignore patterns', async () => {
    const root = await mkdtemp(join(tmpdir(), 'devbox-cli-ignore-'))
    const result = await createProfile({ profileId: 'roam', host: 'example.test', port: 22, username: 'dev', localRoot: '/workspace', remoteRoot: '/remote/workspace', yes: true, force: false, gitRoaming: true, ignore: ['.env', '**/ignored/'] }, { profileRoot: root, env, keyscan: async () => [key] })
    expect(result.profile.gitRoaming?.ignorePatterns).toEqual([
      { pattern: '.env', rootClass: 'portable-working' },
      { pattern: '**/ignored/', rootClass: 'portable-working' }
    ])
    expect(result.profile.sync.excludes).toContain('.env')
  })

  it('persists an accepted profile and pinned known_hosts with restrictive modes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'devbox-cli-'))
    const result = await createProfile({
      profileId: 'p1', host: 'example.test', port: 22, username: 'dev',
      localRoot: '/workspace', remoteRoot: '/workspace', yes: true, force: false
    }, { profileRoot: root, env, keyscan: async () => [key] })
    expect(result.profile.sshTarget.identity.hostKeyFingerprint).toMatch(/^SHA256:/)
    expect(await readFile(result.knownHostsFile, 'utf8')).toContain('ssh-ed25519')
    expect((await stat(result.knownHostsFile)).mode & 0o777).toBe(0o600)
  })
})
