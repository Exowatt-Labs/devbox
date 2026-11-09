// Run: node --test test/   (Node >= 22.18 strips TypeScript types natively)
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  buildPaneCloserScript,
  buildProbeScript,
  buildRunCommand,
  buildShellNewCommand,
  compareCopies,
  homeRelative,
  listShellSessions,
  parseDbVersion,
  parseDevices,
  parseProbe,
  pickDevice,
  remoteSessionArg,
  shellNameFor,
  shellQuote,
  uniqueShellName,
  versionAtLeast
} from '../lib.ts'
import {
  classifySshFailure,
  doctorSupported,
  lastProxyLine,
  parseDoctor,
  parseVerdict,
  sshFailureText,
  syncVerdict,
  unreachableMessage
} from '../diagnose.ts'

test('db version parsing and gate', () => {
  assert.deepEqual(parseDbVersion('devbox 0.6.8 (previously devbox 0.1.8)'), [0, 6, 8])
  assert.equal(parseDbVersion('nope'), undefined)
  assert.equal(versionAtLeast([0, 6, 8], [0, 6, 8]), true)
  assert.equal(versionAtLeast([0, 7, 0], [0, 6, 8]), true)
  assert.equal(versionAtLeast([0, 6, 7], [0, 6, 8]), false)
  assert.equal(versionAtLeast([1, 0, 0], [0, 6, 8]), true)
})

test('shell names: lowercase, no spaces, bounded, fallback to id tail', () => {
  assert.equal(shellNameFor('Phi transfer-to-devbox TUI extension', 'x'), 'phi-transfer-to-devbox-tui-extension')
  assert.equal(shellNameFor('  Fix: the "auth" bug!! ', 'x'), 'fix-the-auth-bug')
  assert.equal(shellNameFor('a'.repeat(80), 'x').length, 40)
  assert.equal(shellNameFor('héllo wörld', 'x'), 'h-llo-w-rld')
  assert.equal(shellNameFor(undefined, '01a14626-faf2-7cfb-a00e-996d6a9472bd'), 'phi-6a9472bd')
  assert.equal(shellNameFor('!!!', '01a14626-faf2-7cfb-a00e-996d6a9472bd'), 'phi-6a9472bd')
  assert.match(shellNameFor(`${'x'.repeat(39)} y`, 'id'), /^[a-z0-9_-]+$/u)
  assert.doesNotMatch(shellNameFor(`${'x'.repeat(39)} y`, 'id'), /-$/u)
})

test('unique names', () => {
  assert.equal(uniqueShellName('a', new Set()), 'a')
  assert.equal(uniqueShellName('a', new Set(['a', 'a-2'])), 'a-3')
})

test('shellQuote round-trips through sh', () => {
  for (const value of ['plain', 'with space', "it's", '$(touch /tmp/pwn)', 'a"b', '', '--session 01a1']) {
    const out = execFileSync('/bin/sh', ['-c', `printf %s ${shellQuote(value)}`]).toString()
    assert.equal(out, value)
  }
})

test('devices: default, explicit, unknown, none', () => {
  const parsed = parseDevices({
    result: {
      defaultDevice: 'aws',
      devices: [
        { default: true, device: 'aws', host: 'devbox', port: 22, profileId: 'devbox', username: 'farce' },
        { default: false, device: 'macmini', host: '100.1.1.1', port: 22, profileId: 'macmini', username: 'fa' },
        { default: false, device: null, host: '100.2.2.2', port: 22, profileId: 'roam', username: 'f' }
      ]
    }
  })
  assert.equal(parsed.devices.length, 2)
  const def = pickDevice(parsed, undefined)
  assert.ok(!('error' in def) && def.device === 'aws' && def.username === 'farce')
  const mini = pickDevice(parsed, 'macmini')
  assert.ok(!('error' in mini) && mini.device === 'macmini')
  assert.ok('error' in pickDevice(parsed, 'nope'))
  assert.ok('error' in pickDevice(parseDevices({ result: { devices: [] } }), undefined))
  assert.ok('error' in pickDevice(parseDevices(undefined), undefined))
})

test('shell ls sessions are found in both JSON shapes', () => {
  const session = { name: 'orbfixes', sessionName: 'devbox-devbox-1-orbfixes', currentCommand: 'phi' }
  const all = { result: { devices: [{ device: 'aws', profiles: [{ profileId: 'devbox', sessions: [session] }] }] } }
  const one = { result: { profileId: 'devbox', sessions: [session, { sessionName: 'devbox-devbox-2', currentCommand: 'bash' }] } }
  assert.deepEqual(listShellSessions(all).map((s) => s.name), ['orbfixes'])
  assert.equal(listShellSessions(one).length, 2)
  assert.deepEqual(listShellSessions('garbage'), [])
})

test('home-relative paths', () => {
  assert.equal(homeRelative('/Users/a/exowatt', '/Users/a'), 'exowatt')
  assert.equal(homeRelative('/Users/a', '/Users/a'), undefined)
  assert.equal(homeRelative('/opt/x', '/Users/a'), undefined)
})

test('probe script runs under sh and reports file, sha, cwd, launcher', () => {
  const home = mkdtempSync(join(tmpdir(), 'tdbx-'))
  const dir = join(home, '.pi', 'agent', 'sessions', '--Users-x--')
  mkdirSync(dir, { recursive: true })
  mkdirSync(join(home, 'exowatt'))
  const file = join(dir, 's.jsonl')
  writeFileSync(file, '{"type":"session"}\n')
  const script = buildProbeScript({
    sessionFile: '/nonexistent/s.jsonl',
    sessionRel: '.pi/agent/sessions/--Users-x--/s.jsonl',
    cwd: '/nonexistent/exowatt',
    cwdRel: 'exowatt',
    launcher: 'sh'
  })
  const out = execFileSync('/bin/sh', ['-s'], { input: script, env: { ...process.env, HOME: home, SHELL: '/bin/sh' } }).toString()
  const probe = parseProbe(out)
  assert.equal(probe.path, file)
  assert.equal(probe.size, 19)
  assert.match(probe.sha ?? '', /^[0-9a-f]{64}$/u)
  assert.equal(probe.cwd, join(home, 'exowatt'))
  assert.equal(probe.launcher, true)
  const missing = parseProbe(execFileSync('/bin/sh', ['-s'], {
    input: buildProbeScript({ sessionFile: '/nope', cwd: '/nope', launcher: 'definitely-not-a-command-xyz' }),
    env: { ...process.env, HOME: home, SHELL: '/bin/sh' }
  }).toString())
  assert.equal(missing.path, undefined)
  assert.equal(missing.cwd, undefined)
  assert.equal(missing.launcher, false)
})

test('copy comparison', () => {
  const local = { size: 100, sha: 'a'.repeat(64) }
  const base = { launcher: true, phi: true, path: '/p' }
  assert.equal(compareCopies(local, { ...base, size: 100, sha: 'a'.repeat(64) }), 'match')
  assert.equal(compareCopies(local, { ...base, size: 90, sha: 'b'.repeat(64) }), 'behind')
  assert.equal(compareCopies(local, { ...base, size: 120, sha: 'b'.repeat(64) }), 'ahead')
  assert.equal(compareCopies(local, { ...base, size: 100, sha: 'b'.repeat(64) }), 'diverged')
  assert.equal(compareCopies(local, { launcher: true, phi: true }), 'missing')
})

test('session arg: id when paths mirror, path otherwise', () => {
  const same = { sessionId: 'id1', localSessionFile: '/U/s.jsonl', localCwd: '/U/w', remotePath: '/U/s.jsonl', remoteCwd: '/U/w' }
  assert.equal(remoteSessionArg(same), 'id1')
  assert.equal(remoteSessionArg({ ...same, remotePath: '/home/u/s.jsonl', remoteCwd: '/home/u/w' }), '/home/u/s.jsonl')
})

test('commands are quoted and parse back into the intended argv', () => {
  const runCmd = buildRunCommand('opus', '01a14626-faf2')
  assert.equal(runCmd, 'opus --session 01a14626-faf2')
  const cmd = buildShellNewCommand({ db: '/Users/a/.local/bin/db', name: 'my-sess', device: 'aws', cwd: '/Users/a/ex owatt', run: runCmd })
  const argv = execFileSync('/bin/sh', ['-c', `for a in ${cmd}; do printf '%s\\n' "$a"; done`]).toString().trim().split('\n')
  assert.deepEqual(argv, ['/Users/a/.local/bin/db', 'shell', 'new', 'my-sess', '--device', 'aws', '--cwd', '/Users/a/ex owatt', '--run', 'opus --session 01a14626-faf2'])
})

test('pane closer waits for the pid and then closes the pane', () => {
  const script = buildPaneCloserScript({ pid: 999_999_9, forca: '/bin/echo', terminal: 'term_x', maxWaitSeconds: 1 })
  const out = execFileSync('/bin/sh', ['-c', script]).toString().trim()
  assert.equal(out, 'terminal close --terminal term_x --json')
})

// Real `db sync --device aws --wake --plain` stderr (Devbox 0.6.9, 2026-11-09; same lines without --wake).
const SYNCED = `2026-11-09T17:50:42Z  db sync · 1 machine (aws) · 3 lanes
2026-11-09T17:50:42Z  aws  checking
2026-11-09T17:50:48Z  aws  scanning
2026-11-09T17:50:49Z  aws  phi sessions ~/.pi/agent/session-sync: synced
2026-11-09T17:51:22Z  aws  workspace ~/exowatt: synced
2026-11-09T17:51:24Z  aws  synced in 0:42 (2 files · 77 MB, 81 problems)
2026-11-09T17:51:24Z  1 synced in 0:42
`
// The Nov 9 incident: db sync exits 0 although it skipped the device.
const SKIPPED = `2026-11-09T15:02:00Z  db sync · 1 machine (aws) · 3 lanes
2026-11-09T15:02:00Z  aws  checking
2026-11-09T15:02:20Z  aws  skipped: unreachable (box still waking after 20.0 s)
2026-11-09T15:02:20Z  1 skipped in 0:20
`

test('db sync verdict for the device: synced, skipped (exit 0), failed, unknown', () => {
  assert.deepEqual(syncVerdict(SYNCED, 'aws'), { state: 'synced', detail: 'in 0:42 (2 files · 77 MB, 81 problems)' })
  assert.deepEqual(syncVerdict(SKIPPED, 'aws'), { state: 'skipped', detail: 'unreachable (box still waking after 20.0 s)' })
  assert.deepEqual(syncVerdict('2026-11-09T15:02:20Z  aws  failed after 0:42: mutagen resume failed\n', 'aws'), { state: 'failed', detail: 'after 0:42: mutagen resume failed' })
  assert.equal(syncVerdict('2026-11-09T15:02:20Z  db sync · nothing to sync\n', 'aws').state, 'unknown')
  assert.equal(syncVerdict(SYNCED, 'macmini').state, 'unknown')
  // A lane line or another machine whose name merely starts with the device is not the verdict.
  assert.equal(syncVerdict('aws  phi sessions ~/x: synced\naws2  skipped: stopped\n', 'aws').state, 'unknown')
  assert.equal(syncVerdict('macXmini  skipped: stopped\n', 'mac.mini').state, 'unknown')
  assert.equal(syncVerdict('mac.mini    skipped: stopped\n', 'mac.mini').state, 'skipped')
})

const INCIDENT = { code: 255, timedOut: false, stderr: 'devbox: running at 13.222.170.121, waiting for ssh...\nConnection to UNKNOWN port 65535 timed out\n' }

test('ssh failures: connection-level vs auth / host key / other', () => {
  assert.equal(classifySshFailure(INCIDENT), 'connection')
  assert.equal(classifySshFailure({ code: 255, timedOut: false, stderr: 'ssh: connect to host 100.1.1.1 port 22: Connection refused\n' }), 'connection')
  assert.equal(classifySshFailure({ code: 255, timedOut: false, stderr: 'ssh: connect to host 100.1.1.1 port 22: No route to host\n' }), 'connection')
  assert.equal(classifySshFailure({ code: 255, timedOut: false, stderr: 'kex_exchange_identification: read: Connection reset by peer\n' }), 'connection')
  assert.equal(classifySshFailure({ code: null, timedOut: true, stderr: '' }), 'connection')
  assert.equal(classifySshFailure({ code: 255, timedOut: false, stderr: 'farce@devbox: Permission denied (publickey).\n' }), 'auth')
  const changed = '@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\nHost key verification failed.\n'
  assert.equal(classifySshFailure({ code: 255, timedOut: false, stderr: changed }), 'hostkey')
  assert.equal(classifySshFailure({ code: 255, timedOut: false, stderr: 'devbox: your devbox token was rejected\n' }), 'other')
  assert.equal(classifySshFailure({ code: 1, timedOut: false, stderr: 'sh: 1: oops: not found\n' }), 'other')
})

test('ssh failures in plain words, with the last proxy line (a hint wins)', () => {
  assert.equal(sshFailureText(INCIDENT, 'devbox'), 'ssh to devbox timed out before the box answered (through the devbox proxy) (devbox: running at 13.222.170.121, waiting for ssh)')
  const hint = 'devbox: 13.222.170.121:22 does not answer from this network. In the office, the firewall blocks bursts of SSH for ~8 min; Tailscale avoids it. Diagnose: devbox doctor'
  const withHint = { ...INCIDENT, stderr: `devbox: running at 13.222.170.121, waiting for ssh...\n${hint}\ndevbox:   server info\nConnection to UNKNOWN port 65535 timed out\n` }
  assert.equal(lastProxyLine(withHint.stderr), hint)
  assert.ok(sshFailureText(withHint, 'devbox').endsWith(`(${hint})`))
  assert.equal(lastProxyLine('no proxy here'), undefined)
  const changed = { code: 255, timedOut: false, stderr: 'Host key verification failed.\n' }
  assert.equal(sshFailureText(changed, 'devbox'), 'the devbox host key changed; run devbox reset-hostkey')
  assert.equal(sshFailureText(changed, 'devbox-extra'), 'the devbox host key changed; run devbox --box extra reset-hostkey')
  const denied = { code: 255, timedOut: false, stderr: 'farce@devbox: Permission denied (publickey).\n' }
  assert.equal(sshFailureText(denied, 'devbox'), 'ssh key not accepted; run devbox key, then devbox restart')
  assert.equal(sshFailureText(denied, '100.1.1.1'), 'ssh key not accepted by 100.1.1.1')
  assert.equal(sshFailureText({ code: 255, timedOut: false, stderr: 'ssh: connect to host 100.1.1.1 port 22: Connection refused\n' }, '100.1.1.1'), 'ssh to 100.1.1.1 failed: connect to host 100.1.1.1 port 22: Connection refused')
  assert.equal(sshFailureText({ code: 255, timedOut: false, stderr: 'devbox: your devbox token was rejected\n' }, 'devbox'), 'ssh to devbox failed: exit 255 (devbox: your devbox token was rejected)')
})

const DOCTOR = `ok    cli: devbox CLI 13
FAIL  tailscale: Tailscale is not running on this computer.
      fix: open the Tailscale app (or: devbox doctor --fix)
warn  ssh-burst: the office firewall may block SSH bursts
      fix: use Tailscale
ok    ssh: devbox answers
devbox doctor: 2 problem(s)
`

test('devbox doctor: support detection and output parsing', () => {
  assert.equal(doctorSupported('  devbox doctor [--fix]   check this computer\n  devbox proxy   used by ~/.ssh/config\n'), true)
  assert.equal(doctorSupported('  devbox status   state\n  devbox proxy   used by ~/.ssh/config\n'), false)
  assert.equal(doctorSupported('Commands:\n  doctor  Diagnose a Devbox profile\n'), false)
  const checks = parseDoctor(DOCTOR)
  assert.deepEqual(checks.map((c) => [c.level, c.check]), [['ok', 'cli'], ['FAIL', 'tailscale'], ['warn', 'ssh-burst'], ['ok', 'ssh']])
  assert.equal(checks[1]?.detail, 'Tailscale is not running on this computer.')
  assert.equal(checks[1]?.fix, 'open the Tailscale app (or: devbox doctor --fix)')
  assert.equal(checks[0]?.fix, undefined)
  assert.deepEqual(parseDoctor('devbox doctor: all good\n'), [])
})

test('unreachable messages: doctor problem + fix, nothing found, no doctor', () => {
  const base = { device: 'aws', host: 'devbox', reason: 'db sync skipped it: unreachable (box still waking after 20.0 s)' }
  assert.equal(unreachableMessage({ ...base, doctor: parseDoctor(DOCTOR) }), "Can't reach the devbox (tailscale): Tailscale is not running on this computer. Fix: open the Tailscale app (or: devbox doctor --fix)")
  assert.equal(unreachableMessage({ ...base, doctor: parseDoctor('warn  ssh-burst: blocked\n') }), "Can't reach the devbox (ssh-burst): blocked.")
  assert.equal(unreachableMessage({ ...base, doctor: parseDoctor('ok    ssh: fine\n') }), `The devbox did not answer (${base.reason}); devbox doctor found nothing to fix. Try again in a minute.`)
  assert.equal(unreachableMessage(base), `The devbox did not answer (${base.reason}). Try: devbox update && devbox doctor`)
  assert.equal(unreachableMessage({ ...base, host: 'devbox-extra' }), `The devbox did not answer (${base.reason}). Try: devbox update && devbox --box extra doctor`)
  assert.equal(unreachableMessage({ ...base, device: 'macmini', host: '100.1.1.1' }), `macmini did not answer (${base.reason}).`)
  const verdict = parseVerdict(`${DOCTOR}verdict: The box is running, but Tailscale is off. Fix: turn on Tailscale or wait.\ndevbox doctor: 1 problem(s)\n`)
  assert.equal(verdict, 'The box is running, but Tailscale is off. Fix: turn on Tailscale or wait.')
  assert.equal(unreachableMessage({ ...base, doctor: parseDoctor(DOCTOR), ...(verdict === undefined ? {} : { verdict }) }), `Can't reach the devbox: ${verdict ?? ''}`)
  assert.equal(parseVerdict('devbox doctor: all good\n'), undefined)
})
