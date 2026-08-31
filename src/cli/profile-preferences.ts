import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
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

export type DevboxProfileEnvFileResult = {
  profileId: string
  envFile: string | null
}

export type DevboxProfileShellDirResult = {
  profileId: string
  shellDir: string | null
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

export function resolveDevboxEnvFilePath(value: string, cwd = process.cwd()): string {
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.includes('\u0000')) {
    throw new Error('Credential env file path must not be empty or contain NUL.')
  }
  const expanded = trimmed === '~' || trimmed.startsWith('~/')
    ? join(homedir(), trimmed === '~' ? '' : trimmed.slice(2))
    : trimmed
  return resolve(cwd, expanded)
}

export function setDevboxProfileEnvFile(
  profileRoot: string,
  env: NodeJS.ProcessEnv,
  profileId: string,
  envFile: string | undefined
): DevboxProfileEnvFileResult {
  const store = new DevboxProfileStore({ rootDir: profileRoot, env })
  const loaded = store.loadProfile(profileId)
  if (loaded.status !== 'loaded') {
    throw 'error' in loaded ? loaded.error : createDevboxError('profile_not_found', { context: { profileId } })
  }
  const saved = store.saveProfile({ ...loaded.profile, envFile })
  if (saved.status !== 'saved') {
    throw 'error' in saved ? saved.error : createDevboxError('profile_malformed', { context: { profileId } })
  }
  return { profileId: saved.profile.id, envFile: saved.profile.envFile ?? null }
}

export function showDevboxProfileEnvFile(
  profileRoot: string,
  env: NodeJS.ProcessEnv,
  profileId: string
): DevboxProfileEnvFileResult {
  const store = new DevboxProfileStore({ rootDir: profileRoot, env })
  const loaded = store.loadProfile(profileId)
  if (loaded.status !== 'loaded') {
    throw 'error' in loaded ? loaded.error : createDevboxError('profile_not_found', { context: { profileId } })
  }
  return { profileId: loaded.profile.id, envFile: loaded.profile.envFile ?? null }
}

export function setDevboxProfileShellDir(
  profileRoot: string,
  env: NodeJS.ProcessEnv,
  profileId: string,
  shellDir: string | undefined
): DevboxProfileShellDirResult {
  const store = new DevboxProfileStore({ rootDir: profileRoot, env })
  const loaded = store.loadProfile(profileId)
  if (loaded.status !== 'loaded') {
    throw 'error' in loaded ? loaded.error : createDevboxError('profile_not_found', { context: { profileId } })
  }
  const saved = store.saveProfile({ ...loaded.profile, shellDir })
  if (saved.status !== 'saved') {
    throw 'error' in saved ? saved.error : createDevboxError('profile_malformed', { context: { profileId } })
  }
  return { profileId: saved.profile.id, shellDir: saved.profile.shellDir ?? null }
}

export function showDevboxProfileShellDir(
  profileRoot: string,
  env: NodeJS.ProcessEnv,
  profileId: string
): DevboxProfileShellDirResult {
  const store = new DevboxProfileStore({ rootDir: profileRoot, env })
  const loaded = store.loadProfile(profileId)
  if (loaded.status !== 'loaded') {
    throw 'error' in loaded ? loaded.error : createDevboxError('profile_not_found', { context: { profileId } })
  }
  return { profileId: loaded.profile.id, shellDir: loaded.profile.shellDir ?? null }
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
