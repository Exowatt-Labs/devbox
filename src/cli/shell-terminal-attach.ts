import type { SshEndpoint } from '../shared/ssh-runner-types'
import { runSystemSshInteractive } from '../ssh/system-ssh-runner'
import { DEVBOX_VERSION } from './version'
import {
  buildAttachMarker,
  buildDetachMarker,
  writeTerminalMarker,
  type TerminalMarkerAttachInput,
  type TerminalMarkerDetachInput,
  type TerminalMarkerStream
} from './shell-terminal-marker'
import type { DevboxShellSessionIdentity } from './shell-sessions'

export type DevboxShellInteractiveOptions = {
  stream?: TerminalMarkerStream
  env?: NodeJS.ProcessEnv
  terminalMarkers?: boolean
  remoteForwards?: readonly string[]
  run?: typeof runSystemSshInteractive
}

export async function runDevboxShellInteractive(
  endpoint: SshEndpoint,
  remoteCommand: string,
  attachInput: TerminalMarkerAttachInput,
  options: DevboxShellInteractiveOptions = {}
): Promise<number> {
  const stream = options.stream ?? process.stdout
  const env = options.terminalMarkers === false
    ? { ...process.env, ...options.env, DEVBOX_TERMINAL_MARKERS: '0' }
    : options.env ?? process.env
  const detachInput: TerminalMarkerDetachInput = {
    profileId: attachInput.profileId,
    sessionName: attachInput.sessionName
  }
  let attachMarker: string | undefined
  try {
    attachMarker = buildAttachMarker(attachInput)
  } catch {
    // Marker emission is an optional host integration and must never block attach.
  }
  writeTerminalMarker(stream, attachMarker, env)
  try {
    const sshOptions = {
      ...(options.env === undefined ? {} : { env: options.env }),
      ...(options.remoteForwards === undefined ? {} : { remoteForwards: options.remoteForwards })
    }
    return await (options.run ?? runSystemSshInteractive)(endpoint, remoteCommand, sshOptions)
  } finally {
    let detachMarker: string | undefined
    try {
      detachMarker = buildDetachMarker(detachInput)
    } catch {
      // Detach remains best effort when the session identity is not representable.
    }
    writeTerminalMarker(stream, detachMarker, env)
  }
}

export function buildShellAttachMarkerInput(
  profileId: string,
  identity: DevboxShellSessionIdentity,
  endpoint: SshEndpoint,
  socketName: string | undefined,
  isPhi: boolean,
  remoteCwd: string | undefined
): TerminalMarkerAttachInput {
  return {
    profileId,
    sessionId: identity.id,
    sessionName: identity.sessionName,
    ...(identity.name === undefined || identity.name.length > 64 ? {} : { friendlyName: identity.name }),
    host: endpoint.host,
    port: endpoint.port,
    username: endpoint.username,
    ...(remoteCwd === undefined ? {} : { remoteCwd }),
    program: isPhi ? 'phi' : 'shell',
    ...(socketName === undefined ? {} : { tmuxSocket: socketName }),
    cliVersion: DEVBOX_VERSION
  }
}
