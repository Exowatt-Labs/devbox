import type { DevboxProfileV1 } from '../shared/devbox-types'
import { inventoryGitRoamingRoot } from './authority/devbox-git-roaming-inventory'
import type { DevboxGitRoamingHost, DevboxGitRoamingBlocker, DevboxGitRoamingInventory } from './authority/devbox-git-roaming-types'

export type DevboxGitRoamingPreflight = {
  status: 'ready' | 'blocked'
  local: DevboxGitRoamingInventory
  remote: DevboxGitRoamingInventory
  blockers: readonly DevboxGitRoamingBlocker[]
}

export async function runGitRoamingPreflight(profile: DevboxProfileV1, local: DevboxGitRoamingHost, remote: DevboxGitRoamingHost): Promise<DevboxGitRoamingPreflight> {
  if (!profile.gitRoaming?.enabled) {throw new Error('git roaming is disabled')}
  const [localInventory, remoteInventory] = await Promise.all([inventoryGitRoamingRoot(local, 'local'), inventoryGitRoamingRoot(remote, 'remote')])
  const blockers: DevboxGitRoamingBlocker[] = [...localInventory.blockers, ...remoteInventory.blockers]
  if (localInventory.repositories.length === 0 || remoteInventory.repositories.length === 0) {blockers.push({ code: 'missing-repository', message: 'At least one initialized repository must be present in each clone set.' })}
  if (localInventory.repositories.length !== remoteInventory.repositories.length || localInventory.manifestDigest !== remoteInventory.manifestDigest) {blockers.push({ code: 'root-mismatch', message: 'Local and remote clone sets do not have the same repository manifest.' })}
  return { status: blockers.length === 0 ? 'ready' : 'blocked', local: localInventory, remote: remoteInventory, blockers }
}
