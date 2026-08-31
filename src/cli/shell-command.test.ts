import { describe, expect, it } from 'vitest'
import { parseArgs } from './args'
import { parseDevboxShellCommand } from './shell-command'

function command(argv: string[]) {
  const parsed = parseArgs(argv)
  return parseDevboxShellCommand(parsed.positionalArgs ?? [], parsed.flags)
}

describe('devbox shell verb parser', () => {
  it('parses bare attach, new, id/name attach, ls, rm, and rm --all', () => {
    expect(command(['shell'])).toEqual({ verb: 'attach' })
    expect(command(['shell', 'new'])).toEqual({ verb: 'new' })
    expect(command(['shell', 'new', 'agents'])).toEqual({ verb: 'new', name: 'agents' })
    expect(command(['shell', 'new', 'agents', '--cwd', '/home/felipe'])).toEqual({ verb: 'new', name: 'agents', cwd: '/home/felipe' })
    expect(command(['shell', '12'])).toEqual({ verb: 'attach', target: '12' })
    expect(command(['shell', 'agents'])).toEqual({ verb: 'attach', target: 'agents' })
    expect(command(['shell', 'ls'])).toEqual({ verb: 'list' })
    expect(command(['shell', 'rm', '12'])).toEqual({ verb: 'remove', target: '12', all: false })
    expect(command(['shell', 'rm', '--all'])).toEqual({ verb: 'remove', all: true })
  })

  it('keeps the v0.1.5 flag forms as hidden aliases', () => {
    expect(command(['shell', '--name', 'agents'])).toEqual({ verb: 'attach', target: 'agents' })
    expect(command(['shell', '--list'])).toEqual({ verb: 'list' })
    expect(command(['shell', '--kill', '12'])).toEqual({ verb: 'remove', target: '12', all: false })
  })

  it('rejects ambiguous or incomplete verbs', () => {
    expect(() => command(['shell', 'new', 'one', 'two'])).toThrow('Usage: devbox shell new [name]')
    expect(() => command(['shell', '--cwd', '/tmp'])).toThrow('only supported with')
    expect(() => command(['shell', 'ls', '--cwd', '/tmp'])).toThrow('only supported with')
    expect(() => command(['shell', 'rm'])).toThrow('Usage: devbox shell rm <id-or-name> | --all')
    expect(() => command(['shell', 'rm', 'one', '--all'])).toThrow('Usage: devbox shell rm <id-or-name> | --all')
    expect(() => command(['shell', '--kill'])).toThrow('--kill requires a session name.')
    expect(() => command(['shell', '--list', '--name', 'one'])).toThrow('cannot be combined')
  })
})
