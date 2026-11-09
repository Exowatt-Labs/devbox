// Run: node --test test/   (fake db / ssh / devbox executables on PATH; no network)
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { createReach } from '../reach.ts'

const device = { device: 'aws', host: 'devbox', port: 22, profileId: 'devbox', username: 'farce', isDefault: true }
let bin = ''
let savedPath: string | undefined

function script(name: string, body: string): void {
  const file = join(bin, name)
  writeFileSync(file, `#!/bin/sh\necho "${name} $*" >> "${join(bin, 'calls')}"\n${body}\n`)
  chmodSync(file, 0o755)
}

/** db sync: skipped on the first run, synced after; ssh answers. */
function fakes(doctor: { help: string; output: string; code: number }): void {
  script('db', `n=$(cat "${join(bin, 'n')}" 2>/dev/null || echo 0); echo $((n+1)) > "${join(bin, 'n')}"
if [ "$n" = 0 ]; then echo "2026-11-09T15:02:20Z  aws  skipped: unreachable (box still waking after 20.0 s)" >&2
else echo "2026-11-09T15:03:20Z  aws  synced in 0:10" >&2; fi`)
  script('ssh', 'cat >/dev/null; echo home=/home/farce')
  script('devbox', `case "$1" in help) printf '%s\\n' "${doctor.help}" ;; *) printf '%s' "${doctor.output}"; exit ${String(doctor.code)} ;; esac`)
}

const calls = (): string[] => readFileSync(join(bin, 'calls'), 'utf8').trim().split('\n')
const progress = { step: (): void => undefined, done: (): void => undefined, signal: new AbortController().signal }
const HELP = '  devbox doctor [--fix]  check this computer\n  devbox proxy  used by ~/.ssh/config'

beforeEach(() => {
  bin = mkdtempSync(join(tmpdir(), 'tdbx-reach-'))
  savedPath = process.env.PATH
  process.env.PATH = `${bin}:/usr/bin:/bin`
})
afterEach(() => {
  process.env.PATH = savedPath
})

test('a skipped sync runs devbox doctor --fix, then syncs and probes again', async () => {
  fakes({ help: HELP, output: 'ok    tailscale: started\ndevbox doctor: all good\n', code: 0 })
  const result = await createReach('db', device, progress)('db sync', 'true')
  assert.deepEqual(result, { kind: 'ok', stdout: 'home=/home/farce\n' })
  assert.deepEqual(calls().map((call) => call.split(' ').slice(0, 3).join(' ')), ['db sync --device', 'devbox help', 'devbox doctor --fix', 'db sync --device', 'ssh -o BatchMode=yes'])
})

test('doctor still failing: its first problem and fix, never the bare ssh text', async () => {
  fakes({ help: HELP, output: 'FAIL  tailscale: Tailscale is not running\n      fix: open the Tailscale app\ndevbox doctor: 1 problem(s)\n', code: 1 })
  const result = await createReach('db', device, progress)('db sync', 'true')
  assert.deepEqual(result, { kind: 'failed', message: "Can't reach the devbox (tailscale): Tailscale is not running. Fix: open the Tailscale app" })
})

test('no doctor in the devbox CLI: says what to run', async () => {
  fakes({ help: '  devbox status\n  devbox proxy', output: '', code: 0 })
  const result = await createReach('db', device, progress)('db sync', 'true')
  assert.deepEqual(result, { kind: 'failed', message: 'The devbox did not answer (db sync skipped it: unreachable (box still waking after 20.0 s)). Try: devbox update && devbox doctor' })
  assert.ok(!calls().some((call) => call.includes('doctor')))
})
