import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createDevboxError } from '../shared/devbox-errors'
import type { DevboxProfileV1 } from '../shared/devbox-types'
import { commandExecFileAsync } from '../shared/exec'
import type { DevboxSshRunner, SshEndpoint } from '../shared/ssh-runner-types'
import { createSystemSshRunner } from '../ssh/system-ssh-runner'
import { shellEscape } from '../ssh/shell-escape'
import type {
  DevboxGenerationAdapter,
  DevboxPhiAdapter,
  DevboxPortAdapter,
  DevboxProjectHostAdapter,
  DevboxTerminalAdapter
} from './devbox-orchestrator-types'
import type { DevboxProfileStore } from './devbox-profile-store'
import { DevboxJobLogStore } from './devbox-job-logs'
import { DevboxJobSupervisor } from './devbox-job-supervisor'
import { DevboxJobTransport } from './devbox-job-transport'
import { DevboxGenerationAdapter as DevboxGenerationAdapterImpl } from './devbox-generation-adapter'
import {
  DevboxPortsAdapter,
  type DevboxPortForwarder
} from './devbox-ports-adapter'
import { DEVBOX_BRIDGE_CAPABILITY_ENV } from './devbox-bridge-dispatch'
import type { DevboxGenerationSync } from '../sync/devbox-workspace-generation-manager'
import type {
  DevboxSyncBackupHandle,
  DevboxSyncBackend,
  DevboxSyncConflict,
  DevboxSyncConflictStore,
  DevboxSyncCreateRequest,
  DevboxSyncSessionIdentity,
  DevboxSyncSessionStore
} from '../sync/devbox-sync-backend'
import { MutagenSyncBackend, type MutagenSyncBackendOptions } from '../sync/mutagen-sync-backend'
import { RsyncSyncBackend } from '../sync/rsync-sync-backend'
import { devboxSyncRequests } from './devbox-orchestrator-actions'
import type { MutagenCli } from '../sync/mutagen-cli'

export type DevboxSshRunnerFactory = (
  endpoint: SshEndpoint,
  profile: DevboxProfileV1 | null
) => DevboxSshRunner

export type DevboxStandaloneAdapters = {
  projectHost: DevboxProjectHostAdapter
  terminal: DevboxTerminalAdapter
  phi: DevboxPhiAdapter
  jobs: DevboxJobSupervisor
  generation: DevboxGenerationAdapter
  ports: DevboxPortAdapter
  syncRequests: (profile: DevboxProfileV1) => DevboxSyncCreateRequest[]
  mutagenBackendFactory: (request: DevboxSyncCreateRequest) => Promise<DevboxSyncBackend>
  rsyncBackendFactory: (request: DevboxSyncCreateRequest) => Promise<DevboxSyncBackend>
}

export type DevboxStandaloneAdapterOptions = {
  profileId: string
  profileStore: DevboxProfileStore
  stateRoot?: string
  env?: NodeJS.ProcessEnv
  /** A runner or a factory. Factories receive the resolved endpoint and profile. */
  sshRunner?: DevboxSshRunner | DevboxSshRunnerFactory
  sshRunnerFactory?: DevboxSshRunnerFactory
  /** Compatibility injection used by the standalone CLI. */
  ssh?: DevboxSshRunner
  /** Mutagen client supplied by the CLI when native sync is available. */
  mutagen?: MutagenCli
  /** Optional endpoint for an embedding application that has not loaded a profile yet. */
  sshEndpoint?: SshEndpoint
  endpoint?: SshEndpoint
  /** Injected seam for tests; otherwise the system OpenSSH port forwarder is used. */
  portForwarder?: DevboxPortForwarder
  /** Reuse the orchestrator's supervisor for generation leases when available. */
  syncSupervisor?: DevboxGenerationSync | (() => DevboxGenerationSync)
}

/**
 * Compose the standalone adapter set consumed by DevboxOrchestrator. This is
 * intentionally free of Electron, forca Store, or runtime services: all
 * remote work goes through system OpenSSH and all local state is below stateRoot.
 */
export function createStandaloneDevboxAdapters(
  options: DevboxStandaloneAdapterOptions
): DevboxStandaloneAdapters {
  const environment = options.env ?? process.env
  const stateRoot =
    options.stateRoot ??
    environment.DEVBOX_STATE_ROOT ??
    join(homedir(), '.local', 'state', 'devbox')
  const loaded = options.profileStore.loadProfile(options.profileId)
  const profile = loaded.status === 'loaded' ? loaded.profile : null
  const endpoint = options.sshEndpoint ?? options.endpoint ?? (profile ? endpointFor(profile) : null)
  const runner = resolveRunner(options, endpoint, profile)

  const projectHost: DevboxProjectHostAdapter = {
    async ensure({ profile: projectProfile, remotePath }) {
      const digest = createHash('sha256')
        .update(`${projectProfile.id}\0${remotePath}`)
        .digest('hex')
        .slice(0, 16)
      const executionHostId = `ssh:${projectProfile.sshTarget.targetId}`
      return {
        setupId: `devbox-${projectProfile.id}-${digest}`,
        executionHostId
      }
    }
  }

  const logs = new DevboxJobLogStore({
    rootDir: join(stateRoot, 'profiles', options.profileId, 'jobs', 'logs')
  })
  const jobs = new DevboxJobSupervisor({
    transport: new DevboxJobTransport({
      runner,
      profileId: options.profileId,
      logs
    }),
    logs
  })
  const generation = new DevboxGenerationAdapterImpl({
    profileId: options.profileId,
    profileStore: options.profileStore,
    generationsRoot: join(stateRoot, 'generations'),
    env: environment,
    syncSupervisor: options.syncSupervisor
  })
  const ports = new DevboxPortsAdapter({
    runner,
    endpoint: endpoint ?? undefined,
    forwarder: options.portForwarder
  })
  const syncStores = createSyncStores()
  const mutagenBackendFactory = async (request: DevboxSyncCreateRequest): Promise<DevboxSyncBackend> => {
    if (!options.mutagen) {
      throw createDevboxError('operation_conflict', { context: { field: 'mutagen-binary' } })
    }
    return new MutagenSyncBackend({
      profileId: options.profileId,
      cli: options.mutagen,
      sessionStore: syncStores.sessions,
      conflictStore: syncStores.conflicts,
      backupStore: syncStores.backups,
      remoteEndpoint: () => request.remoteRoot
    })
  }
  const rsyncBackendFactory = async (_request: DevboxSyncCreateRequest): Promise<DevboxSyncBackend> => {
    const commandRunner = async (_command: 'rsync', args: readonly string[]) => {
      try {
        const result = await commandExecFileAsync('rsync', args, { env: environment })
        return { exitCode: 0, stdout: result.stdout, stderr: result.stderr }
      } catch (error) {
        const failure = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string }
        return {
          exitCode: typeof failure.code === 'number' ? failure.code : 1,
          stdout: failure.stdout ?? '',
          stderr: failure.stderr ?? failure.message
        }
      }
    }
    return new RsyncSyncBackend({
      profileId: options.profileId,
      commandRunner,
      sessionStore: syncStores.sessions,
      conflictStore: syncStores.conflicts,
      backupStore: syncStores.backups
    })
  }
  const terminal: DevboxTerminalAdapter = {
    launch: async ({ profile: launchProfile, remoteCwd, command }) =>
      spawnInteractiveSsh(launchProfile, remoteCwd, command, undefined, environment)
  }
  const phi: DevboxPhiAdapter = {
    launch: async ({ profile: launchProfile, remoteCwd, capability }) =>
      spawnInteractiveSsh(launchProfile, remoteCwd, ['phi'], capability, environment)
  }
  return {
    projectHost,
    terminal,
    phi,
    jobs,
    generation,
    ports,
    syncRequests: devboxSyncRequests,
    mutagenBackendFactory,
    rsyncBackendFactory
  }
}

function createSyncStores(): {
  sessions: DevboxSyncSessionStore
  conflicts: DevboxSyncConflictStore
  backups: MutagenSyncBackendOptions['backupStore']
} {
  const sessions = new Map<string, DevboxSyncSessionIdentity>()
  const conflicts = new Map<string, DevboxSyncConflict>()
  const backups = new Map<string, DevboxSyncBackupHandle>()
  return {
    sessions: {
      list: () => [...sessions.values()],
      upsert: (session) => sessions.set(session.sessionId, session),
      remove: (session) => sessions.delete(session.sessionId)
    },
    conflicts: {
      list: () => [...conflicts.values()],
      remove: (conflictId) => conflicts.delete(conflictId)
    },
    backups: {
      create: async (conflict) => {
        const handle: DevboxSyncBackupHandle = {
          id: `devbox-backup-${conflict.conflictId}`,
          conflictId: conflict.conflictId,
          localHash: conflict.local.hash,
          remoteHash: conflict.remote.hash,
          createdAt: Date.now()
        }
        backups.set(handle.id, handle)
        return handle
      },
      has: async (handle) => backups.has(handle.id)
    }
  }
}

function endpointFor(profile: DevboxProfileV1): SshEndpoint {
  return {
    host: profile.sshTarget.identity.host,
    port: profile.sshTarget.identity.port,
    username: profile.sshTarget.identity.username
  }
}

function resolveRunner(
  options: DevboxStandaloneAdapterOptions,
  endpoint: SshEndpoint | null,
  profile: DevboxProfileV1 | null
): DevboxSshRunner {
  const supplied = options.ssh ?? options.sshRunner ?? options.sshRunnerFactory
  if (supplied) {
    return typeof supplied === 'function' ? supplied(endpoint ?? fallbackEndpoint(), profile) : supplied
  }
  if (endpoint) {
    return createSystemSshRunner(endpoint)
  }
  return blockedRunner
}

function fallbackEndpoint(): SshEndpoint {
  return { host: 'invalid', port: 22, username: 'invalid' }
}

const blockedRunner: DevboxSshRunner = {
  command: async () => {
    throw createDevboxError('operation_conflict', { context: { field: 'ssh-connection' } })
  },
  script: async () => {
    throw createDevboxError('operation_conflict', { context: { field: 'ssh-connection' } })
  }
}

function spawnInteractiveSsh(
  profile: DevboxProfileV1,
  remoteCwd: string,
  command: readonly string[] | undefined,
  capability: unknown,
  environment: NodeJS.ProcessEnv
): ChildProcess {
  const endpoint = endpointFor(profile)
  const remoteCommand = [
    'cd',
    shellEscape(remoteCwd),
    '&&',
    'exec',
    ...(command && command.length > 0 ? command.map(shellEscape) : ['$SHELL'])
  ].join(' ')
  const env = { ...environment }
  if (capability !== undefined) {
    env[DEVBOX_BRIDGE_CAPABILITY_ENV] = JSON.stringify(capability)
    delete env.ORCA_REMOTE_CLI_BIN_DIR
  }
  return spawn(
    'ssh',
    [
      '-t',
      '-p',
      String(endpoint.port),
      ...(endpoint.knownHostsFile
        ? ['-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${endpoint.knownHostsFile}`]
        : []),
      ...(endpoint.extraOptions ?? []),
      `${endpoint.username}@${endpoint.host}`,
      remoteCommand
    ],
    { env, stdio: 'inherit' }
  )
}

/** Compatibility alias for callers that used the old factory spelling. */
export const createDevboxAdapters = createStandaloneDevboxAdapters
