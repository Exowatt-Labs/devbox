import { describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProfile, type ScannedKey } from './profile-create'
import { addProfileIgnores, listProfileIgnores, removeProfileIgnores } from './profile-ignore'

const key: ScannedKey = { type: 'ssh-ed25519', blob: Buffer.from('fixture-host-key'), line: 'example.test ssh-ed25519 Zml4dHVyZS1ob3N0LWtleQ==\n' }

describe('profile Git-roaming ignore rules', () => {
  it('round-trips add/list/rm and records re-pair semantics', async () => {
    const root = await mkdtemp(join(tmpdir(), 'devbox-ignore-'))
    await createProfile({ profileId: 'roam', host: 'example.test', port: 22, username: 'dev', localRoot: '/workspace', remoteRoot: '/remote/workspace', yes: true, force: false, gitRoaming: true }, { profileRoot: root, env: {}, keyscan: async () => [key] })
    const added = addProfileIgnores(root, {}, 'roam', ['.env', '**/ignored/'], 'portable-working')
    expect(added.requiresRePair).toBe(true)
    expect(added.patterns).toEqual([
      { pattern: '.env', rootClass: 'portable-working' },
      { pattern: '**/ignored/', rootClass: 'portable-working' }
    ])
    const listed = listProfileIgnores(root, {}, 'roam')
    expect(listed.patterns).toEqual(added.patterns)
    const removed = removeProfileIgnores(root, {}, 'roam', ['.env'])
    expect(removed.patterns).toEqual([{ pattern: '**/ignored/', rootClass: 'portable-working' }])
  })
})
