import type { DevboxProfileV1 } from '../shared/devbox-types'
import type { DevboxShellListResult, DevboxShellSession } from './shell-sessions'

export type DevboxDeviceGroup = {
  device: string
  host: string
  port: number
  username: string
  profiles: DevboxProfileV1[]
}

export type DevboxDeviceProfileResult = {
  profileId: string
  device?: string
  default: boolean
  reachable: boolean
  error?: string
  mostRecentId: number | null
  sessions: DevboxShellSession[]
}

export type DevboxShellDevicesListResult = {
  scope: 'all-devices'
  defaultProfileId?: string
  devices: {
    device: string
    host: string
    port: number
    username: string
    profiles: DevboxDeviceProfileResult[]
  }[]
  sessionCount: number
  mostRecent?: { profileId: string; device: string; id: number; name?: string }
}

export type DevboxShellDevicesListOptions = {
  groups: readonly DevboxDeviceGroup[]
  defaultProfileId?: string
  list: (profileId: string, timeoutMs?: number) => Promise<DevboxShellListResult>
  timeoutMs?: number
}

export function groupDevboxProfilesByDevice(
  profiles: readonly DevboxProfileV1[],
  defaultProfileId?: string
): DevboxDeviceGroup[] {
  const byEndpoint = new Map<string, DevboxProfileV1[]>()
  for (const profile of [...profiles].sort((left, right) => left.id.localeCompare(right.id))) {
    const identity = profile.sshTarget.identity
    const key = `${identity.username}@${identity.host}:${identity.port}`
    const existing = byEndpoint.get(key) ?? []
    existing.push(profile)
    byEndpoint.set(key, existing)
  }
  const groups = [...byEndpoint.values()].map((group) => {
    const first = group[0]!
    const identity = first.sshTarget.identity
    const alias = group.find((profile) => profile.device)?.device
    return {
      device: alias ?? (group.length === 1 ? first.id : identity.host),
      host: identity.host,
      port: identity.port,
      username: identity.username,
      profiles: [...group].sort((left, right) => {
        const leftDefault = left.id === defaultProfileId
        const rightDefault = right.id === defaultProfileId
        if (leftDefault !== rightDefault) {return leftDefault ? -1 : 1}
        return left.id.localeCompare(right.id)
      })
    }
  })
  return groups.sort((left, right) => {
    const leftDefault = left.profiles.some((profile) => profile.id === defaultProfileId)
    const rightDefault = right.profiles.some((profile) => profile.id === defaultProfileId)
    if (leftDefault !== rightDefault) {return leftDefault ? -1 : 1}
    return left.device.localeCompare(right.device)
  })
}

export async function listDevboxShellSessionsEverywhere(
  options: DevboxShellDevicesListOptions
): Promise<DevboxShellDevicesListResult> {
  const profiles = options.groups.flatMap((group) => group.profiles)
  const listed = await Promise.allSettled(profiles.map((profile) => Promise.resolve().then(() => options.list(profile.id, options.timeoutMs))))
  const byProfile = new Map<string, DevboxDeviceProfileResult>()
  let sessionCount = 0
  let mostRecent: { profileId: string; device: string; session: DevboxShellSession } | undefined
  for (const [index, profile] of profiles.entries()) {
    const result = listed[index]!
    if (result.status === 'fulfilled') {
      const list = result.value
      const sessions = [...list.sessions]
      sessionCount += sessions.length
      const profileResult: DevboxDeviceProfileResult = {
        profileId: profile.id,
        ...(profile.device === undefined ? {} : { device: profile.device }),
        default: profile.id === options.defaultProfileId,
        reachable: true,
        mostRecentId: list.mostRecentId,
        sessions
      }
      byProfile.set(profile.id, profileResult)
      for (const session of sessions) {
        if (mostRecent === undefined || isMoreRecent(session, mostRecent.session)) {
          mostRecent = { profileId: profile.id, device: findDevice(options.groups, profile.id), session }
        }
      }
    } else {
      byProfile.set(profile.id, {
        profileId: profile.id,
        ...(profile.device === undefined ? {} : { device: profile.device }),
        default: profile.id === options.defaultProfileId,
        reachable: false,
        error: oneLineError(result.reason),
        mostRecentId: null,
        sessions: []
      })
    }
  }
  return {
    scope: 'all-devices',
    ...(options.defaultProfileId === undefined ? {} : { defaultProfileId: options.defaultProfileId }),
    devices: options.groups.map((group) => ({
      device: group.device,
      host: group.host,
      port: group.port,
      username: group.username,
      profiles: group.profiles.map((profile) => byProfile.get(profile.id)!)
    })),
    sessionCount,
    ...(mostRecent === undefined ? {} : {
      mostRecent: {
        profileId: mostRecent.profileId,
        device: mostRecent.device,
        id: mostRecent.session.id,
        ...(mostRecent.session.name === undefined ? {} : { name: mostRecent.session.name })
      }
    })
  }
}

function isMoreRecent(session: DevboxShellSession, current: DevboxShellSession): boolean {
  const left = session.lastUsed || session.created
  const right = current.lastUsed || current.created
  if (left !== right) {return left > right}
  if (session.created !== current.created) {return session.created > current.created}
  return session.id > current.id
}

function findDevice(groups: readonly DevboxDeviceGroup[], profileId: string): string {
  return groups.find((group) => group.profiles.some((profile) => profile.id === profileId))?.device ?? 'unknown'
}

function oneLineError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.split(/\r?\n/u, 1)[0]!.trim().replace(/\s+/gu, ' ') || 'unreachable'
}
