// Run: node --test test/   (Node >= 22.18 strips TypeScript types natively)
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { hostname } from 'node:os'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import devboxPhiStatus, { resolveDevboxPaneKey, resolvePaneKey } from '../devbox-phi-status.ts'
import forcaTitlebar from './fixtures/orca-titlebar-spinner.8766bf4406.ts'

type Handler = (event: unknown, ctx: unknown) => unknown

const ENV_KEYS = ['ORCA_PANE_KEY', 'TMUX', 'TMUX_PANE', 'ORCA_PI_TITLE_MARKER_OWNED'] as const
const CWD = basename(process.cwd())
const SPINNER_RE = /^[\u2800-\u28ff] \u03c0 - research - /
const SHORT_HOST = hostname().split('.')[0]
let saved: Record<string, string | undefined> = {}
let paneSeq = 100

function fakePi(session = 'research') {
  const handlers = new Map<string, Handler[]>()
  return {
    handlers,
    on(name: string, handler: Handler) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler])
    },
    getSessionName: () => session,
    async emit(name: string, event: unknown, ctx: unknown) {
      for (const handler of handlers.get(name) ?? []) {await handler(event, ctx)}
    }
  }
}

function fakeCtx(idle = true) {
  const titles: string[] = []
  return { titles, ui: { setTitle: (title: string) => { titles.push(title) } }, isIdle: () => idle }
}

/** A fresh devbox tmux pane (unique pane id so the process-wide owner registry never collides). */
function enterDevboxTmux(socket = 'devbox-2ff8ddd61f5e') {
  const pane = `%${paneSeq++}`
  process.env.TMUX = `/tmp/tmux-1000/${socket},4242,0`
  process.env.TMUX_PANE = pane
  return `devbox:${socket}:${pane}`
}

const sleep = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms) })

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]))
  for (const key of ENV_KEYS) {delete process.env[key]}
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) {delete process.env[key]} else {process.env[key] = saved[key]}
  }
})

test('pane key: devbox private socket + TMUX_PANE only', () => {
  const tmux = (socket: string) => `/tmp/tmux-1000/${socket},4242,0`
  assert.equal(resolveDevboxPaneKey({ TMUX: tmux('devbox-2ff8ddd61f5e'), TMUX_PANE: '%3' }), 'devbox:devbox-2ff8ddd61f5e:%3')
  assert.equal(resolveDevboxPaneKey({ TMUX: tmux('devbox-t7check'), TMUX_PANE: '%0' }), 'devbox:devbox-t7check:%0')
  assert.equal(resolveDevboxPaneKey({ TMUX: '/private/tmp/tmux-501/devbox-abc,1,-1', TMUX_PANE: '%12' }), 'devbox:devbox-abc:%12')
  assert.equal(resolveDevboxPaneKey({ TMUX: tmux('default'), TMUX_PANE: '%3' }), undefined)
  assert.equal(resolveDevboxPaneKey({ TMUX: tmux('mydevbox-x'), TMUX_PANE: '%3' }), undefined)
  assert.equal(resolveDevboxPaneKey({ TMUX: tmux('devbox-'), TMUX_PANE: '%3' }), undefined)
  assert.equal(resolveDevboxPaneKey({ TMUX: tmux('devbox-2ff8ddd61f5e') }), undefined)
  assert.equal(resolveDevboxPaneKey({ TMUX: tmux('devbox-2ff8ddd61f5e'), TMUX_PANE: '3' }), undefined)
  assert.equal(resolveDevboxPaneKey({ TMUX_PANE: '%3' }), undefined)
  assert.equal(resolveDevboxPaneKey({}), undefined)
  assert.equal(resolvePaneKey({ ORCA_PANE_KEY: 'tab-1:0', TMUX: tmux('devbox-a'), TMUX_PANE: '%1' }), 'tab-1:0')
  assert.equal(resolvePaneKey({ TMUX: tmux('devbox-a'), TMUX_PANE: '%1' }), 'devbox:devbox-a:%1')
  const hostile = new Proxy({}, { get: () => { throw new Error('boom') } })
  assert.equal(resolvePaneKey(hostile), undefined)
})

test('inert in a plain terminal and in a non-devbox tmux', () => {
  for (const tmux of [undefined, '/tmp/tmux-1000/default,4242,0']) {
    if (tmux) {
      process.env.TMUX = tmux
      process.env.TMUX_PANE = '%1'
    }
    const pi = fakePi()
    devboxPhiStatus(pi)
    assert.equal(pi.handlers.size, 0, `no handlers registered (TMUX=${tmux})`)
    assert.equal(process.env.ORCA_PI_TITLE_MARKER_OWNED, undefined)
  }
})

test('active in devbox tmux: spinner frames carry π, then idle `π - `', async () => {
  const key = enterDevboxTmux()
  const pi = fakePi()
  devboxPhiStatus(pi)
  assert.ok(pi.handlers.has('agent_start'))
  const owners = (globalThis as Record<symbol, Map<string, unknown>>)[Symbol.for('orca.pi.titlebar.owners')]
  assert.ok(owners.has(key), `registry keyed by ${key}`)
  const ctx = fakeCtx()
  await pi.emit('agent_start', {}, ctx)
  await sleep(300)
  await pi.emit('agent_settled', {}, ctx)
  const frames = ctx.titles.slice(0, -1)
  assert.ok(frames.length >= 3, `several frames (${frames.length})`)
  for (const frame of frames) {assert.match(frame, SPINNER_RE)}
  assert.ok(new Set(frames.map((f) => f[0])).size >= 3, 'frames advance')
  assert.equal(ctx.titles.at(-1), `\u03c0 - research - ${CWD}`)
})

test('agent_end on an idle session settles to `π - ` (no agent_settled)', async () => {
  enterDevboxTmux()
  const pi = fakePi('')
  devboxPhiStatus(pi)
  const ctx = fakeCtx(true)
  await pi.emit('agent_start', {}, ctx)
  await pi.emit('agent_end', {}, ctx)
  await sleep(50)
  assert.equal(ctx.titles.at(-1), `\u03c0 - ${CWD}`)
})

test('needs input mid-turn: `π ! `, then the spinner resumes, then idle', async () => {
  enterDevboxTmux()
  const pi = fakePi()
  devboxPhiStatus(pi)
  const ctx = fakeCtx()
  await pi.emit('agent_start', {}, ctx)
  await pi.emit('ui_prompt_start', {}, ctx)
  const ask = `\u03c0 ! research - ${CWD}`
  assert.equal(ctx.titles.at(-1), ask)
  await sleep(250)
  assert.equal(ctx.titles.at(-1), ask, 'spinner frames do not paint over the marker')
  await pi.emit('ui_prompt_end', {}, ctx)
  assert.match(ctx.titles.at(-1) ?? '', SPINNER_RE)
  await pi.emit('agent_settled', {}, ctx)
  assert.equal(ctx.titles.at(-1), `\u03c0 - research - ${CWD}`)
})

test('needs input while idle: `π ! ` then back to `π - `', async () => {
  enterDevboxTmux()
  const pi = fakePi()
  devboxPhiStatus(pi)
  const ctx = fakeCtx()
  await pi.emit('ui_prompt_start', {}, ctx)
  assert.equal(ctx.titles.at(-1), `\u03c0 ! research - ${CWD}`)
  await pi.emit('ui_prompt_end', {}, ctx)
  assert.equal(ctx.titles.at(-1), `\u03c0 - research - ${CWD}`)
})

test('one painter per ORCA_PANE_KEY: Forca copy and this one retire each other', async () => {
  for (const order of ['forca-first', 'devbox-first'] as const) {
    process.env.ORCA_PANE_KEY = `tab-${order}:0`
    enterDevboxTmux()
    delete process.env.ORCA_PI_TITLE_MARKER_OWNED
    const first = fakePi()
    const second = fakePi()
    if (order === 'forca-first') {
      forcaTitlebar(first)
      devboxPhiStatus(second)
    } else {
      devboxPhiStatus(first)
      forcaTitlebar(second)
    }
    const stale = fakeCtx()
    const live = fakeCtx()
    await first.emit('agent_start', {}, stale)
    await second.emit('agent_start', {}, live)
    await sleep(120)
    await first.emit('agent_settled', {}, stale)
    await second.emit('agent_settled', {}, live)
    assert.deepEqual(stale.titles, [], `${order}: the retired painter stays silent`)
    assert.ok(live.titles.length >= 2, `${order}: the newest painter runs`)
    assert.equal(process.env.ORCA_PI_TITLE_MARKER_OWNED, String(process.pid))
  }
})

test('a child process does not own the needs-input marker', async () => {
  enterDevboxTmux()
  process.env.ORCA_PI_TITLE_MARKER_OWNED = String(process.pid + 1)
  const pi = fakePi()
  devboxPhiStatus(pi)
  const ctx = fakeCtx()
  await pi.emit('ui_prompt_start', {}, ctx)
  assert.deepEqual(ctx.titles, [])
})

test('never throws and writes nothing but titles', async () => {
  enterDevboxTmux()
  const pi = { ...fakePi(), getSessionName: () => { throw new Error('session gone') } }
  devboxPhiStatus(pi)
  const broken = { get ui() { throw new Error('stale ctx') }, isIdle: () => true }
  for (const name of ['agent_start', 'ui_prompt_start', 'ui_prompt_end', 'agent_end', 'agent_settled', 'session_shutdown']) {
    await pi.emit(name, {}, broken)
  }
  const ctx = fakeCtx()
  await pi.emit('agent_start', {}, ctx)
  await sleep(100)
  await pi.emit('agent_settled', {}, ctx)
  assert.deepEqual(ctx.titles, [], 'a throwing title builder paints nothing')
})

test('a full turn and quit in a separate process print nothing to stdout/stderr', () => {
  // Why: a subprocess, because node:test owns this process's stdout.
  const script = `
    const { default: ext } = await import(${JSON.stringify(new URL('../devbox-phi-status.ts', import.meta.url).href)})
    const handlers = new Map()
    const pi = { on: (n, h) => handlers.set(n, [...(handlers.get(n) ?? []), h]), getSessionName: () => 's' }
    const titles = []
    const ctx = { ui: { setTitle: (t) => titles.push(t) }, isIdle: () => true }
    const emit = async (n, e = {}) => { for (const h of handlers.get(n) ?? []) await h(e, ctx) }
    ext(pi)
    await emit('agent_start'); await new Promise((r) => setTimeout(r, 200))
    await emit('ui_prompt_start'); await emit('ui_prompt_end'); await emit('agent_settled')
    await emit('session_shutdown', { type: 'session_shutdown', reason: 'quit' })
    const host = (await import('node:os')).hostname().split('.')[0]
    if (titles.length < 3) process.exitCode = 3
    // Registered after the extension's exit hook, so it sees the hostname paint.
    process.on('exit', () => { if (titles.at(-1) !== host) process.exitCode = 4 })
  `
  const env = { ...process.env, TMUX: '/tmp/tmux-1000/devbox-sub,1,0', TMUX_PANE: '%1' }
  delete env.ORCA_PANE_KEY
  delete env.ORCA_PI_TITLE_MARKER_OWNED
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr, '')
})

test('neutral title: the short hostname, which carries no agent state', () => {
  assert.ok(SHORT_HOST && !SHORT_HOST.includes('.'))
  assert.ok(!SHORT_HOST.includes('\u03c0'))
})

/** Emit session_shutdown, then run (and remove) any process 'exit' listener it armed — as phi's process.exit would. */
async function shutdownThenExit(pi: ReturnType<typeof fakePi>, event: unknown, ctx: unknown, beforeExit?: () => void) {
  const before = new Set(process.listeners('exit'))
  await pi.emit('session_shutdown', event, ctx)
  const armed = process.listeners('exit').filter((listener) => !before.has(listener))
  for (const listener of armed) {process.off('exit', listener)}
  beforeExit?.()
  for (const listener of armed) {(listener as () => void)()}
  return armed.length
}

/** One idle turn, then a shutdown; phi's own `phi - <cwd>` repaint lands in between, as on a real quit. */
async function turnThenShutdown(reason: string) {
  const pi = fakePi()
  devboxPhiStatus(pi)
  const ctx = fakeCtx()
  await pi.emit('agent_start', {}, ctx)
  await pi.emit('agent_settled', {}, ctx)
  const armed = await shutdownThenExit(pi, { type: 'session_shutdown', reason }, ctx, () => ctx.ui.setTitle(`phi - ${CWD}`))
  return { titles: ctx.titles, armed }
}

test('devbox pane: quit resets the title to the short hostname', async () => {
  enterDevboxTmux()
  const { titles, armed } = await turnThenShutdown('quit')
  assert.equal(armed, 1, 'one exit hook')
  assert.deepEqual(titles.slice(-3), [`\u03c0 - research - ${CWD}`, `phi - ${CWD}`, SHORT_HOST], 'idle paint, phi\'s own repaint, then the hostname on exit')
})

test('devbox pane: reload/new/resume/fork keep phi in the pane, so no reset', async () => {
  for (const reason of ['reload', 'new', 'resume', 'fork']) {
    enterDevboxTmux()
    const { titles, armed } = await turnThenShutdown(reason)
    assert.equal(armed, 0, reason)
    assert.ok(!titles.includes(SHORT_HOST), reason)
  }
})

test('Forca pane (ORCA_PANE_KEY): quit keeps Forca\'s exact behaviour, no reset', async () => {
  process.env.ORCA_PANE_KEY = 'tab-quit:0'
  enterDevboxTmux()
  const { titles, armed } = await turnThenShutdown('quit')
  assert.equal(armed, 0)
  assert.ok(!titles.includes(SHORT_HOST))
})

test('devbox pane: a non-owner (child phi) does not reset the title', async () => {
  enterDevboxTmux()
  process.env.ORCA_PI_TITLE_MARKER_OWNED = String(process.pid + 1)
  const { titles, armed } = await turnThenShutdown('quit')
  assert.equal(armed, 0)
  assert.ok(!titles.includes(SHORT_HOST))
})

test('devbox pane: a retired painter does not reset; the newest one does, once', async () => {
  enterDevboxTmux()
  const old = fakePi()
  const fresh = fakePi()
  devboxPhiStatus(old)
  devboxPhiStatus(fresh)
  const oldCtx = fakeCtx()
  const freshCtx = fakeCtx()
  assert.equal(await shutdownThenExit(old, { reason: 'quit' }, oldCtx), 0)
  assert.equal(await shutdownThenExit(fresh, { reason: 'quit' }, freshCtx), 1)
  assert.deepEqual(oldCtx.titles, [])
  assert.equal(freshCtx.titles.filter((t) => t === SHORT_HOST).length, 1)
})

test('devbox pane: the quit reset never throws', async () => {
  enterDevboxTmux()
  const pi = fakePi()
  devboxPhiStatus(pi)
  const throwingSetTitle = { ui: { setTitle: () => { throw new Error('EIO') } }, isIdle: () => true }
  assert.equal(await shutdownThenExit(pi, { reason: 'quit' }, throwingSetTitle), 1, 'armed; its throw is swallowed')
  assert.equal(await shutdownThenExit(pi, { reason: 'quit' }, { get ui() { throw new Error('stale ctx') } }), 0)
  assert.equal(await shutdownThenExit(pi, undefined, undefined), 0)
  assert.equal(await shutdownThenExit(pi, { reason: 'quit' }, undefined), 0)
})

test('SIGINT hook: devbox owner only, from session_start until any session_shutdown', async () => {
  const added = async (setup: () => void) => {
    setup()
    const pi = fakePi()
    devboxPhiStatus(pi)
    const before = process.listenerCount('SIGINT')
    await pi.emit('session_start', { reason: 'startup' }, fakeCtx())
    const during = process.listenerCount('SIGINT') - before
    await pi.emit('session_start', { reason: 'startup' }, fakeCtx())
    const again = process.listenerCount('SIGINT') - before
    await pi.emit('session_shutdown', { reason: 'reload' }, fakeCtx())
    return [during, again, process.listenerCount('SIGINT') - before]
  }
  assert.deepEqual(await added(() => { enterDevboxTmux() }), [1, 1, 0], 'devbox: one hook, removed on reload')
  assert.deepEqual(await added(() => { process.env.ORCA_PANE_KEY = 'tab-sig:0'; enterDevboxTmux() }), [0, 0, 0], 'Forca pane: none')
  delete process.env.ORCA_PANE_KEY
  assert.deepEqual(await added(() => { enterDevboxTmux(); process.env.ORCA_PI_TITLE_MARKER_OWNED = String(process.pid + 1) }), [0, 0, 0], 'non-owner: none')
})

/** A child that loads the extension in a devbox pane, emits session_start, then waits for a signal. */
async function sigintChild(other: 'none' | 'signal-exit' | 'keeps-alive', copies = 1) {
  const dir = mkdtempSync(join(tmpdir(), 'devbox-phi-status-'))
  const titles = join(dir, 'titles')
  const ready = join(dir, 'ready')
  const script = `
    const fs = await import('node:fs')
    const { default: ext } = await import(${JSON.stringify(new URL('../devbox-phi-status.ts', import.meta.url).href)})
    const handlers = new Map()
    const pi = { on: (n, h) => handlers.set(n, [...(handlers.get(n) ?? []), h]), getSessionName: () => 's' }
    const ctx = { ui: { setTitle: (t) => fs.appendFileSync(${JSON.stringify(titles)}, t + '\\n') }, isIdle: () => true }
    if (${JSON.stringify(other)} === 'signal-exit') {
      // signal-exit v3's listener (as found in phi): re-raise only while it is the sole listener.
      const listener = () => { if (process.listeners('SIGINT').length === 1) { process.removeListener('SIGINT', listener); process.kill(process.pid, 'SIGINT') } }
      process.on('SIGINT', listener)
    }
    ext(pi)
    if (${copies} > 1) {
      // A second copy in another pane of the same process: its own registry key, its own hook.
      process.env.TMUX_PANE = '%2'
      const { default: copy } = await import(${JSON.stringify(new URL('../devbox-phi-status.ts?copy=2', import.meta.url).href)})
      copy(pi)
    }
    for (const h of handlers.get('session_start') ?? []) await h({ reason: 'startup' }, ctx)
    if (process.listenerCount('SIGINT') !== ${copies} + (${JSON.stringify(other)} === 'signal-exit' ? 1 : 0)) process.exit(9)
    ${other === 'keeps-alive' ? `process.on('SIGINT', () => { fs.appendFileSync(${JSON.stringify(titles)}, 'other-listener\\n'); setTimeout(() => process.exit(7), 200) })` : ''}
    fs.writeFileSync(${JSON.stringify(ready)}, '')
    setInterval(() => {}, 1000)
  `
  const env = { ...process.env, TMUX: '/tmp/tmux-1000/devbox-sig,1,0', TMUX_PANE: '%1' }
  delete env.ORCA_PANE_KEY
  delete env.ORCA_PI_TITLE_MARKER_OWNED
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  const done = new Promise<{ code: number | null, signal: string | null }>((resolve) => { child.on('exit', (code, signal) => resolve({ code, signal })) })
  for (let i = 0; i < 200 && !existsSync(ready); i++) {await sleep(25)}
  child.kill('SIGINT')
  // Why: a swallowed SIGINT would hang the child; SIGKILL it so the test fails instead.
  const guard = setTimeout(() => child.kill('SIGKILL'), 5000)
  const result = await done
  clearTimeout(guard)
  const painted = existsSync(titles) ? readFileSync(titles, 'utf8') : ''
  rmSync(dir, { recursive: true, force: true })
  return { ...result, painted, output }
}

test('SIGINT (phi leaves it to Node): paints the hostname, then dies by SIGINT as before', async () => {
  const { code, signal, painted, output } = await sigintChild('none')
  assert.equal(signal, 'SIGINT', `default disposition kept (code ${code})`)
  assert.equal(painted, `${SHORT_HOST}\n`)
  assert.equal(output, '')
})

test('SIGINT next to phi\'s signal-exit listener: no deadlock, dies by SIGINT, hostname painted', async () => {
  const { code, signal, painted, output } = await sigintChild('signal-exit')
  assert.equal(signal, 'SIGINT', `signal-exit re-raised once alone (code ${code})`)
  assert.equal(painted, `${SHORT_HOST}\n`)
  assert.equal(output, '')
})

test('SIGINT with two copies of this hook: dies by SIGINT', async () => {
  const { code, signal, painted, output } = await sigintChild('signal-exit', 2)
  assert.equal(signal, 'SIGINT', `default disposition kept (code ${code})`)
  assert.ok(painted.startsWith(`${SHORT_HOST}\n`))
  assert.equal(output, '')
})

test('SIGINT with a listener that handles it: that listener still decides the outcome', async () => {
  const { code, signal, output } = await sigintChild('keeps-alive')
  assert.equal(code, 7)
  assert.equal(signal, null)
  assert.equal(output, '')
})

test('drift guard: only the activation gate and the devbox quit reset differ from the Forca 8766bf4406 render', () => {
  const ours = readFileSync(new URL('../devbox-phi-status.ts', import.meta.url), 'utf8')
  const forca = readFileSync(new URL('fixtures/orca-titlebar-spinner.8766bf4406.ts', import.meta.url), 'utf8')
  const body = (source: string) => source.slice(source.indexOf('function processName('))
  const forcaBody = body(forca)
  assert.ok(forcaBody.endsWith('    stopAnimation(ctx)\n  })\n}\n'), 'fixture ends with the session_shutdown handler')
  const expected = forcaBody
    // Delta 1: activation gate (and the lifetime block reusing its key).
    .replace('  if (!process.env.ORCA_PANE_KEY) return\n', '  const paneKey = resolvePaneKey()\n  if (!paneKey) return\n')
    .replace('  const paneKey = process.env.ORCA_PANE_KEY\n', '')
    // Delta 2: the devbox-only quit reset, registered last.
    .replace(/\n\}\n$/, '\n  if (ownsMarker && !process.env.ORCA_PANE_KEY) resetDevboxPaneTitleOnQuit(on)\n}\n')
  assert.equal(body(ours), expected)
  assert.ok(!ours.includes('@orca-managed-pi-extension'), 'not marked as Forca-managed')
})
