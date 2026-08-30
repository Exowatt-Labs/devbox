import { describe, expect, it, vi } from 'vitest'
import type { DevboxSshRunner } from '../shared/ssh-runner-types'
import {
  buildDevboxCredentialEnvStageScript,
  buildDevboxShellEnvironmentRefreshScript,
  buildDevboxShellSourceCommand,
  parseDevboxEnvFile,
  stageDevboxCredentialEnv
} from './devbox-credential-env'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const TOKEN = 'synthetic-credential-value-7f2a'

function temporaryEnvFile(contents: string): string {
  const root = mkdtempSync(join(tmpdir(), 'devbox-env-'))
  const path = join(root, 'phi.env')
  writeFileSync(path, contents, { mode: 0o600 })
  return path
}

describe('credential env-file parser and staging', () => {
  it('accepts comments, blank lines, export prefixes, and CRLF while keeping values exact', () => {
    expect(parseDevboxEnvFile(`\r\n# comment\r\nexport FOO=one two\r\nBAR=${TOKEN}\r\nSPACED= value \r\n`)).toEqual({
      FOO: 'one two',
      BAR: TOKEN,
      SPACED: ' value '
    })
  })

  it('rejects malformed input with the source line number without echoing its value', () => {
    expect(() => parseDevboxEnvFile(`GOOD=yes\nthis is garbage=${TOKEN}\n`, '/tmp/credentials.env')).toThrow(
      'Invalid credential env file /tmp/credentials.env at line 2; expected KEY=VALUE.'
    )
    expect(() => parseDevboxEnvFile(`GOOD=yes\nthis is garbage=${TOKEN}\n`, '/tmp/credentials.env')).not.toThrow(TOKEN)
  })

  it('builds a stdin-only stage script with tmpfs, umask, chmod, and atomic replacement checks', () => {
    const script = buildDevboxCredentialEnvStageScript('roam', { TOKEN })
    expect(script).toContain('umask 077')
    expect(script).toContain('stat -f -c %T /dev/shm')
    expect(script).toContain('findmnt -n -o FSTYPE --target /dev/shm')
    expect(script).toContain('chmod 600 "$tmp"')
    expect(script).toContain('mv -f "$tmp" "$remote"')
    expect(script).toContain(`TOKEN='${TOKEN}'`)
    expect(script).not.toContain('rm -rf')
  })

  it('streams the local file as SSH script stdin and never includes its value in an SSH command', async () => {
    const path = temporaryEnvFile(`export SMOKE_TOKEN=${TOKEN}\n`)
    const scripts: string[] = []
    const commands: string[] = []
    const runner: DevboxSshRunner = {
      command: vi.fn(async (command) => { commands.push(command); return '' }),
      script: vi.fn(async (script) => { scripts.push(script); return '' })
    }
    await stageDevboxCredentialEnv(runner, 'roam', path)
    expect(scripts).toHaveLength(1)
    expect(scripts[0]).toContain(`SMOKE_TOKEN='${TOKEN}'`)
    expect(commands.join('\n')).not.toContain(TOKEN)
  })

  it('constructs a value-free tmux refresh command and sources the env file only in the attached shell', () => {
    const refresh = buildDevboxShellEnvironmentRefreshScript('roam', 'devbox-roam-1-smoke')
    execFileSync('bash', ['-n'], { input: refresh })
    const source = buildDevboxShellSourceCommand('roam')
    expect(refresh).toContain('tmux -C')
    expect(refresh).toContain('set-environment -t')
    expect(refresh).not.toContain(TOKEN)
    expect(source).toBe('set -a; . /dev/shm/devbox-roam.env 2>/dev/null; set +a; exec $SHELL')
  })
})
