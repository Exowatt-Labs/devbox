import { describe, expect, it, vi } from 'vitest'
import type { DevboxSshRunner, SshEndpoint } from '../shared/ssh-runner-types'
import * as terminalAttach from './shell-terminal-attach'
import { runDevboxShellWithLoginRelay, type DevboxShellLoginRelaySession } from './shell-login-relay-attach'

describe('shell login relay attach orchestration', () => {
  it('prepares the relay for each attempt, inserts the watcher, and tears it down', async () => {
    const endpoint: SshEndpoint = { host: 'hub.example', port: 22, username: 'felipe' }
    const runner: DevboxSshRunner = { command: vi.fn(async () => ''), script: vi.fn(async () => '') }
    const session: DevboxShellLoginRelaySession = {
      prepareAttempt: vi.fn(async () => ({ remoteForwards: ['/tmp/relay.sock:127.0.0.1:4000'], relay: { watcherScript: 'watcher-body' } })),
      stop: vi.fn(async () => undefined)
    }
    const factory = vi.fn(async () => session)
    const interactive = vi.spyOn(terminalAttach, 'runDevboxShellInteractive').mockResolvedValue(0)
    try {
      await runDevboxShellWithLoginRelay({
        profileId: 'roam',
        identity: { id: 1, sessionName: 'devbox-roam-1' },
        remoteCwd: '/home/felipe/roam',
        socketName: 'devbox-socket',
        endpoint,
        runner,
        markerInput: {
          profileId: 'roam',
          sessionId: 1,
          sessionName: 'devbox-roam-1',
          host: endpoint.host,
          port: endpoint.port,
          username: endpoint.username,
          program: 'shell',
          cliVersion: '0.5.0'
        },
        terminalMarkers: false,
        reconnect: false,
        loginRelay: factory,
        deviceLabel: 'exodell'
      })
      expect(factory).toHaveBeenCalledWith({ runner, deviceLabel: 'exodell' })
      expect(session.prepareAttempt).toHaveBeenCalledOnce()
      expect(interactive).toHaveBeenCalledWith(
        endpoint,
        expect.stringContaining('watcher-body'),
        expect.anything(),
        { terminalMarkers: false, remoteForwards: ['/tmp/relay.sock:127.0.0.1:4000'] }
      )
      expect(session.stop).toHaveBeenCalledOnce()
    } finally {
      interactive.mockRestore()
    }
  })

  it('continues without relay when preparation fails', async () => {
    const session: DevboxShellLoginRelaySession = {
      prepareAttempt: vi.fn(async () => { throw new Error('remote unavailable') }),
      stop: vi.fn(async () => undefined)
    }
    const interactive = vi.spyOn(terminalAttach, 'runDevboxShellInteractive').mockResolvedValue(0)
    try {
      await runDevboxShellWithLoginRelay({
        profileId: 'roam',
        identity: { id: 1, sessionName: 'devbox-roam-1' },
        remoteCwd: '/tmp',
        endpoint: { host: 'hub', port: 22, username: 'u' },
        runner: { command: vi.fn(async () => ''), script: vi.fn(async () => '') },
        markerInput: { profileId: 'roam', sessionId: 1, sessionName: 'devbox-roam-1', host: 'hub', port: 22, username: 'u', program: 'shell', cliVersion: '0.5.0' },
        terminalMarkers: false,
        reconnect: false,
        loginRelay: async () => session
      })
      expect(interactive).toHaveBeenCalledWith(expect.anything(), expect.not.stringContaining('watcher-body'), expect.anything(), { terminalMarkers: false })
      expect(session.stop).toHaveBeenCalledOnce()
    } finally {
      interactive.mockRestore()
    }
  })
})
