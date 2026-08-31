/** This file guards docs/INTEROP.md so a future change fails loudly rather than breaking Forca. */
import { describe, expect, it } from 'vitest'
import {
  allocateDevboxShellId,
  buildDevboxShellAttachCommand,
  buildDevboxShellSessionName,
  devboxShellSessionPrefix,
  parseDevboxShellSessionName,
  sanitizeDevboxShellComponent
} from './shell'

describe('docs/INTEROP.md contract', () => {
  it('keeps the documented session-name scheme and sanitization rules', () => {
    expect(devboxShellSessionPrefix(' profile / one ')).toBe('devbox-profile-one-')
    expect(sanitizeDevboxShellComponent('  worker α / "one"  ')).toBe('worker-one')
    expect(sanitizeDevboxShellComponent('name with spaces')).toBe('name-with-spaces')
    expect(sanitizeDevboxShellComponent('name"quoted')).toBe('name-quoted')
    expect(() => sanitizeDevboxShellComponent(' \u2603 " ')).toThrow()
    expect(() => sanitizeDevboxShellComponent('')).toThrow()

    const long = 'x'.repeat(120)
    expect(sanitizeDevboxShellComponent(long)).toBe('x'.repeat(96))

    const sessionName = buildDevboxShellSessionName(' profile / one ', 3, ' worker / one ')
    expect(sessionName).toBe('devbox-profile-one-3-worker-one')
    expect(parseDevboxShellSessionName(' profile / one ', sessionName)).toEqual({
      id: 3,
      name: 'worker-one',
      sessionName
    })
    expect(parseDevboxShellSessionName(' profile / one ', 'devbox-other-3-worker-one')).toBeUndefined()
    expect(parseDevboxShellSessionName(' profile / one ', 'devbox-profile-one-3-')).toBeUndefined()
    expect(allocateDevboxShellId([{ id: 1 }, { id: 3 }])).toBe(2)
  })

  it('keeps the exact tmux option lines before new-session', () => {
    const sessionName = buildDevboxShellSessionName('roam', 3, 'worker')
    const attach = buildDevboxShellAttachCommand(sessionName, '/remote/root')
    const lines = attach.split('\n')
    const options = lines.slice(3, 6)
    const newSessionIndex = lines.findIndex((line) => line.includes('tmux new-session'))

    expect(options).toEqual([
      'tmux set-option -g extended-keys on 2>/dev/null || tmux set-option -s extended-keys on',
      'tmux set-option -g mouse on 2>/dev/null || tmux set-option -s mouse on',
      'tmux set-option -g history-limit 100000'
    ])
    expect(newSessionIndex).toBe(7)
    for (const option of options) {
      expect(lines.indexOf(option)).toBeLessThan(newSessionIndex)
    }
    expect(lines[newSessionIndex]).toBe('  tmux new-session -d -s "$session" -c "$cwd"')

    const credentialAttach = buildDevboxShellAttachCommand(sessionName, '/remote/root', 'roam')
    expect(credentialAttach.split('\n')[7]).toBe(
      "  tmux new-session -d -s \"$session\" -c \"$cwd\" 'set -a; . /dev/shm/devbox-roam.env 2>/dev/null; set +a; exec $SHELL'"
    )
  })
})
