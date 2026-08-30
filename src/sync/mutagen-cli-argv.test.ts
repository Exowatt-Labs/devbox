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
    expect(ignoreArguments.every((argument) => !argument.startsWith('--ignore=- '))).toBe(true)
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
