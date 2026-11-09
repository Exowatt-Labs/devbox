import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// The phi extensions under integrations/phi ship as phi hub bundles with no dependencies, so
// their unit tests use node:test (`node --test test/` in the extension folder). This runs them
// as part of `pnpm test` so CI covers them too.

const repoRoot = path.resolve(import.meta.dirname, '..', '..')

describe('phi integrations', () => {
  it('transfer-to-devbox: node --test test/ passes', () => {
    const dir = path.join(repoRoot, 'integrations', 'phi', 'transfer-to-devbox')
    const files = readdirSync(path.join(dir, 'test')).filter((name) => name.endsWith('.test.ts')).map((name) => path.join('test', name))
    expect(files.length).toBeGreaterThan(0)
    const result = spawnSync(process.execPath, ['--test', ...files], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 60_000
    })
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
  })
})
