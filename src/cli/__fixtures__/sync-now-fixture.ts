import type { DevboxProfileV1 } from '../../shared/devbox-types'

/**
 * `db sync` test fixtures shaped like the real `mutagen sync list --template '{{json .}}'`
 * output on Felipe's Mac (Mutagen 0.18.1): exodell (exowatt + roam workspace, credentials,
 * paste), macmini (running, not paused), and the AWS devbox (devbox + label-only phi-sessions).
 */
export const HOME = '/Users/felipearce'
export const PASTE_ROOT = '/var/folders/54/k6_zvnsn1sn16_5nm3tb75r80000gp/T'

type SessionInput = {
  id: string
  profile: string
  rootClass?: string
  local: string
  user: string
  host: string
  remote: string
  paused?: boolean
  status?: string
  port?: number
}

const endpointConfig = { ignore: {}, symlink: {}, watch: {}, permissions: {}, compression: {} }

export function sessionJson(input: SessionInput): Record<string, unknown> {
  const paused = input.paused ?? true
  const status = input.status ?? 'disconnected'
  const connected = !paused && status !== 'disconnected' && !status.startsWith('connecting')
  const labels: Record<string, string> = { 'devbox-backend': 'mutagen', 'devbox-profile': input.profile }
  if (input.rootClass !== undefined) {
    labels['devbox-root-class'] = input.rootClass
    labels['devbox-session'] = `${input.profile}-${input.rootClass}`
  }
  return {
    identifier: input.id,
    version: 1,
    creationTime: '2026-09-23T18:13:17.524097Z',
    creatingVersion: '0.18.1',
    alpha: { protocol: 'local', path: input.local, ...endpointConfig, connected, ...(connected ? { scanned: false } : {}) },
    beta: { protocol: 'ssh', user: input.user, host: input.host, ...(input.port === undefined ? {} : { port: input.port }), path: input.remote, ...endpointConfig, connected, ...(connected ? { scanned: false } : {}) },
    mode: 'two-way-safe',
    maxEntryCount: 2_000_000,
    stageMode: 'neighboring',
    ...endpointConfig,
    name: input.rootClass === undefined ? `devbox-${input.profile}` : `devbox-${input.rootClass}-${input.profile}-${input.rootClass}`,
    labels,
    paused,
    status
  }
}

const EXODELL = { user: 'felipe', host: '100.115.247.85' }
const MACMINI = { user: 'felipearce', host: '100.112.175.26' }
const AWS = { user: 'farce', host: 'devbox' }

export const REAL_SESSIONS: Record<string, unknown>[] = [
  sessionJson({ id: 'sync_exowatt_decl', profile: 'exowatt', rootClass: 'portable-declarative', local: `${HOME}/exowatt`, ...EXODELL, remote: '/home/felipe/exowatt' }),
  sessionJson({ id: 'sync_exowatt_work', profile: 'exowatt', rootClass: 'portable-working', local: `${HOME}/exowatt`, ...EXODELL, remote: '/home/felipe/exowatt' }),
  sessionJson({ id: 'sync_roam_decl', profile: 'roam', rootClass: 'portable-declarative', local: `${HOME}/scratch/roam`, ...EXODELL, remote: '/home/felipe/roam' }),
  sessionJson({ id: 'sync_roam_work', profile: 'roam', rootClass: 'portable-working', local: `${HOME}/scratch/roam`, ...EXODELL, remote: '/home/felipe/roam' }),
  sessionJson({ id: 'sync_roam_creds', profile: 'roam', rootClass: 'credentials', local: `${HOME}/.mcp-auth`, ...EXODELL, remote: '/home/felipe/.mcp-auth' }),
  sessionJson({ id: 'sync_roam_paste', profile: 'roam', rootClass: 'paste', local: PASTE_ROOT, ...EXODELL, remote: PASTE_ROOT }),
  sessionJson({ id: 'sync_macmini_decl', profile: 'macmini', rootClass: 'portable-declarative', local: `${HOME}/exowatt`, ...MACMINI, remote: '/Users/felipearce/exowatt', paused: false, status: 'scanning' }),
  sessionJson({ id: 'sync_macmini_work', profile: 'macmini', rootClass: 'portable-working', local: `${HOME}/exowatt`, ...MACMINI, remote: '/Users/felipearce/exowatt', paused: false, status: 'scanning' }),
  sessionJson({ id: 'sync_devbox_decl', profile: 'devbox', rootClass: 'portable-declarative', local: `${HOME}/exowatt`, ...AWS, remote: '/home/farce/exowatt' }),
  sessionJson({ id: 'sync_devbox_work', profile: 'devbox', rootClass: 'portable-working', local: `${HOME}/exowatt`, ...AWS, remote: '/home/farce/exowatt' }),
  sessionJson({ id: 'sync_phi', profile: 'phi-sessions', local: `${HOME}/.pi/agent/session-sync`, ...AWS, remote: '/home/farce/.pi/agent/session-sync' })
]

export const DEVBOXES_CLI = `${HOME}/.local/bin/devbox`

export function fixtureProfile(id: string, identity: { user: string; host: string; port?: number }, extra: { device?: string; proxyCommand?: string } = {}): DevboxProfileV1 {
  return {
    schemaVersion: 3,
    id,
    displayName: id,
    ...(extra.device === undefined ? {} : { device: extra.device }),
    sshTarget: {
      targetId: `devbox-${id}`,
      identity: { host: identity.host, port: identity.port ?? 22, username: identity.user, hostKeyFingerprint: 'SHA256:abc' },
      ...(extra.proxyCommand === undefined ? {} : { proxyCommand: extra.proxyCommand })
    },
    roots: { localRoot: `${HOME}/exowatt`, remoteRoot: `/home/${identity.user}/exowatt` },
    pathMap: [],
    toolchain: { lockId: 'toolchain', lockSha256: 'a'.repeat(64) },
    sync: { classes: [{ id: 'working', kind: 'portable-working', backend: 'mutagen', mode: 'two-way-safe', excludes: [] }], defaultClassId: 'working', excludes: [] },
    credentials: [],
    defaultAuthority: 'local',
    projectDefaults: { remoteTerminals: true, remoteAgents: true, remoteAutomations: true },
    featureDefaults: { detachedJobs: true, closedSessionHistory: true },
    slo: { syncLagTargetMs: 1, reconnectTargetMs: 1, operationRecoveryTargetMs: 1, offlineEdits: 'warn' }
  }
}

export const PROFILES: DevboxProfileV1[] = [
  fixtureProfile('exowatt', EXODELL, { device: 'exodell' }),
  fixtureProfile('roam', EXODELL),
  fixtureProfile('macmini', MACMINI, { device: 'macmini' }),
  fixtureProfile('devbox', AWS, { device: 'aws', proxyCommand: `${DEVBOXES_CLI} proxy` })
]

export const MACHINE_KEYS = {
  exodell: 'felipe@100.115.247.85:22',
  macmini: 'felipearce@100.112.175.26:22',
  aws: 'farce@devbox:22'
} as const
