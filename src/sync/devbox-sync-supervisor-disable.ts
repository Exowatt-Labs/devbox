import { createDevboxError } from '../shared/devbox-errors'
import {
  isDevboxSyncSessionOwnedByProfile,
  type DevboxSyncPhase,
  type DevboxSyncSessionIdentity
} from './devbox-sync-backend'
import type { SupervisorRuntime } from './devbox-sync-supervisor-runtime'

const ACTIVE_PHASES: readonly DevboxSyncPhase[] = [
  'connecting',
  'watching-native',
  'watching-polling',
  'staging',
  'transferring',
  'conflicted'
]

export async function terminateOwnedSessionsForDisable(runtime: SupervisorRuntime): Promise<void> {
  for (const backend of runtime.backends.values()) {
    await backend.flush()
    await backend.pause()
    const sessions = ownedSessions(runtime, await backend.listSessions())
    for (const session of sessions) {
      await backend.terminate(session.sessionId)
    }
    const remaining = ownedSessions(runtime, await backend.listSessions())
    const status = await backend.status()
    if (remaining.length > 0 && ACTIVE_PHASES.includes(status.phase)) {
      throw createDevboxError('operation_conflict', {
        context: {
          profileId: runtime.profileId,
          field: 'active-session-on-disable'
        }
      })
    }
  }
}

function ownedSessions(
  runtime: SupervisorRuntime,
  sessions: readonly DevboxSyncSessionIdentity[]
): readonly DevboxSyncSessionIdentity[] {
  return sessions.filter((session) =>
    isDevboxSyncSessionOwnedByProfile(session, runtime.profileId, session.backend)
  )
}
