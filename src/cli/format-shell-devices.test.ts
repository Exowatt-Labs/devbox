import { describe, expect, it } from 'vitest'
import { visibleWidth } from './presentation'
import { createPresentation } from './presentation'
import { renderShellDevicesStage } from './format-shell-devices'

const value = {
  scope: 'all-devices',
  defaultProfileId: 'roam',
  devices: [
    {
      device: 'exodell', host: '100.115.247.85', port: 22, username: 'felipe',
      profiles: [{ profileId: 'roam', default: true, reachable: true, mostRecentId: 2, sessions: [
        { id: 1, name: 'macmini', sessionName: 'devbox-roam-1-macmini', created: 1_735_725_600, attached: false, lastUsed: 1_735_725_660, currentCommand: 'node', currentTitle: 'agent title', mostRecent: false },
        { id: 2, name: 'ansyshuge', sessionName: 'devbox-roam-2-ansyshuge', created: 1_735_725_700, attached: true, lastUsed: 1_735_725_760, currentCommand: 'bash', currentTitle: '', mostRecent: true }
      ] }, { profileId: 'exowatt', device: 'exodell', default: false, reachable: false, error: 'connection refused', mostRecentId: null, sessions: [] }]
    },
    { device: 'macmini', host: '100.112.175.26', port: 22, username: 'felipearce', profiles: [{ profileId: 'macmini', default: false, reachable: true, mostRecentId: 1, sessions: [{ id: 1, name: 'macmini', sessionName: 'devbox-macmini-1-macmini', created: 1_735_725_500, attached: false, lastUsed: 1_735_725_550, currentCommand: 'zsh', currentTitle: '', mostRecent: false }] }] }
  ],
  sessionCount: 3,
  mostRecent: { profileId: 'roam', device: 'exodell', id: 2, name: 'ansyshuge' }
}

describe('all-device shell rendering', () => {
  it('groups devices, marks the global most recent session, and respects width', () => {
    for (const width of [80, 120]) {
      const presentation = createPresentation({ width, color: 'never', env: { LANG: 'C', TERM: 'dumb' }, isTTY: false, unicode: false })
      const rendered = renderShellDevicesStage(presentation, 'shell ls', value)
      const output = [presentation.title(rendered.title ?? ''), presentation.status(rendered.status.kind, rendered.status.message), ...rendered.body].join('\n')
      expect(output).toContain('exodell')
      expect(output).toContain('macmini')
      expect(output).toContain('* 2')
      expect(output).toContain('profile exowatt: unreachable')
      expect(output.split('\n').every((line) => visibleWidth(line) <= width)).toBe(true)
    }
  })

  it('renders all-device cleanup counts and unreachable profiles', () => {
    const presentation = createPresentation({ width: 80, color: 'never', env: { LANG: 'C', TERM: 'dumb' }, isTTY: false, unicode: false })
    const result = renderShellDevicesStage(presentation, 'shell rm --unattached --all-devices', { scope: 'all-devices', count: 1, devices: [{ device: 'exodell', profiles: [{ profileId: 'roam', count: 1, sessions: ['devbox-roam-1'], reachable: true }, { profileId: 'exowatt', count: 0, sessions: [], reachable: false, error: 'offline' }] }] })
    expect(result.body.join('\n')).toContain('exodell: 1 closed')
    expect(result.body.join('\n')).toContain('unreachable')
  })
})
