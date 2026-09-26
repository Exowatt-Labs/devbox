import type { DevboxShellKillUnattachedResult, DevboxShellListResult } from './shell-sessions'
import {
  groupDevboxProfilesByDevice,
  listDevboxShellSessionsEverywhere,
  type DevboxDeviceGroup,
  type DevboxShellDevicesListResult
} from './shell-devices'
import type { DevboxProfileV1 } from '../shared/devbox-types'

export type DevboxShellKillDevicesResult = {
  scope: 'all-devices'
  devices: {
    device: string
    profiles: {
      profileId: string
      count: number
      sessions: readonly string[]
      reachable: boolean
      error?: string
    }[]
  }[]
  count: number
}

export function createDevboxShellDevicesGroups(
  profiles: readonly DevboxProfileV1[],
  defaultProfileId?: string
): DevboxDeviceGroup[] {
  return groupDevboxProfilesByDevice(profiles, defaultProfileId)
}

/** Human label for the device that owns a profile: its group alias, else the profile id or host. */
export function devboxDeviceLabelFor(profiles: readonly DevboxProfileV1[], profileId: string): string {
  const group = groupDevboxProfilesByDevice(profiles).find((candidate) => candidate.profiles.some((profile) => profile.id === profileId))
  return group?.device ?? profileId
}

export function listShellSessionsEverywhere(options: {
  profiles: readonly DevboxProfileV1[]
  defaultProfileId?: string
  list: (profileId: string, timeoutMs?: number) => Promise<DevboxShellListResult>
  timeoutMs?: number
}): Promise<DevboxShellDevicesListResult> {
  const groups = groupDevboxProfilesByDevice(options.profiles, options.defaultProfileId)
  return listDevboxShellSessionsEverywhere({ ...options, groups })
}

export async function killUnattachedShellSessionsEverywhere(options: {
  groups: readonly DevboxDeviceGroup[]
  kill: (profileId: string) => Promise<DevboxShellKillUnattachedResult>
}): Promise<DevboxShellKillDevicesResult> {
  const profiles = options.groups.flatMap((group) => group.profiles)
  const killed = await Promise.allSettled(profiles.map((profile) => Promise.resolve().then(() => options.kill(profile.id))))
  const byProfile = new Map<string, DevboxShellKillDevicesResult['devices'][number]['profiles'][number]>()
  let count = 0
  for (const [index, profile] of profiles.entries()) {
    const result = killed[index]!
    if (result.status === 'fulfilled') {
      count += result.value.count
      byProfile.set(profile.id, {
        profileId: profile.id,
        count: result.value.count,
        sessions: result.value.sessions,
        reachable: true
      })
    } else {
      byProfile.set(profile.id, {
        profileId: profile.id,
        count: 0,
        sessions: [],
        reachable: false,
        error: oneLineError(result.reason)
      })
    }
  }
  return {
    scope: 'all-devices',
    devices: options.groups.map((group) => ({
      device: group.device,
      profiles: group.profiles.map((profile) => byProfile.get(profile.id)!)
    })),
    count
  }
}

function oneLineError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.split(/\r?\n/u, 1)[0]!.trim().replace(/\s+/gu, ' ') || 'unreachable'
}
