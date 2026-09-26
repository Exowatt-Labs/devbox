import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createDevboxError } from '../shared/devbox-errors'
import type { DevboxProfileV1 } from '../shared/devbox-types'
import type { DevboxSshRunner, SshEndpoint } from '../shared/ssh-runner-types'
import { isLocalSshEndpoint } from '../ssh/local-endpoint'
import { createLocalRunner, runLocalInteractive } from '../ssh/local-runner'
import { createSystemSshRunner, runSystemSshInteractive } from '../ssh/system-ssh-runner'
import type { DevboxProfileStore } from '../core/devbox-profile-store'

export type DevboxInteractiveRunner = (
  remoteCommand: string,
  options?: { remoteForwards?: readonly string[] }
) => Promise<number>

export type DevboxProfileSshTarget = {
  profile: DevboxProfileV1
  endpoint: SshEndpoint
  ssh: DevboxSshRunner
  local: boolean
  interactive: DevboxInteractiveRunner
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
  const local = isLocalSshEndpoint(endpoint)
  const ssh = local ? createLocalRunner() : createSystemSshRunner(endpoint)
  const interactive: DevboxInteractiveRunner = local
    ? (remoteCommand) => runLocalInteractive(remoteCommand)
    : (remoteCommand, options) => runSystemSshInteractive(endpoint, remoteCommand, options)
  return { profile: loaded.profile, endpoint, ssh, local, interactive }
}
