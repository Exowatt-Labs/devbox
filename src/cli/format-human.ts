import {
  asRecord,
  commandTitle,
  formatShellTimestamp,
  keyValue,
  resultStatus,
  roamingSection,
  renderResult,
  section,
  stringValue,
  syncSection,
  table
} from './format-sections'
import { renderDevboxShellReconnectAll } from './format-shell'
import { renderPasteStage } from './format-paste'
import { renderProfileCreateStage } from './format-profile-create'
import { createPresentation, type PresentationOptions } from './presentation'

export function formatDevboxStage(
  value: unknown,
  operationId: string,
  command: string,
  options: PresentationOptions = {}
): string {
  const presentation = createPresentation(options)
  const record = asRecord(value)
  const body: string[] = []
  let title = commandTitle(command)
  let status = resultStatus(record, command)
  let trailing: string | undefined

  if (['pair', 'status', 'disable', 'sync'].includes(command)) {
    title = command === 'status' ? 'Devbox profile status' : `Devbox ${command}`
    body.push(keyValue(presentation, 'Profile', {
      profile: stringValue(record.profileId),
      state: stringValue(record.state),
      generationId: stringValue(record.generationId, 'none')
    }))
    const sync = asRecord(record.sync)
    if (Object.keys(sync).length > 0) {body.push(syncSection(presentation, sync))}
    const roaming = asRecord(record.gitRoaming)
    if (Object.keys(roaming).length > 0) {body.push(roamingSection(presentation, roaming))}
  } else if (command === 'handoff') {
    body.push(keyValue(presentation, 'Handoff', {
      profile: stringValue(record.profileId),
      owner: stringValue(record.owner),
      target: stringValue(record.targetOwner),
      transition: stringValue(record.transition),
      elapsedMs: stringValue(record.elapsedMs)
    }))
  } else if (command === 'run') {
    const job = asRecord(record.job)
    body.push(keyValue(presentation, 'Run', {
      attached: record.attached === true ? 'yes' : 'no',
      jobId: stringValue(job.id),
      jobStatus: stringValue(job.status),
      generationId: stringValue(record.generationId, 'unknown')
    }))
    if (Array.isArray(job.command) && job.command.length > 0) {
      body.push(section(presentation, 'Command', job.command.join(' ')))
    }
  } else if (command === 'jobs status' || command === 'jobs cancel') {
    const jobId = command === 'jobs status' ? record.id : record.jobId ?? record.id
    body.push(keyValue(presentation, 'Job', {
      jobId: stringValue(jobId),
      status: stringValue(record.status, command === 'jobs cancel' ? 'cancelled' : 'unknown')
    }))
  } else if (command === 'jobs log') {
    const text = typeof record.text === 'string' ? record.text : ''
    body.push(
      keyValue(presentation, 'Job', { jobId: stringValue(record.jobId) }),
      section(presentation, 'Output', text || presentation.emptyState('No log output.'))
    )
    status = text
      ? { kind: 'success', message: 'Job log available' }
      : { kind: 'muted', message: 'Job log is empty' }
  } else if (command === 'profile list') {
    const profiles = Array.isArray(record.profiles) ? record.profiles.map(asRecord) : []
    title = 'Devbox profiles'
    status = profiles.length > 0
      ? { kind: 'success', message: `${profiles.length} profile${profiles.length === 1 ? '' : 's'} available` }
      : { kind: 'muted', message: 'No profiles configured' }
    body.push(keyValue(presentation, 'Selection', {
      default: stringValue(record.defaultProfile, 'none')
    }))
    if (profiles.length === 0) {
      body.push(presentation.emptyState('No profiles configured.'))
    } else {
      body.push(section(
        presentation,
        'Profiles',
        table(presentation, {
          rows: profiles,
          columns: [
            {
              header: 'ID',
              get: (profile) => `${profile.id === record.defaultProfile ? '* ' : '  '}${stringValue(profile.id)}`,
              priority: 10
            },
            { key: 'username', header: 'USER', priority: 9 },
            { key: 'host', header: 'HOST', priority: 8 },
            { key: 'displayName', header: 'NAME', optional: true, priority: 5 },
            { key: 'localRoot', header: 'LOCAL ROOT', optional: true, priority: 2 },
            { key: 'remoteRoot', header: 'REMOTE ROOT', optional: true, priority: 1 }
          ],
          gap: 2,
          headerStyle: 'section'
        })
      ))
    }
  } else if (command === 'profile use') {
    body.push(keyValue(presentation, 'Selection', {
      default: stringValue(record.defaultProfile, 'none')
    }))
    status = {
      kind: 'success',
      message: record.defaultProfile ? 'Default profile updated' : 'Default profile cleared'
    }
  } else if (command.startsWith('profile env-file')) {
    body.push(keyValue(presentation, 'Credential env-file', {
      profile: stringValue(record.profileId),
      path: stringValue(record.envFile, 'none')
    }))
    status = {
      kind: 'success',
      message: record.envFile ? 'Credential env-file updated' : 'Credential env-file cleared'
    }
  } else if (command.startsWith('profile shell-dir')) {
    body.push(keyValue(presentation, 'Shell directory', {
      profile: stringValue(record.profileId),
      path: stringValue(record.shellDir, 'none')
    }))
    status = {
      kind: 'success',
      message: record.shellDir ? 'Default shell directory updated' : 'Default shell directory cleared'
    }
  } else if (command.startsWith('profile sync-max-entry-count')) {
    body.push(keyValue(presentation, 'Synchronization setting', {
      profile: stringValue(record.profileId),
      maxEntryCount: stringValue(record.maxEntryCount)
    }))
    status = { kind: 'success', message: 'Synchronization entry cap updated' }
  } else if (command.startsWith('profile sync-watch-polling-interval')) {
    body.push(keyValue(presentation, 'Synchronization setting', { profile: stringValue(record.profileId), override: typeof record.watchPollingIntervalSeconds === 'number' ? `${record.watchPollingIntervalSeconds}s` : 'none (default)', effective: `${stringValue(record.effectiveWatchPollingIntervalSeconds)}s` }))
    status = { kind: 'success', message: 'Watch polling interval updated' }
    trailing = 'Only new Mutagen sessions use this interval; disable and pair to recreate an existing session. The full configured tree and entry cap are unchanged.'
  } else if (command.startsWith('profile ignore')) {
    const patterns = Array.isArray(record.patterns) ? record.patterns.map(asRecord) : []
    body.push(keyValue(presentation, 'Ignore rules', {
      profile: stringValue(record.profileId),
      action: stringValue(record.action),
      requiresRePair: record.requiresRePair === true ? 'yes' : 'no'
    }))
    body.push(patterns.length > 0
      ? section(
        presentation,
        'Patterns',
        table(presentation, {
          rows: patterns,
          columns: [
            { key: 'pattern', header: 'PATTERN', priority: 8, minWidth: 7 },
            { key: 'rootClass', header: 'ROOT CLASS', priority: 5, optional: true, minWidth: 9 }
          ],
          gap: 2,
          headerStyle: 'section'
        })
      )
      : presentation.emptyState('No profile ignore patterns.'))
    if (typeof record.message === 'string' && record.message) {
      body.push(section(presentation, 'Note', record.message))
    }
    status = record.requiresRePair === true
      ? { kind: 'warning', message: 'Ignore rules updated; re-pair required' }
      : { kind: 'success', message: 'Ignore rules updated' }
  } else if (command.startsWith('profile credentials')) {
    const roots = Array.isArray(record.roots) ? record.roots.map(asRecord) : []
    const enabled = record.enabled === true
    body.push(keyValue(presentation, 'Credential roaming', {
      profile: stringValue(record.profileId),
      enabled: enabled ? 'yes' : 'no',
      roots: String(roots.length)
    }))
    if (enabled && roots.length > 0) {
      body.push(section(presentation, 'Roots', roots.map((root) => `${stringValue(root.id)}: ${stringValue(root.localRoot)} -> ${stringValue(root.remoteRoot)} · excludes ${Array.isArray(root.excludes) ? root.excludes.join(', ') : 'none'}`).join('\n')))
    } else {
      body.push(presentation.emptyState(enabled ? 'No credential roots configured.' : 'Credential roaming is disabled.'))
    }
    status = { kind: enabled ? 'success' : 'muted', message: enabled ? 'Credential roaming enabled' : 'Credential roaming disabled' }
    if (command === 'profile credentials enable' && enabled) {
      trailing = record.updatedExistingRoot === true
        ? `Run: devbox disable --profile ${stringValue(record.profileId)} && devbox sync --profile ${stringValue(record.profileId)}`
        : `Run: devbox sync --profile ${stringValue(record.profileId)}`
    }
  } else if (command.startsWith('profile paste')) {
    const rendered = renderPasteStage(presentation, command, record)
    body.push(...rendered.body)
    status = rendered.status
    trailing = rendered.trailing
  } else if (command === 'profile create') {
    const rendered = renderProfileCreateStage(presentation, record)
    body.push(...rendered.body)
    status = rendered.status
  } else if (command === 'ports open') {
    body.push(keyValue(presentation, 'Forwarded port', {
      profile: stringValue(record.profileId),
      localPort: stringValue(record.localPort),
      remotePort: stringValue(record.remotePort),
      address: stringValue(record.address, 'localhost')
    }))
  } else if (command === 'shell ls') {
    const sessions = Array.isArray(record.sessions) ? record.sessions.map(asRecord) : []
    title = 'Devbox shell sessions'
    body.push(keyValue(presentation, 'Profile', { profile: stringValue(record.profileId) }))
    status = sessions.length > 0
      ? { kind: 'success', message: `${sessions.length} shell session${sessions.length === 1 ? '' : 's'} · most recent #${stringValue(record.mostRecentId, 'none')}` }
      : { kind: 'muted', message: 'No shell sessions' }
    if (sessions.length === 0) {
      body.push(presentation.emptyState('No shell sessions.'))
    } else {
      body.push(section(
        presentation,
        'Sessions',
        table(presentation, {
          rows: sessions,
          columns: [
            {
              header: 'ID',
              get: (session) => `${session.mostRecent === true ? '* ' : '  '}${stringValue(session.id)}`,
              priority: 10
            },
            { key: 'name', header: 'NAME', optional: true, priority: 7 },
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
              get: (session) => [
                stringValue(session.currentCommand, 'unknown'),
                stringValue(session.currentTitle, '')
              ].filter((part) => part.length > 0).join(' / '),
              optional: true,
              priority: 1
            }
          ],
          gap: 2,
          headerStyle: 'section'
        })
      ))
    }
  } else if (command === 'shell reconnect --all') {
    const rendered = renderDevboxShellReconnectAll(presentation, record)
    title = rendered.title
    status = rendered.status
    body.push(...rendered.body)
    trailing = rendered.trailing
  } else if (command === 'shell rm' || command === 'shell rm --all' || command === 'shell rm --unattached') {
    const bulk = command !== 'shell rm'
    body.push(keyValue(
      presentation,
      bulk ? 'Shell sessions' : 'Shell session',
      bulk
        ? {
          profile: stringValue(record.profileId),
          sessions: stringValue(record.count, '0'),
          killed: record.killed === true ? 'yes' : 'no'
        }
        : {
          profile: stringValue(record.profileId),
          session: stringValue(record.sessionName),
          killed: record.killed === true ? 'yes' : 'no'
        }
    ))
    status = record.killed === true
      ? { kind: 'success', message: bulk ? 'Shell sessions closed' : 'Shell session closed' }
      : { kind: 'warning', message: bulk ? 'Shell sessions were not closed' : 'Shell session was not closed' }
  } else if (Object.keys(record).length === 0) {
    body.push(presentation.emptyState('Operation completed without additional details.'))
    status = { kind: 'success', message: 'Operation completed' }
  } else {
    const entries = ['id', 'state', 'status', 'knownHostsFile']
      .filter((key) => record[key] !== undefined)
      .map((key) => ({ key, value: record[key] }))
    body.push(entries.length > 0
      ? section(presentation, 'Result', presentation.keyValue(entries))
      : presentation.emptyState('Operation completed without displayable details.'))
  }

  return renderResult(presentation, title, status, body, operationId, trailing)
}

