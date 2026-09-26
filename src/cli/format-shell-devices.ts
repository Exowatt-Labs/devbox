import {
  asRecord,
  formatShellTimestamp,
  section,
  stringValue,
  table,
  type FormatRecord,
  type StageStatus
} from './format-sections'
import type { Presentation } from './presentation'

export type ShellDevicesStageRendering = {
  body: string[]
  status: StageStatus
  title?: string
}

export function renderShellDevicesStage(
  presentation: Presentation,
  command: string,
  record: FormatRecord
): ShellDevicesStageRendering {
  if (command === 'shell rm --unattached --all-devices') {
    return renderCleanup(presentation, record)
  }
  return renderList(presentation, record)
}

function renderList(presentation: Presentation, record: FormatRecord): ShellDevicesStageRendering {
  const devices = Array.isArray(record.devices) ? record.devices.map(asRecord) : []
  const body = devices.map((device) => renderDevice(presentation, device, record))
  const count = typeof record.sessionCount === 'number' ? record.sessionCount : 0
  const mostRecent = asRecord(record.mostRecent)
  const recent = typeof mostRecent.id === 'number'
    ? `most recent #${mostRecent.id}${typeof mostRecent.name === 'string' ? ` (${mostRecent.name})` : ''} on ${stringValue(mostRecent.device)}/${stringValue(mostRecent.profileId)}`
    : 'no sessions'
  body.push(presentation.wrap('Attach: db shell <id-or-name> [--device <name>] · cleanup: db shell rm --unattached [--device <name>|--all-devices]').map((line) => presentation.style(line, 'muted')).join('\n'))
  const summary = count > 0
    ? `${count} shell session${count === 1 ? '' : 's'} on ${devices.length} device${devices.length === 1 ? '' : 's'} · ${recent}`
    : `No shell sessions on ${devices.length} device${devices.length === 1 ? '' : 's'}`
  return {
    title: `Devbox shell sessions · ${devices.length} device${devices.length === 1 ? '' : 's'}`,
    body,
    status: { kind: count > 0 ? 'success' : 'muted', message: presentation.wrap(summary).join('\n') }
  }
}

function renderDevice(
  presentation: Presentation,
  device: FormatRecord,
  record: FormatRecord
): string {
  const name = stringValue(device.device)
  const host = stringValue(device.host)
  const port = typeof device.port === 'number' && device.port !== 22 ? `:${device.port}` : ''
  const username = stringValue(device.username)
  const profiles = Array.isArray(device.profiles) ? device.profiles.map(asRecord) : []
  const profileText = profiles.map((profile) => `${stringValue(profile.profileId)}${profile.default === true ? ' (default)' : ''}`).join(', ')
  const header = `${name}  ${username}@${host}${port}  · profiles: ${profileText || 'none'}`
  const sessions = profiles.flatMap((profile) => {
    if (profile.reachable !== true || !Array.isArray(profile.sessions)) {return []}
    return profile.sessions.map((session) => ({ ...asRecord(session), profileId: profile.profileId }))
  })
  const pieces: string[] = []
  const unreachable = profiles
    .filter((profile) => profile.reachable !== true)
    .flatMap((profile) => presentation.wrap(`profile ${stringValue(profile.profileId)}: unreachable — ${stringValue(profile.error, 'unreachable')}`).map((line) => presentation.style(line, 'muted')))
  pieces.push(...unreachable)
  if (sessions.length === 0) {
    pieces.push(presentation.emptyState('No shell sessions.'))
  } else {
    pieces.push(table(presentation, {
      rows: sessions,
      columns: [
        {
          header: 'ID',
          get: (session) => `${isMostRecent(session, record) ? '* ' : '  '}${stringValue(session.id)}`,
          priority: 10
        },
        { key: 'name', header: 'NAME', optional: true, priority: 7 },
        { key: 'profileId', header: 'PROFILE', priority: 8 },
        { key: 'created', header: 'CREATED (UTC)', format: (value) => formatShellTimestamp(value), priority: 9 },
        {
          header: 'STATUS',
          get: (session) => session.attached === true
            ? presentation.style('LIVE', 'success')
            : presentation.style('idle', 'muted'),
          optional: true,
          priority: 8
        },
        { key: 'lastUsed', header: 'LAST USED (UTC)', format: (value) => formatShellTimestamp(value), optional: true, priority: 4 },
        {
          header: 'COMMAND/TITLE',
          get: (session) => [stringValue(session.currentCommand, 'unknown'), stringValue(session.currentTitle, '')]
            .filter((part) => part.length > 0).join(' / '),
          optional: true,
          priority: 1
        }
      ],
      gap: 2,
      headerStyle: 'section'
    }))
  }
  const content = pieces.join('\n')
  return `${presentation.wrap(header).map((line) => presentation.section(line)).join('\n')}\n${section(presentation, 'Sessions', content)}`
}

function isMostRecent(session: FormatRecord, record: FormatRecord): boolean {
  const recent = asRecord(record.mostRecent)
  return recent.profileId === session.profileId && recent.id === session.id
}

function renderCleanup(presentation: Presentation, record: FormatRecord): ShellDevicesStageRendering {
  const devices = Array.isArray(record.devices) ? record.devices.map(asRecord) : []
  const body = devices.map((device) => {
    const profiles = Array.isArray(device.profiles) ? device.profiles.map(asRecord) : []
    const reachable = profiles.filter((profile) => profile.reachable === true)
    const count = reachable.reduce((sum, profile) => sum + (typeof profile.count === 'number' ? profile.count : 0), 0)
    const sessions = reachable.flatMap((profile) => Array.isArray(profile.sessions) ? profile.sessions.map(String) : [])
    const lines = [presentation.wrap(`${stringValue(device.device)}: ${count} closed${sessions.length > 0 ? ` (${sessions.join(', ')})` : ''}`).join('\n')]
    for (const profile of profiles.filter((item) => item.reachable !== true)) {
      lines.push(...presentation.wrap(`profile ${stringValue(profile.profileId)}: unreachable — ${stringValue(profile.error, 'unreachable')}`).map((line) => presentation.style(line, 'muted')))
    }
    return lines.join('\n')
  })
  const count = typeof record.count === 'number' ? record.count : 0
  const summary = `${count} detached shell session${count === 1 ? '' : 's'} closed on ${devices.length} device${devices.length === 1 ? '' : 's'}`
  return {
    title: 'Devbox shell rm --unattached --all-devices',
    body,
    status: { kind: 'success', message: presentation.wrap(summary).join('\n') }
  }
}
