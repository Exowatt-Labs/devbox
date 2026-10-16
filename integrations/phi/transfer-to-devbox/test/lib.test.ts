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
