import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createDevboxError } from '../shared/devbox-errors'
import type { DevboxProfileV1 } from '../shared/devbox-types'
import type { DevboxSshRunner, SshEndpoint } from '../shared/ssh-runner-types'
import { createSystemSshRunner } from '../ssh/system-ssh-runner'
import type { DevboxProfileStore } from '../core/devbox-profile-store'

export type DevboxProfileSshTarget = {
  profile: DevboxProfileV1
  endpoint: SshEndpoint
  ssh: DevboxSshRunner
}

export function createDevboxProfileSshTarget(
  profileId: string,
  profileRoot: string,
  profileStore: DevboxProfileStore
): DevboxProfileSshTarget {
  const loaded = profileStore.loadProfile(profileId)
  if (loaded.status !== 'loaded') {
    throw 'error' in loaded ? loaded.error : createDevboxError('profile_not_found')
  }
  const identity = loaded.profile.sshTarget.identity
  const knownHostsFile = join(profileRoot, profileId, 'known_hosts')
  const endpoint: SshEndpoint = {
    host: identity.host,
    port: identity.port,
    username: identity.username,
    ...(existsSync(knownHostsFile) ? { knownHostsFile } : {})
  }
  return { profile: loaded.profile, endpoint, ssh: createSystemSshRunner(endpoint) }
}
