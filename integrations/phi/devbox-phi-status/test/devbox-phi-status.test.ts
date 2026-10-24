// Run: node --test test/   (Node >= 22.18 strips TypeScript types natively)
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import devboxPhiStatus, { resolveDevboxPaneKey, resolvePaneKey } from '../devbox-phi-status.ts'
import forcaTitlebar from './fixtures/orca-titlebar-spinner.8766bf4406.ts'

type Handler = (event: unknown, ctx: unknown) => unknown

const ENV_KEYS = ['ORCA_PANE_KEY', 'TMUX', 'TMUX_PANE', 'ORCA_PI_TITLE_MARKER_OWNED'] as const
const CWD = basename(process.cwd())
const SPINNER_RE = /^[\u2800-\u28ff] \u03c0 - research - /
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

test('a full turn in a separate process prints nothing to stdout/stderr', () => {
  // Why: a subprocess, because node:test owns this process's stdout.
  const script = `
    const { default: ext } = await import(${JSON.stringify(new URL('../devbox-phi-status.ts', import.meta.url).href)})
    const handlers = new Map()
    const pi = { on: (n, h) => handlers.set(n, [...(handlers.get(n) ?? []), h]), getSessionName: () => 's' }
    const titles = []
    const ctx = { ui: { setTitle: (t) => titles.push(t) }, isIdle: () => true }
    const emit = async (n) => { for (const h of handlers.get(n) ?? []) await h({}, ctx) }
    ext(pi)
    await emit('agent_start'); await new Promise((r) => setTimeout(r, 200))
    await emit('ui_prompt_start'); await emit('ui_prompt_end'); await emit('agent_settled'); await emit('session_shutdown')
    if (titles.length < 3) process.exitCode = 3
  `
  const env = { ...process.env, TMUX: '/tmp/tmux-1000/devbox-sub,1,0', TMUX_PANE: '%1' }
  delete env.ORCA_PANE_KEY
  delete env.ORCA_PI_TITLE_MARKER_OWNED
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr, '')
})

test('drift guard: only the activation differs from the Forca 8766bf4406 render', () => {
  const ours = readFileSync(new URL('../devbox-phi-status.ts', import.meta.url), 'utf8')
  const forca = readFileSync(new URL('fixtures/orca-titlebar-spinner.8766bf4406.ts', import.meta.url), 'utf8')
  const body = (source: string) => source.slice(source.indexOf('function processName('))
  const expected = body(forca)
    .replace('  if (!process.env.ORCA_PANE_KEY) return\n', '  const paneKey = resolvePaneKey()\n  if (!paneKey) return\n')
    .replace('  const paneKey = process.env.ORCA_PANE_KEY\n', '')
  assert.equal(body(ours), expected)
  assert.ok(!ours.includes('@orca-managed-pi-extension'), 'not marked as Forca-managed')
})
