import { randomUUID } from 'node:crypto'
import { createDevboxError } from '../shared/devbox-errors'
import { isDevboxProfilesEnabled } from '../shared/devbox-types'
import type { DevboxAuthorityEpoch, DevboxOperationEnvelope } from '../shared/devbox-types'
import type { DevboxOperationJournal } from '../core/devbox-operation-journal'
import type {
  DevboxSyncBackend,
  DevboxSyncConflict,
  DevboxSyncCreateRequest,
  DevboxSyncStatus
} from './devbox-sync-backend'
import type {
  DevboxSyncSupervisorOptions,
  DevboxSyncSupervisorState,
  DevboxSyncSupervisorStatus
} from './devbox-sync-supervisor-contract'
import { createBackend } from './devbox-sync-supervisor-backend'
import { terminateOwnedSessionsForDisable } from './devbox-sync-supervisor-disable'
import {
  emptyStatus,
  haltedStatus,
  operationStatus,
  sloFor,
  watchModeFor
} from './devbox-sync-supervisor-status'
export type SupervisorRuntime = {
  readonly profileId: string
  readonly requests: readonly DevboxSyncCreateRequest[]
  readonly enabled: boolean
  readonly journal: DevboxOperationJournal | undefined
  readonly options: DevboxSyncSupervisorOptions
  readonly now: () => number
  readonly tail: { promise: Promise<void> }
  readonly backends: Map<string, DevboxSyncBackend>
  timer: ReturnType<typeof setInterval> | undefined
  started: boolean
  fallbackDegradation: DevboxSyncSupervisorStatus['degradation']
  statusValue: DevboxSyncSupervisorStatus
  lastEmittedAt: number
  lastSignature: string
}

export function createSupervisorRuntime(options: DevboxSyncSupervisorOptions): SupervisorRuntime {
  const now = options.now ?? Date.now
  const enabled = options.enabled ?? isDevboxProfilesEnabled(options.env ?? process.env)
  return {
    profileId: options.profileId,
    requests: Object.freeze([...options.requests]),
    enabled,
    journal: options.journal,
    options,
    now,
    tail: { promise: Promise.resolve() },
    backends: new Map(),
    timer: undefined,
    started: false,
    fallbackDegradation: undefined,
    statusValue: {
      ...emptyStatus(options.profileId, now()),
      state: enabled ? 'stopped' : 'disabled'
    },
    lastEmittedAt: 0,
    lastSignature: ''
  }
}
export function start(runtime: SupervisorRuntime): Promise<DevboxSyncSupervisorStatus> {
  if (!runtime.enabled) {
    return Promise.resolve(runtime.statusValue)
  }
  return enqueue(runtime, async () => {
    if (runtime.started) {
      return runtime.statusValue
    }
    runtime.statusValue = {
      ...runtime.statusValue,
      state: 'starting',
      observedAt: runtime.now()
    }
    record(runtime, 'preparing')
    const replay = runtime.journal?.replay()
    if (replay?.status === 'corrupt' || replay?.status === 'truncated-tail') {
      throw replay.error ?? createDevboxError('journal_corrupt')
    }
    for (const request of runtime.requests) {
      const result = await createBackend(runtime.options, runtime.profileId, request)
      runtime.fallbackDegradation = result.fallbackDegradation ?? runtime.fallbackDegradation
      runtime.backends.set(request.rootClassId, result.backend)
    }
    runtime.started = true
    startTimer(runtime)
    runtime.statusValue = await refreshStatus(runtime, false)
    record(runtime, 'ready')
    return runtime.statusValue
  })
}
export function status(runtime: SupervisorRuntime): Promise<DevboxSyncSupervisorStatus> {
  if (!runtime.enabled || !runtime.started) {
    return Promise.resolve(runtime.statusValue)
  }
  return enqueue(runtime, () => refreshStatus(runtime, false))
}
export function pause(runtime: SupervisorRuntime): Promise<void> {
  return bulk(runtime, async (backend) => backend.pause(), 'quiescing')
}
export function resume(runtime: SupervisorRuntime): Promise<void> {
  return bulk(runtime, async (backend) => backend.resume(), 'resuming')
}
export function flush(runtime: SupervisorRuntime): Promise<void> {
  return bulk(runtime, async (backend) => backend.flush(), 'checkpointing')
}
export function verify(runtime: SupervisorRuntime): Promise<DevboxSyncSupervisorStatus> {
  if (!runtime.enabled || !runtime.started) {
    return Promise.resolve(runtime.statusValue)
  }
  return enqueue(runtime, () => refreshStatus(runtime, true))
}
export function listConflicts(runtime: SupervisorRuntime): Promise<readonly DevboxSyncConflict[]> {
  if (!runtime.enabled || !runtime.started) {
    return Promise.resolve([])
  }
  return enqueue(runtime, async () => {
    const conflicts: DevboxSyncConflict[] = []
    for (const backend of runtime.backends.values()) {
      conflicts.push(...(await backend.listConflicts()))
    }
    return conflicts
  })
}
export async function shutdownForDisable(runtime: SupervisorRuntime): Promise<void> {
  if (!runtime.enabled || !runtime.started) {
    return
  }
  await enqueue(runtime, async () => {
    runtime.statusValue = {
      ...runtime.statusValue,
      state: 'stopping',
      observedAt: runtime.now()
    }
    await terminateOwnedSessionsForDisable(runtime)
    stopTimer(runtime)
    runtime.started = false
    runtime.backends.clear()
    runtime.statusValue = {
      ...runtime.statusValue,
      state: 'stopped',
      sessions: [],
      observedAt: runtime.now()
    }
    record(runtime, 'completed')
  })
}
async function refreshStatus(
  runtime: SupervisorRuntime,
  emit: boolean
): Promise<DevboxSyncSupervisorStatus> {
  const sessions: DevboxSyncStatus[] = []
  let degradation: DevboxSyncSupervisorStatus['degradation'] = runtime.fallbackDegradation
  for (const backend of runtime.backends.values()) {
    try {
      sessions.push(await backend.status())
    } catch {
      degradation = 'mutagen-error'
      sessions.push(haltedStatus(runtime.now()))
    }
  }
  const degraded = sessions.some((session) => session.capability === 'degraded-directional')
  const watchMode = watchModeFor(sessions)
  const target = sloFor(degraded, watchMode)
  const conflictCount = sessions.reduce((total, session) => total + session.conflictCount, 0)
  const state: DevboxSyncSupervisorState = !runtime.started
    ? 'stopped'
    : degraded
      ? 'degraded'
      : sessions.some((session) => session.phase === 'paused')
        ? 'paused'
        : 'running'
  const next: DevboxSyncSupervisorStatus = {
    profileId: runtime.profileId,
    state,
    sessions,
    capability:
      sessions.length === 0 ? 'unavailable' : degraded ? 'degraded-directional' : 'two-way-safe',
    watchMode,
    sloTarget: target,
    conflictCount,
    backpressure: { bulkConcurrency: 1, queuedOperations: 0 },
    ...(degradation ? { degradation } : {}),
    observedAt: runtime.now()
  }
  runtime.statusValue = next
  if (emit) {
    emitStatus(runtime, next)
  }
  return next
}

function bulk(
  runtime: SupervisorRuntime,
  operation: (backend: DevboxSyncBackend) => Promise<void>,
  phase: string
): Promise<void> {
  if (!runtime.enabled || !runtime.started) {
    return Promise.resolve()
  }
  record(runtime, phase)
  return enqueue(runtime, async () => {
    for (const backend of runtime.backends.values()) {
      await operation(backend)
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
    runtime.statusValue = await refreshStatus(runtime, true)
  })
}

function enqueue<T>(runtime: SupervisorRuntime, operation: () => Promise<T>): Promise<T> {
  const next = runtime.tail.promise.then(operation, operation)
  runtime.tail.promise = next.then(
    () => undefined,
    () => undefined
  )
  return next
}

function startTimer(runtime: SupervisorRuntime): void {
  if (runtime.timer || (runtime.options.statusIntervalMs ?? 1_000) <= 0) {
    return
  }
  runtime.timer = setInterval(() => {
    void enqueue(runtime, () => refreshStatus(runtime, true)).catch(() => undefined)
  }, runtime.options.statusIntervalMs ?? 1_000)
}

function stopTimer(runtime: SupervisorRuntime): void {
  if (runtime.timer) {
    clearInterval(runtime.timer)
    runtime.timer = undefined
  }
}

function emitStatus(runtime: SupervisorRuntime, status: DevboxSyncSupervisorStatus): void {
  if (!runtime.options.onStatus) {
    return
  }
  const signature = JSON.stringify(status)
  const now = runtime.now()
  const throttle = runtime.options.statusEventThrottleMs ?? 250
  if (signature === runtime.lastSignature || now - runtime.lastEmittedAt < throttle) {
    return
  }
  runtime.lastSignature = signature
  runtime.lastEmittedAt = now
  void runtime.options.onStatus(status)
}

function record(runtime: SupervisorRuntime, phase: string): void {
  if (!runtime.journal || !runtime.enabled) {
    return
  }
  const now = runtime.now()
  const operation: DevboxOperationEnvelope = {
    operationId: `sync-supervisor:${runtime.profileId}`,
    kind: 'sync',
    phase: phase as DevboxOperationEnvelope['phase'],
    idempotencyKey: `sync-supervisor:${runtime.profileId}`,
    cancellation: { requested: false },
    timestamps: { startedAt: now, updatedAt: now },
    authorityEpoch: {
      epoch: `sync:${runtime.profileId}` as DevboxAuthorityEpoch,
      sequence: 1,
      owner: 'remote',
      observedAt: now,
      committedAt: now
    },
    status: operationStatus()
  }
  runtime.journal.append(operation, { recordId: randomUUID() })
}
