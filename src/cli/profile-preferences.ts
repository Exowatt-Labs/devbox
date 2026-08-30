import { join } from 'node:path'
import { DevboxProfileConfigStore } from '../core/devbox-profile-config'
import { DevboxProfileStore } from '../core/devbox-profile-store'
import { createDevboxError } from '../shared/devbox-errors'

export type DevboxProfileSummary = {
  id: string
  displayName: string
  host: string
  port: number
  username: string
  localRoot: string
  remoteRoot: string
}

export type DevboxProfileListResult = {
  defaultProfile?: string
  profiles: readonly DevboxProfileSummary[]
}

export type DevboxProfileUseResult = {
  defaultProfile: string | null
}

export function listDevboxProfiles(
  profileRoot: string,
  stateRoot: string,
  env: NodeJS.ProcessEnv
): DevboxProfileListResult {
  const profiles = new DevboxProfileStore({ rootDir: profileRoot, env }).listProfiles().map((profile) => ({
    id: profile.id,
    displayName: profile.displayName,
    host: profile.sshTarget.identity.host,
    port: profile.sshTarget.identity.port,
    username: profile.sshTarget.identity.username,
    localRoot: profile.roots.localRoot,
    remoteRoot: profile.roots.remoteRoot
  }))
  const defaultProfile = new DevboxProfileConfigStore(join(stateRoot, 'config.json')).getDefaultProfile()
  return {
    ...(defaultProfile && profiles.some((profile) => profile.id === defaultProfile)
      ? { defaultProfile }
      : {}),
    profiles
  }
}

export function useDevboxProfile(
  profileRoot: string,
  stateRoot: string,
  env: NodeJS.ProcessEnv,
  profileId: string | undefined
): DevboxProfileUseResult {
  if (profileId !== undefined && !new DevboxProfileStore({ rootDir: profileRoot, env }).listProfiles().some((profile) => profile.id === profileId)) {
    throw createDevboxError('profile_not_found', { context: { profileId } })
  }
  const config = new DevboxProfileConfigStore(join(stateRoot, 'config.json')).setDefaultProfile(profileId)
  return { defaultProfile: config.defaultProfile ?? null }
}
