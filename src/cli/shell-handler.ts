import { CliArgumentError } from './args'
import { formatDevboxStage, printDevboxResult } from './format'
import { operationKey } from './operations'
import { parseDevboxShellCommand } from './shell-command'
import type { HandlerContext } from './handlers'

export async function handleShell({ flags, service, positionalArgs, rawArgs, json, cwd, profileSelection }: HandlerContext): Promise<void> {
  if (rawArgs && rawArgs.length > 0) {
    throw new CliArgumentError('devbox shell does not accept passthrough arguments; use a shell verb or target.')
  }
  const command = parseDevboxShellCommand(positionalArgs ?? [], flags)
  const profileId = selectedProfile(flags)
  const explicit = isExplicitSelection(profileSelection, flags)

  if (command.verb === 'list') {
    const value = explicit ? await service.shellList(requiredProfile(flags)) : await service.shellListAll()
    printShellResult('shell ls', 'shell.list', value, flags, json)
    return
  }
  if (command.verb === 'remove') {
    if (command.all) {
      const value = await service.shellKillAll(requiredProfile(flags))
      printShellResult('shell rm --all', 'shell.kill-all', value, flags, json)
      return
    }
    if (command.unattached) {
      if (command.allDevices) {
        const value = await service.shellKillUnattachedAll()
        printShellResult('shell rm --unattached --all-devices', 'shell.kill-unattached-all', value, flags, json)
        return
      }
      const value = await service.shellKillUnattached(requiredProfile(flags))
      const enriched = !json && !explicit ? await addDetachedHint(value, service, profileId) : value
      printShellResult('shell rm --unattached', 'shell.kill-unattached', enriched, flags, json)
      return
    }
    if (command.target === 'this') {
      let value
      try {
        value = await service.shellKillCurrent(profileId)
      } catch {
        throw new Error('devbox shell rm this must run inside a devbox shell (TMUX is not set)')
      }
      printShellResult('shell rm', 'shell.kill', value, flags, json)
      return
    }
    const located = !explicit && command.target !== undefined
      ? await service.shellLocate(command.target, profileId)
      : undefined
    writeLocationNote(located?.note, json)
    const targetProfile = located?.profileId ?? requiredProfile(flags)
    const value = await service.shellKill(targetProfile, command.target!)
    printShellResult('shell rm', 'shell.kill', value, flags, json)
    return
  }
  if (command.verb === 'resume') {
    const value = await service.shellResume(requiredProfile(flags), !json, !command.noReconnect, !command.noLoginRelay)
    process.exitCode = value.exitCode
    return
  }
  if (command.verb === 'reconnect-all') {
    const value = await service.shellReconnectAll(requiredProfile(flags), {
      cwd,
      dryRun: command.dryRun,
      worktreeOverride: command.worktree,
      allowHere: !json && process.stdout.isTTY === true
    })
    printShellResult('shell reconnect --all', 'shell.reconnect-all', value, flags, json)
    if (!json && !command.dryRun) {
      const hereRow = value.rows.find((row) => row.action === 'here')
      if (hereRow !== undefined && hereRow.status !== 'failed') {
        const attached = await service.shellAttach(requiredProfile(flags), String(hereRow.id), true, true)
        process.exitCode = attached.exitCode
      }
    }
    return
  }
  const located = !explicit && command.verb === 'attach' && command.target !== undefined
    ? await service.shellLocate(command.target, profileId)
    : undefined
  writeLocationNote(located?.note, json)
  const targetProfile = located?.profileId ?? requiredProfile(flags)
  const value = command.verb === 'new'
    ? await service.shellNew(targetProfile, command.name, command.cwd, !json, !command.noReconnect, !command.noLoginRelay)
    : await service.shellAttach(targetProfile, command.target, !json, !command.noReconnect, !command.noLoginRelay)
  process.exitCode = value.exitCode
}

function selectedProfile(flags: ReadonlyMap<string, string | boolean>): string | undefined {
  const value = flags.get('profile')
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function requiredProfile(flags: ReadonlyMap<string, string | boolean>): string {
  const value = selectedProfile(flags)
  if (value !== undefined) {return value}
  throw new CliArgumentError('Missing required --profile')
}

function isExplicitSelection(
  selection: HandlerContext['profileSelection'],
  flags: ReadonlyMap<string, string | boolean>
): boolean {
  if (selection !== undefined) {
    return selection.source === 'explicit' || selection.source === 'environment'
  }
  return typeof flags.get('profile') === 'string' || typeof flags.get('device') === 'string'
}

async function addDetachedHint(
  value: unknown,
  service: HandlerContext['service'],
  selectedProfileId: string | undefined
): Promise<unknown> {
  try {
    const all = await service.shellListAll()
    const selectedDevice = all.devices.find((device) => device.profiles.some((profile) => profile.profileId === selectedProfileId))?.device
    const otherDevices = all.devices.filter((device) => device.device !== selectedDevice)
    const parts = otherDevices.flatMap((device) => device.profiles
      .filter((profile) => profile.reachable)
      .map((profile) => {
        const detached = profile.sessions.filter((session) => !session.attached).length
        return detached > 0 ? `${device.device}/${profile.profileId}: ${detached} detached` : undefined
      })
      .filter((part): part is string => part !== undefined))
    if (parts.length === 0) {return value}
    const device = otherDevices.find((candidate) => candidate.profiles.some((profile) => profile.sessions.some((session) => !session.attached)))?.device
    const command = device === undefined
      ? 'db shell rm --unattached --all-devices'
      : `db shell rm --unattached --device ${device}`
    return { ...(value as Record<string, unknown>), detachedHint: `${parts.join(' · ')} · ${command}` }
  } catch {
    return value
  }
}

function writeLocationNote(note: string | undefined, json: boolean): void {
  if (note === undefined || json) {return}
  try { process.stderr.write(`${note}\n`) } catch { /* best effort */ }
}

function printShellResult(
  command: string,
  operation: string,
  value: unknown,
  flags: Map<string, string | boolean>,
  json: boolean
): void {
  const key = flags.get('operation-key')
  const explicit = typeof key === 'string' && key.length > 0 ? key : undefined
  printDevboxResult(command, operation, value, operationKey(operation, value, explicit), json, formatDevboxStage)
}
