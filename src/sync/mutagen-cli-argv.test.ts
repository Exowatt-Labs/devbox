import { describe, expect, it } from 'vitest'
import {
  buildMutagenActionArgs,
  buildMutagenCreateArgs,
  buildMutagenDaemonArgs,
  buildMutagenMonitorArgs,
  buildMutagenStateArgs
} from './mutagen-cli-argv'
import { MUTAGEN_JSON_TEMPLATE } from './mutagen-cli-types'

describe('Mutagen CLI argv', () => {
  it('renders canonical exclusions without rsync syntax', () => {
    const args = buildMutagenCreateArgs(
      {
        profileId: 'profile-one',
        sessionId: 'session-one',
        rootClassId: 'working',
        localRoot: '/local/project',
        remoteRoot: '/remote/project',
        mode: 'two-way-safe'
      },
      {
        remoteEndpoint: 'user@example:/remote/project',
        name: 'session-one',
        labels: {}
      }
    )
    const ignoreArguments = args.filter((argument) => argument.startsWith('--ignore='))

    expect(ignoreArguments).toContain('--ignore=node_modules/')
    expect(ignoreArguments).toContain('--ignore=.pi/agent/phi.env')
    expect(ignoreArguments).toContain('--ignore=**/*token*')
    expect(ignoreArguments.every((argument) => !argument.startsWith('--ignore=- '))).toBe(true)
  })

  it('renders resolved mode with only explicit exclusions', () => {
    const args = buildMutagenCreateArgs(
      {
        profileId: 'profile-one',
        sessionId: 'session-one',
        rootClassId: 'credentials',
        localRoot: '/local/.mcp-auth',
        remoteRoot: '/remote/.mcp-auth',
        mode: 'two-way-resolved',
        exclusionPolicy: 'explicit-only',
        excludes: ['*_lock.json', '*_debug.log']
      },
      {
        remoteEndpoint: 'user@example:/remote/.mcp-auth',
        name: 'session-one',
        labels: {}
      }
    )

    expect(args).toEqual([
      'sync',
      'create',
      '--no-global-configuration',
      '--mode=two-way-resolved',
      '--name=session-one',
      '--permissions-mode=portable',
      '--default-file-mode=0600',
      '--default-directory-mode=0700',
      '--symlink-mode=portable',
      '--watch-mode=portable',
      '--watch-polling-interval=10',
      '--stage-mode=neighboring',
      '--max-entry-count=2000000',
      '--max-staging-file-size=100 MB',
      '--ignore-vcs',
      '--ignore=*_lock.json',
      '--ignore=*_debug.log',
      '--',
      '/local/.mcp-auth',
      'user@example:/remote/.mcp-auth'
    ])
    expect(args).not.toContain('--ignore=**/*token*')
  })

  it('limits --no-global-configuration to sync create', () => {
    const nonCreateArgs = [
      buildMutagenStateArgs(['sync', 'list', '--label-selector=profile=one']),
      buildMutagenMonitorArgs('session-one'),
      buildMutagenActionArgs('pause', 'session-one'),
      buildMutagenActionArgs('resume', 'session-one'),
      buildMutagenActionArgs('flush', 'session-one'),
      buildMutagenActionArgs('terminate', 'session-one'),
      buildMutagenDaemonArgs('start'),
      buildMutagenDaemonArgs('stop')
    ]

    for (const args of nonCreateArgs) {
      expect(args).not.toContain('--no-global-configuration')
    }
    expect(buildMutagenStateArgs(['sync', 'list'])).toContain(`--template=${MUTAGEN_JSON_TEMPLATE}`)
    expect(buildMutagenMonitorArgs('session-one')).toContain(`--template=${MUTAGEN_JSON_TEMPLATE}`)
  })
})
