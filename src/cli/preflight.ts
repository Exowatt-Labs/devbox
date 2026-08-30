import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createSystemSshRunner } from '../ssh/system-ssh-runner'
import { createDevboxError } from '../shared/devbox-errors'
import { commandExecFileAsync } from '../shared/exec'
import {
  DevboxPreflight,
  type DevboxExecRequest,
  type DevboxExecResult,
  type DevboxPreflightResult
} from '../core/devbox-preflight'
import { DevboxProfileStore } from '../core/devbox-profile-store'

export async function runPreflight(
  profileId: string,
  options: { profileRoot: string; env: NodeJS.ProcessEnv }
): Promise<DevboxPreflightResult> {
  const store = new DevboxProfileStore({ rootDir: options.profileRoot, env: options.env })
  const loaded = store.loadProfile(profileId)
  if (loaded.status !== 'loaded') {
    throw 'error' in loaded ? loaded.error : createDevboxError('profile_not_found')
  }
  const identity = loaded.profile.sshTarget.identity
  const knownHostsFile = join(options.profileRoot, profileId, 'known_hosts')
  const ssh = createSystemSshRunner({
    host: identity.host,
    port: identity.port,
    username: identity.username,
    ...(existsSync(knownHostsFile) ? { knownHostsFile } : {})
  })
  const remoteExec = async (request: {
    command: string
    args: readonly string[]
    signal?: AbortSignal
  }) => {
    try {
      const stdout = await ssh.command(
        [request.command, ...request.args].map(shellQuote).join(' '),
        30_000
      )
      return { exitCode: 0, stdout, stderr: '', identity }
    } catch (error) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
        identity
      }
    }
  }
  return new DevboxPreflight(loaded.profile, {
    remoteExec,
    localExec,
    clock: Date.now
  }).run()
}

export async function localExec(request: DevboxExecRequest): Promise<DevboxExecResult> {
  try {
    const result = await commandExecFileAsync(request.command, request.args, {
      signal: request.signal
    })
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr }
  } catch (error) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error)
    }
  }
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}
