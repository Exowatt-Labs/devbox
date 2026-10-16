/**
 * Pure helpers for /transfer-to-devbox. No I/O here so every rule is unit-testable
 * with `node --test` (see test/lib.test.ts).
 */

/** `db shell new --run` first shipped in Devbox 0.6.8. */
export const MIN_DB_VERSION: readonly number[] = [0, 6, 8]

export type DbDevice = {
  device: string
  host: string
  port: number
  profileId: string
  username: string
  isDefault: boolean
}

export type RemoteProbe = {
  home?: string
  /** Absolute remote path of the session transcript, when found. */
  path?: string
  size?: number
  sha?: string
  /** Remote working directory to start phi in (empty when neither mapping exists). */
  cwd?: string
  /** The launcher (e.g. the `opus` alias) resolves in the remote interactive shell. */
  launcher: boolean
  /** `phi` resolves in the remote login shell. */
  phi: boolean
}

export type CopyState = 'match' | 'missing' | 'behind' | 'ahead' | 'diverged'

export function parseDbVersion(output: string): number[] | undefined {
  const match = /(?:devbox|db)\s+v?(\d+)\.(\d+)\.(\d+)/u.exec(output)
  if (match === null) {return undefined}
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function versionAtLeast(version: readonly number[], minimum: readonly number[]): boolean {
  for (let i = 0; i < minimum.length; i++) {
    const have = version[i] ?? 0
    const need = minimum[i] ?? 0
    if (have !== need) {return have > need}
  }
  return true
}

/** POSIX single-quote unless the word is plainly safe. */
export function shellQuote(value: string): string {
  if (value.length > 0 && /^[\w./:=@%+,-]+$/u.test(value)) {return value}
  return `'${value.replaceAll("'", "'\\''")}'`
}

/** Phi session name -> devbox shell name: lowercase, no spaces, [a-z0-9_-], <= 40 chars. */
export function shellNameFor(sessionName: string | undefined, sessionId: string): string {
  const base = (sessionName ?? '')
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]+/gu, '-')
    .replaceAll(/-{2,}/gu, '-')
    .replaceAll(/^[-_]+|[-_]+$/gu, '')
    .slice(0, 40)
    .replace(/[-_]+$/u, '')
  if (base.length > 0) {return base}
  const tail = sessionId.replaceAll('-', '').slice(-8)
  return `phi-${tail.length > 0 ? tail : 'session'}`
}

export function uniqueShellName(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) {return base}
  for (let i = 2; i < 100; i++) {
    const candidate = `${base}-${i}`
    if (!taken.has(candidate)) {return candidate}
  }
  return `${base}-${Date.now().toString(36)}`
}

/** `db device --json` -> usable devices (label-only profiles without a device alias are skipped). */
export function parseDevices(json: unknown): { devices: DbDevice[]; defaultDevice?: string } {
  const result = isRecord(json) && isRecord(json.result) ? json.result : undefined
  const raw = result !== undefined && Array.isArray(result.devices) ? result.devices : []
  const devices: DbDevice[] = []
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.device !== 'string' || typeof entry.host !== 'string') {continue}
    devices.push({
      device: entry.device,
      host: entry.host,
      port: typeof entry.port === 'number' ? entry.port : 22,
      profileId: typeof entry.profileId === 'string' ? entry.profileId : entry.device,
      username: typeof entry.username === 'string' ? entry.username : '',
      isDefault: entry.default === true
    })
  }
  const defaultDevice = result !== undefined && typeof result.defaultDevice === 'string' ? result.defaultDevice : undefined
  return defaultDevice === undefined ? { devices } : { devices, defaultDevice }
}

export function pickDevice(
  parsed: { devices: DbDevice[]; defaultDevice?: string },
  requested: string | undefined
): DbDevice | { error: string } {
  const { devices } = parsed
  if (devices.length === 0) {
    return { error: 'No devbox device is configured on this machine (db device). Already on the devbox?' }
  }
  if (requested !== undefined && requested.length > 0) {
    const hit = devices.find((d) => d.device === requested)
    return hit ?? { error: `Unknown device "${requested}". Devices: ${devices.map((d) => d.device).join(', ')}` }
  }
  const fallback = devices.find((d) => d.device === parsed.defaultDevice) ?? devices.find((d) => d.isDefault)
  return fallback ?? (devices.length === 1 && devices[0] !== undefined
    ? devices[0]
    : { error: `No default device; pass one: /transfer-to-devbox <${devices.map((d) => d.device).join('|')}>` })
}

/** Every devbox shell session object anywhere in `db shell ls --json` output (shape differs with --device). */
export function listShellSessions(json: unknown): { name?: string; sessionName?: string; currentCommand?: string }[] {
  const out: { name?: string; sessionName?: string; currentCommand?: string }[] = []
  const walk = (node: unknown, depth: number): void => {
    if (depth > 8) {return}
    if (Array.isArray(node)) {
      for (const child of node) {walk(child, depth + 1)}
      return
    }
    if (!isRecord(node)) {return}
    if (typeof node.sessionName === 'string') {
      out.push({
        sessionName: node.sessionName,
        ...(typeof node.name === 'string' ? { name: node.name } : {}),
        ...(typeof node.currentCommand === 'string' ? { currentCommand: node.currentCommand } : {})
      })
      return
    }
    for (const value of Object.values(node)) {walk(value, depth + 1)}
  }
  walk(json, 0)
  return out
}

export function homeRelative(path: string, home: string): string | undefined {
  const prefix = home.endsWith('/') ? home : `${home}/`
  return path.startsWith(prefix) && path.length > prefix.length ? path.slice(prefix.length) : undefined
}

/**
 * One ssh round trip: where the transcript landed (same absolute path, else the same
 * $HOME-relative path), its size + sha256, where to cd, and whether the launcher resolves.
 * Prints key=value lines; never fails on a missing file.
 */
export function buildProbeScript(input: {
  sessionFile: string
  sessionRel?: string
  cwd: string
  cwdRel?: string
  launcher: string
}): string {
  const launcherWord = input.launcher.trim().split(/\s+/u)[0] ?? 'phi'
  return [
    `F=${shellQuote(input.sessionFile)}`,
    `FR=${shellQuote(input.sessionRel ?? '')}`,
    `C=${shellQuote(input.cwd)}`,
    `CR=${shellQuote(input.cwdRel ?? '')}`,
    `L=${shellQuote(launcherWord)}`,
    'echo "home=$HOME"',
    'P=',
    'if [ -f "$F" ]; then P="$F"; elif [ -n "$FR" ] && [ -f "$HOME/$FR" ]; then P="$HOME/$FR"; fi',
    'if [ -n "$P" ]; then',
    '  echo "path=$P"',
    '  echo "size=$(wc -c < "$P" | tr -d " ")"',
    '  if command -v sha256sum >/dev/null 2>&1; then S=$(sha256sum "$P"); else S=$(shasum -a 256 "$P"); fi',
    '  echo "sha=${S%% *}"',
    'fi',
    'if [ -d "$C" ]; then echo "cwd=$C"; elif [ -n "$CR" ] && [ -d "$HOME/$CR" ]; then echo "cwd=$HOME/$CR"; else echo "cwd="; fi',
    'SH=${SHELL:-/bin/sh}',
    'if "$SH" -ic "type $L" </dev/null >/dev/null 2>&1; then echo launcher=1; else echo launcher=0; fi',
    'if "$SH" -lc "command -v phi" </dev/null >/dev/null 2>&1; then echo phi=1; else echo phi=0; fi'
  ].join('\n')
}

export function parseProbe(stdout: string): RemoteProbe {
  const probe: RemoteProbe = { launcher: false, phi: false }
  for (const line of stdout.split('\n')) {
    const eq = line.indexOf('=')
    if (eq <= 0) {continue}
    const key = line.slice(0, eq).trim()
    const value = line.slice(eq + 1).trim()
    switch (key) {
      case 'home': probe.home = value; break
      case 'path': if (value.length > 0) {probe.path = value} break
      case 'size': if (/^\d+$/u.test(value)) {probe.size = Number(value)} break
      case 'sha': if (/^[0-9a-f]{64}$/u.test(value)) {probe.sha = value} break
      case 'cwd': if (value.length > 0) {probe.cwd = value} break
      case 'launcher': probe.launcher = value === '1'; break
      case 'phi': probe.phi = value === '1'; break
      default: break
    }
  }
  return probe
}

export function compareCopies(local: { size: number; sha: string }, remote: RemoteProbe): CopyState {
  if (remote.path === undefined || remote.size === undefined || remote.sha === undefined) {return 'missing'}
  if (remote.sha === local.sha && remote.size === local.size) {return 'match'}
  if (remote.size < local.size) {return 'behind'}
  if (remote.size > local.size) {return 'ahead'}
  return 'diverged'
}

/** Resume by id when the devbox mirrors this machine's paths (phi finds it in the cwd's project); else by path. */
export function remoteSessionArg(input: {
  sessionId: string
  localSessionFile: string
  localCwd: string
  remotePath: string
  remoteCwd: string
}): string {
  return input.remotePath === input.localSessionFile && input.remoteCwd === input.localCwd
    ? input.sessionId
    : input.remotePath
}

/** Launcher is used verbatim (it may be an alias with flags, e.g. `opus`). */
export function buildRunCommand(launcher: string, sessionArg: string): string {
  return `${launcher.trim()} --session ${shellQuote(sessionArg)}`
}

export function buildShellNewCommand(input: {
  db: string
  name: string
  device: string
  cwd: string
  run: string
}): string {
  return [
    shellQuote(input.db),
    'shell new',
    shellQuote(input.name),
    '--device',
    shellQuote(input.device),
    '--cwd',
    shellQuote(input.cwd),
    '--run',
    shellQuote(input.run)
  ].join(' ')
}

/** Detached closer: wait for this phi to exit (bounded), then close its Forca pane. */
export function buildPaneCloserScript(input: { pid: number; forca: string; terminal: string; maxWaitSeconds: number }): string {
  const ticks = Math.max(1, Math.round(input.maxWaitSeconds * 5))
  return [
    `i=0; while kill -0 ${input.pid} 2>/dev/null && [ "$i" -lt ${ticks} ]; do sleep 0.2; i=$((i+1)); done`,
    `exec ${shellQuote(input.forca)} terminal close --terminal ${shellQuote(input.terminal)} --json`
  ].join('\n')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
