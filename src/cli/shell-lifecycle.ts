import type { DevboxSshRunner } from '../shared/ssh-runner-types'
import {
  DEVBOX_SHELL_SESSION_ID_PATTERN,
  allocateDevboxShellId,
  buildDevboxShellSessionName,
  parseDevboxLegacyShellSessionName,
  parseDevboxShellSessionLine,
  sanitizeDevboxShellComponent,
  selectMostRecentDevboxShellSession
} from './shell-sessions'
import type {
  DevboxLegacyShellSessionIdentity,
  DevboxShellSession,
  DevboxShellSessionIdentity
} from './shell-sessions'
import { buildDevboxShellListCommand, devboxShellSocketName, type DevboxShellSocket } from './shell-tmux'

export type OwnedCanonicalShell = {
  canonical: true
  session: DevboxShellSession
  socketName: DevboxShellSocket
}

export type OwnedLegacyShell = {
  canonical: false
  session: DevboxLegacyShellSessionIdentity
  socketName: DevboxShellSocket
}

export type OwnedShell = OwnedCanonicalShell | OwnedLegacyShell

export async function listOwnedDevboxShellSessions(
  profileId: string,
  runner: DevboxSshRunner
): Promise<OwnedShell[]> {
  const locations: readonly DevboxShellSocket[] = [privateSocket(profileId), undefined]
  const sessions: OwnedShell[] = []
  for (const socketName of locations) {
    let output: string
    try {
      output = await runner.command(buildDevboxShellListCommand(socketName))
    } catch {
      // A missing private/default tmux server is an empty namespace. Continue
      // to the other socket so legacy sessions remain reachable.
      continue
    }
    for (const line of output.split('\n')) {
      const canonical = parseDevboxShellSessionLine(profileId, line)
      const legacy = canonical === undefined ? parseLegacySessionLine(profileId, line) : undefined
      const sessionName = canonical?.sessionName ?? legacy?.sessionName
      if (sessionName === undefined) {continue}
      sessions.push(canonical === undefined
        ? { canonical: false, session: legacy!, socketName }
        : { canonical: true, session: canonical, socketName })
    }
  }
  return sessions
}

export function canonicalSessions(sessions: readonly OwnedShell[]): DevboxShellSession[] {
  return canonicalOwnedSessions(sessions)
    .map((session) => session.session)
    .sort((left, right) => left.id - right.id)
}

export function selectMostRecentCanonicalSession(
  sessions: readonly OwnedShell[]
): OwnedCanonicalShell | undefined {
  const canonical = canonicalOwnedSessions(sessions)
  const selected = selectMostRecentDevboxShellSession(canonical.map((session) => session.session))
  return canonical.find((session) => session.session.sessionName === selected?.sessionName)
}

export function createNextShellIdentity(
  profileId: string,
  sessions: readonly DevboxShellSession[],
  name?: string
): DevboxShellSessionIdentity {
  const id = allocateDevboxShellId(sessions)
  return {
    id,
    ...(name === undefined ? {} : { name: sanitizeDevboxShellComponent(name) }),
    sessionName: buildDevboxShellSessionName(profileId, id, name)
  }
}

export function resolveDevboxShellTarget(
  target: string,
  sessions: readonly OwnedShell[]
): OwnedCanonicalShell
export function resolveDevboxShellTarget(
  target: string,
  sessions: readonly OwnedShell[],
  includeLegacy: true
): OwnedShell
export function resolveDevboxShellTarget(
  target: string,
  sessions: readonly OwnedShell[],
  includeLegacy = false
): OwnedShell {
  const canonical = canonicalOwnedSessions(sessions)
  const numericTarget = DEVBOX_SHELL_SESSION_ID_PATTERN.test(target) ? Number(target) : undefined
  const canonicalMatch = numericTarget === undefined
    ? canonical.find((session) => session.session.sessionName === target || session.session.name === safeSanitize(target))
    : canonical.find((session) => session.session.id === numericTarget)
  if (canonicalMatch) {return canonicalMatch}

  if (includeLegacy) {
    const legacy = sessions.filter((session): session is OwnedLegacyShell => !session.canonical)
    const sanitized = safeSanitize(target)
    const legacyMatch = legacy.find((session) =>
      session.session.sessionName === target || session.session.name === sanitized
    )
    if (legacyMatch) {return legacyMatch}
  }

  const existing = canonical.length === 0
    ? 'none'
    : canonical.map((session) => `${session.session.id}${session.session.name === undefined ? '' : ` (${session.session.name})`}`).join(', ')
  throw new Error(`No Devbox shell session matches '${target}'. Existing sessions: ${existing}`)
}

function canonicalOwnedSessions(sessions: readonly OwnedShell[]): OwnedCanonicalShell[] {
  const seen = new Set<string>()
  return sessions.filter((session): session is OwnedCanonicalShell => {
    if (!session.canonical || seen.has(session.session.sessionName)) {return false}
    seen.add(session.session.sessionName)
    return true
  })
}

function parseLegacySessionLine(
  profileId: string,
  line: string
): DevboxLegacyShellSessionIdentity | undefined {
  const trimmed = line.trimEnd()
  if (trimmed.length === 0) {return undefined}
  const fields = trimmed.split('\t')
  if (fields.length < 4) {return undefined}
  return parseDevboxLegacyShellSessionName(profileId, fields[0] ?? '')
}

function privateSocket(profileId: string): string {
  return devboxShellSocketName(profileId)
}

function safeSanitize(value: string): string | undefined {
  try {
    return sanitizeDevboxShellComponent(value)
  } catch {
    return undefined
  }
}
