import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createDevboxError, type DevboxError } from '../shared/devbox-errors'
import type { DevboxRunArgs } from '../shared/devbox-ipc'
import type { DevboxManagedBridgeSession } from '../shared/devbox-bridge-capabilities'
import { DevboxBridgeCapabilityBroker } from '../core/devbox-bridge-capability-broker'
import { DevboxOrchestrator } from '../core/devbox-orchestrator'
import type { DevboxPreflightResult } from '../core/devbox-preflight'
import { DevboxProfileStore } from '../core/devbox-profile-store'
import { createStandaloneDevboxAdapters } from '../core/devbox-standalone-adapters'
import { DevboxSyncSupervisor } from '../sync/devbox-sync-supervisor'
import { MutagenCli } from '../sync/mutagen-cli'
import { devboxSyncRequests } from '../core/devbox-orchestrator-actions'
import { createProfile, type ProfileCreateInput, type ProfileCreateResult } from './profile-create'
import { makeSyncFactories } from './sync-factories'
import { runPreflight } from './preflight'
export { operationKey } from './operation-key'
import { cleanupRemoteAgents } from './remote-cleanup'
import { normalizeLaunchResult } from './path-command'
import { resolveMutagenBinary } from '../sync/mutagen-resolver'
import {
  listDevboxProfiles,
  setDevboxProfileEnvFile,
  showDevboxProfileEnvFile,
  useDevboxProfile,
  type DevboxProfileEnvFileResult,
  type DevboxProfileListResult,
  type DevboxProfileUseResult
} from './profile-preferences'
import type { DevboxSshRunner } from '../shared/ssh-runner-types'
import { bestEffortRemoveDevboxCredentialEnv } from './credential-env-cleanup'
import { createDevboxProfileSshTarget, type DevboxProfileSshTarget } from './profile-ssh'
import {
  attachDevboxShell,
  killAllDevboxShells,
  killDevboxShell,
  listDevboxShellSessions,
  newDevboxShell,
  type DevboxShellAttachResult,
  type DevboxShellKillAllResult,
  type DevboxShellKillResult,
  type DevboxShellListResult
} from './shell'

export const DEVBOX_RETRY_LIMIT = 2
export type { ProfileCreateInput, ProfileCreateResult } from './profile-create'
export const DEVBOX_STATE_ROOT = 'DEVBOX_STATE_ROOT'

export function resolveDevboxStateRoot(env: NodeJS.ProcessEnv = process.env, configuredRoot?: string): string {
  return resolve(configuredRoot || env[DEVBOX_STATE_ROOT]?.trim() || join(homedir(), '.local/state/devbox'))
}

export type DevboxBlockedOperation = {
  command: 'doctor' | 'repair' | 'handoff' | 'conflicts' | 'support'
  channel: string
  args: Record<string, string | boolean>
  response: string
}

export const DEVBOX_BLOCKED_OPERATIONS: readonly DevboxBlockedOperation[] = [
  { command: 'doctor', channel: 'devbox:doctor', args: { profileId: 'string' }, response: 'DevboxIpcResult<{ checks: readonly { name: string; state: string; detail?: string }[]; repairable: boolean }>' },
  { command: 'repair', channel: 'devbox:repair', args: { profileId: 'string', force: 'boolean', confirmation: 'string' }, response: 'DevboxIpcResult<DevboxIpcStatus>' },
  { command: 'handoff', channel: 'devbox:handoff', args: { profileId: 'string', targetProfileId: 'string' }, response: 'DevboxIpcResult<{ handoffId: string; state: string }>' },
  { command: 'conflicts', channel: 'devbox:listConflicts', args: { profileId: 'string' }, response: 'DevboxIpcResult<{ conflicts: readonly { path: string; side: "local" | "remote"; status: string }[] }>' },
  { command: 'support', channel: 'devbox:supportBundle', args: { profileId: 'string', includeLogs: 'boolean' }, response: 'DevboxIpcResult<{ bundleId: string; files: readonly string[] }>' }
]

export class DevboxBlockedError extends Error {
  readonly code = 'devbox_operation_blocked' as const
  readonly retryable = false
  readonly blockedOperation: DevboxBlockedOperation

  constructor(operation: DevboxBlockedOperation) {
    super(`The '${operation.command}' command is BLOCKED: T-006 does not expose ${operation.channel}.`)
    this.name = 'DevboxBlockedError'
    this.blockedOperation = operation
  }
}

export type DevboxServiceLike = {
  start(profileId: string): Promise<unknown>
  status(profileId: string): unknown
  disable(profileId: string): Promise<unknown>
  launchTerminal(
    profileId: string,
    localPath: string,
    kind: 'terminal' | 'agent',
    command?: readonly string[]
  ): Promise<unknown>
  shellAttach(profileId: string, target?: string): Promise<DevboxShellAttachResult>
  shellNew(profileId: string, name?: string): Promise<DevboxShellAttachResult>
  shellList(profileId: string): Promise<DevboxShellListResult>
  shellKill(profileId: string, target: string): Promise<DevboxShellKillResult>
  shellKillAll(profileId: string): Promise<DevboxShellKillAllResult>
  launchPhi(
    profileId: string,
    localPath: string,
    sessionId: string,
    relayEpoch: string
  ): Promise<unknown>
  runConsistent(profileId: string, spec: DevboxRunArgs['job']): Promise<unknown>
  waitForJob?(profileId: string, jobId: string): Promise<unknown>
  openPort(profileId: string, remotePort: number, allowPublic: boolean, label?: string): Promise<unknown>
  jobStatus(profileId: string, jobId: string): Promise<unknown>
  cancelJob(profileId: string, jobId: string): Promise<unknown>
  tailJobLog(profileId: string, jobId: string, offset?: number, limit?: number): Promise<unknown>
  createProfile(input: ProfileCreateInput): Promise<ProfileCreateResult>
  listProfiles(): DevboxProfileListResult
  useProfile(profileId: string | undefined): DevboxProfileUseResult
  setProfileEnvFile(profileId: string, envFile: string | undefined): Promise<DevboxProfileEnvFileResult>
  showProfileEnvFile(profileId: string): DevboxProfileEnvFileResult
  preflight(profileId: string): Promise<DevboxPreflightResult>
  dispose?: () => Promise<void>
}

type ProfileRuntime = {
  profileStore: DevboxProfileStore
  ssh: DevboxSshRunner
  orchestrator: DevboxOrchestrator
  dispose: () => Promise<void>
}

export class DevboxService implements DevboxServiceLike {
  private readonly stateRoot: string
  private readonly profileRoot: string
  private readonly env: NodeJS.ProcessEnv
  private readonly profiles = new Map<string, ProfileRuntime>()

  constructor(options: { env?: NodeJS.ProcessEnv; stateRoot?: string } = {}) {
    this.env = options.env ?? process.env
    const configuredRoot = options.stateRoot ?? this.env[DEVBOX_STATE_ROOT]?.trim()
    this.stateRoot = resolveDevboxStateRoot(this.env, configuredRoot)
    this.profileRoot = join(this.stateRoot, 'profiles')
  }

  async start(profileId: string): Promise<unknown> {
    return this.withRetry(async () => (await this.runtime(profileId)).orchestrator.start())
  }

  status(profileId: string): Promise<unknown> {
    return this.withRetry(async () => (await this.runtime(profileId)).orchestrator.statusLive())
  }

  disable(profileId: string): Promise<unknown> { return this.withRetry(async () => (await this.runtime(profileId)).orchestrator.disable()).finally(() => bestEffortRemoveDevboxCredentialEnv(profileId, () => this.sshTarget(profileId).ssh)) }

  async launchTerminal(
    profileId: string,
    localPath: string,
    kind: 'terminal' | 'agent',
    command?: readonly string[]
  ): Promise<unknown> {
    await this.start(profileId)
    const value = await this.withRetry(async () => (await this.runtime(profileId)).orchestrator.launchTerminal(localPath, kind, command))
    return normalizeLaunchResult(value)
  }

  shellAttach(profileId: string, targetName?: string): Promise<DevboxShellAttachResult> { const target = this.sshTarget(profileId); return attachDevboxShell(profileId, targetName, target.profile.roots.remoteRoot, target.ssh, target.endpoint, undefined, target.profile.envFile) }

  shellNew(profileId: string, name?: string): Promise<DevboxShellAttachResult> { const target = this.sshTarget(profileId); return newDevboxShell(profileId, name, target.profile.roots.remoteRoot, target.ssh, target.endpoint, undefined, target.profile.envFile) }

  shellList(profileId: string): Promise<DevboxShellListResult> { const target = this.sshTarget(profileId); return listDevboxShellSessions(profileId, target.ssh) }

  shellKill(profileId: string, targetName: string): Promise<DevboxShellKillResult> { const target = this.sshTarget(profileId); return killDevboxShell(profileId, targetName, target.ssh) }

  shellKillAll(profileId: string): Promise<DevboxShellKillAllResult> { const target = this.sshTarget(profileId); return killAllDevboxShells(profileId, target.ssh).finally(() => bestEffortRemoveDevboxCredentialEnv(profileId, () => target.ssh)) }

  async launchPhi(
    profileId: string,
    localPath: string,
    sessionId: string,
    relayEpoch: string
  ): Promise<unknown> {
    await this.start(profileId)
    const value = await this.withRetry(async () =>
      (await this.runtime(profileId)).orchestrator.launchPhi(
        localPath,
        sessionId,
        relayEpoch as DevboxManagedBridgeSession['relayEpoch']
      )
    )
    return normalizeLaunchResult(value)
  }

  async runConsistent(profileId: string, spec: DevboxRunArgs['job']): Promise<unknown> {
    await this.start(profileId)
    return this.withRetry(async () => (await this.runtime(profileId)).orchestrator.runConsistent(spec))
  }

  async waitForJob(profileId: string, jobId: string): Promise<unknown> {
    return this.withRetry(async () => (await this.runtime(profileId)).orchestrator.waitForJob(jobId))
  }

  async openPort(
    profileId: string,
    remotePort: number,
    allowPublic: boolean,
    label?: string
  ): Promise<unknown> {
    await this.start(profileId)
    return this.withRetry(async () => (await this.runtime(profileId)).orchestrator.openPort(remotePort, allowPublic, label))
  }

  async jobStatus(profileId: string, jobId: string): Promise<unknown> {
    return this.withRetry(async () => (await this.runtime(profileId)).orchestrator.jobStatus(jobId))
  }

  async cancelJob(profileId: string, jobId: string): Promise<unknown> {
    return this.withRetry(async () => (await this.runtime(profileId)).orchestrator.cancelJob(jobId))
  }

  async tailJobLog(profileId: string, jobId: string, offset?: number, limit?: number): Promise<unknown> {
    return this.withRetry(async () => (await this.runtime(profileId)).orchestrator.tailJobLog(jobId, offset, limit))
  }

  async createProfile(input: ProfileCreateInput): Promise<ProfileCreateResult> {
    return createProfile(input, { profileRoot: this.profileRoot, env: this.env })
  }

  listProfiles(): DevboxProfileListResult {
    return listDevboxProfiles(this.profileRoot, this.stateRoot, this.env)
  }

  useProfile(profileId: string | undefined): DevboxProfileUseResult {
    return useDevboxProfile(this.profileRoot, this.stateRoot, this.env, profileId)
  }

  async setProfileEnvFile(profileId: string, envFile: string | undefined): Promise<DevboxProfileEnvFileResult> { const value = setDevboxProfileEnvFile(this.profileRoot, this.env, profileId, envFile); if (envFile === undefined) { await bestEffortRemoveDevboxCredentialEnv(profileId, () => this.sshTarget(profileId).ssh) } return value }

  showProfileEnvFile(profileId: string): DevboxProfileEnvFileResult { return showDevboxProfileEnvFile(this.profileRoot, this.env, profileId) }

  async preflight(profileId: string): Promise<DevboxPreflightResult> {
    return runPreflight(profileId, { profileRoot: this.profileRoot, env: this.env })
  }

  async dispose(): Promise<void> {
    const runtimes = [...this.profiles.values()]
    this.profiles.clear()
    await Promise.allSettled(runtimes.map((runtime) => runtime.dispose()))
  }

  private async runtime(profileId: string): Promise<ProfileRuntime> {
    const existing = this.profiles.get(profileId)
    if (existing) {
      return existing
    }
    const profileStore = this.store()
    const target = this.sshTarget(profileId)
    const { profile, endpoint, ssh } = target
    const identity = profile.sshTarget.identity
    const mutagen = await this.createMutagen(profileId)
    let factories: ReturnType<typeof makeSyncFactories> | undefined
    const getFactories = (): ReturnType<typeof makeSyncFactories> => {
      factories ??= makeSyncFactories(identity, mutagen, undefined, this.env)
      return factories
    }
    let supervisor: DevboxSyncSupervisor | null = null
    const adapters = createStandaloneDevboxAdapters({
      profileId,
      profileStore,
      stateRoot: this.stateRoot,
      endpoint,
      sshRunner: ssh,
      syncSupervisor: () => {
        if (!supervisor) {throw createDevboxError('operation_conflict', { context: { field: 'sync-supervisor' } })}
        return supervisor
      },
      env: this.env
    })
    const bridge = new DevboxBridgeCapabilityBroker()
    const orchestrator = new DevboxOrchestrator({
      profileId,
      profileStore,
      journalRoot: this.profileRoot,
      env: this.env,
      projectHost: adapters.projectHost,
      terminal: adapters.terminal,
      phi: adapters.phi,
      jobs: adapters.jobs,
      generation: adapters.generation,
      ports: adapters.ports,
      bridge,
      supervisorFactory: ({ profile, journal, onStatus }) => {
        supervisor = new DevboxSyncSupervisor({
          profileId: profile.id,
          requests: devboxSyncRequests(profile),
          journal,
          mutagenBackendFactory: getFactories().mutagenBackendFactory,
          rsyncBackendFactory: getFactories().rsyncBackendFactory,
          onStatus,
          onDisableCleanup: () => cleanupRemoteAgents(ssh, profile)
        })
        return supervisor
      }
    })
    const result = {
      profileStore,
      ssh,
      orchestrator,
      dispose: async () => orchestrator.dispose()
    }
    this.profiles.set(profileId, result)
    return result
  }

  private sshTarget(profileId: string): DevboxProfileSshTarget {
    return createDevboxProfileSshTarget(profileId, this.profileRoot, this.store())
  }

  private store(): DevboxProfileStore {
    return new DevboxProfileStore({ rootDir: this.profileRoot, env: this.env })
  }

  private async createMutagen(profileId: string): Promise<MutagenCli> {
    const binaryPath = await resolveMutagenBinary({ env: this.env })
    return new MutagenCli({
      profileId,
      binaryPath,
      dataDirectory: join(this.stateRoot, 'mutagen'),
      appDataRoot: this.stateRoot,
      environment: this.env
    })
  }

  private async withRetry<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await operation()
      } catch (error) {
        if (attempt >= DEVBOX_RETRY_LIMIT || !(isDevboxError(error) ? error.retryable : false)) {
          throw error
        }
      }
    }
  }
}

function isDevboxError(error: unknown): error is DevboxError {
  return typeof error === 'object' && error !== null && 'code' in error && 'retryable' in error
}

