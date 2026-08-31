import { createDevboxError } from '../shared/devbox-errors'
import type { DevboxGitRoamingIgnore, DevboxProfileV1, DevboxSyncClassConfig } from '../shared/devbox-types'
import { DevboxProfileStore } from '../core/devbox-profile-store'

export type DevboxProfileIgnoreResult = {
  profileId: string
  action: 'add' | 'list' | 'rm'
  patterns: readonly DevboxGitRoamingIgnore[]
  requiresRePair: boolean
  message: string
}

export function validateIgnorePattern(pattern: string): string {
  const value = pattern.trim().replaceAll('\\', '/')
  if (!value || value.includes('\u0000') || value.startsWith('/') || value.split('/').some((part) => part === '..')) {
    throw createDevboxError('operation_conflict', { message: `Invalid ignore pattern: ${pattern}`, context: { field: 'ignore-pattern' } })
  }
  return value
}
function load(store: DevboxProfileStore, profileId: string): DevboxProfileV1 {
  const result = store.loadProfile(profileId)
  if (result.status !== 'loaded') {throw 'error' in result ? result.error : createDevboxError('profile_not_found', { context: { profileId } })}
  if (!result.profile.gitRoaming?.enabled) {throw createDevboxError('operation_conflict', { message: 'Profile ignore rules require an enabled Git-roaming profile.', context: { field: 'git-roaming-disabled' } })}
  return result.profile
}
function save(store: DevboxProfileStore, profile: DevboxProfileV1): DevboxProfileV1 {
  const result = store.saveProfile(profile)
  if (result.status !== 'saved') {throw 'error' in result ? result.error : createDevboxError('profile_malformed')}
  return result.profile
}
function updateClassExcludes(profile: DevboxProfileV1, patterns: readonly DevboxGitRoamingIgnore[], remove = false, remaining: readonly DevboxGitRoamingIgnore[] = []): DevboxProfileV1['sync']['classes'] {
  return profile.sync.classes.map((item) => {
    const owned = new Set(patterns.filter((entry) => entry.rootClass === 'all' || entry.rootClass === item.id).map((entry) => entry.pattern))
    if (owned.size === 0) {return item}
    const excludes = remove
      ? item.excludes.filter((pattern) => !owned.has(pattern) || remaining.some((entry) => entry.pattern === pattern && (entry.rootClass === 'all' || entry.rootClass === item.id)))
      : [...new Set([...item.excludes, ...owned])]
    return { ...item, excludes } as DevboxSyncClassConfig
  })
}
function result(profile: DevboxProfileV1, action: DevboxProfileIgnoreResult['action']): DevboxProfileIgnoreResult {
  return {
    profileId: profile.id,
    action,
    patterns: profile.gitRoaming?.ignorePatterns ?? [],
    requiresRePair: true,
    message: 'Ignore changes are persisted. Re-pair the profile before an existing paired session observes them; no live refresh command is exposed.'
  }
}
export function addProfileIgnores(profileRoot: string, env: NodeJS.ProcessEnv, profileId: string, requested: readonly string[], rootClass = 'portable-working'): DevboxProfileIgnoreResult {
  if (!requested.length) {throw createDevboxError('operation_conflict', { message: 'At least one ignore pattern is required.', context: { field: 'ignore-pattern' } })}
  const store = new DevboxProfileStore({ rootDir: profileRoot, env })
  const profile = load(store, profileId)
  const classIds = new Set(profile.sync.classes.map((item) => item.id))
  if (rootClass !== 'all' && !classIds.has(rootClass)) {throw createDevboxError('operation_conflict', { message: `Unknown root class: ${rootClass}`, context: { field: 'root-class' } })}
  const additions = requested.map((pattern) => ({ pattern: validateIgnorePattern(pattern), rootClass }))
  const existing = profile.gitRoaming?.ignorePatterns ?? []
  const merged = [...existing]
  for (const entry of additions) {if (!merged.some((item) => item.pattern === entry.pattern && item.rootClass === entry.rootClass)) {merged.push(entry)}}
  const updated = save(store, {
    ...profile,
    gitRoaming: { ...profile.gitRoaming!, ignorePatterns: merged },
    sync: {
      ...profile.sync,
      excludes: rootClass === 'all' ? [...new Set([...profile.sync.excludes, ...additions.map((entry) => entry.pattern)])] : profile.sync.excludes,
      classes: updateClassExcludes(profile, additions)
    }
  })
  return result(updated, 'add')
}
export function listProfileIgnores(profileRoot: string, env: NodeJS.ProcessEnv, profileId: string): DevboxProfileIgnoreResult {
  return result(load(new DevboxProfileStore({ rootDir: profileRoot, env }), profileId), 'list')
}
export function removeProfileIgnores(profileRoot: string, env: NodeJS.ProcessEnv, profileId: string, requested: readonly string[]): DevboxProfileIgnoreResult {
  if (!requested.length) {throw createDevboxError('operation_conflict', { message: 'At least one ignore pattern is required.', context: { field: 'ignore-pattern' } })}
  const store = new DevboxProfileStore({ rootDir: profileRoot, env })
  const profile = load(store, profileId)
  const patterns = requested.map(validateIgnorePattern)
  const existing = profile.gitRoaming?.ignorePatterns ?? []
  const removed = existing.filter((entry) => patterns.includes(entry.pattern))
  const remaining = existing.filter((entry) => !patterns.includes(entry.pattern))
  const removedPatterns = new Set(removed.map((entry) => entry.pattern))
  const updated = save(store, {
    ...profile,
    gitRoaming: { ...profile.gitRoaming!, ignorePatterns: remaining },
    sync: {
      ...profile.sync,
      excludes: profile.sync.excludes.filter((pattern) => !removedPatterns.has(pattern) || remaining.some((entry) => entry.pattern === pattern && entry.rootClass === 'all')),
      classes: updateClassExcludes(profile, removed, true, remaining)
    }
  })
  return result(updated, 'rm')
}
