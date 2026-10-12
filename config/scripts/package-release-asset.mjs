import { chmod, copyFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

const repoRoot = path.resolve(import.meta.dirname, '..', '..')
const releaseRoot = path.join(repoRoot, 'dist', 'release')
const allowedTargets = new Set(['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64'])

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    stdio: 'inherit',
    env: process.env
  })
  if (result.error) {
    throw result.error
  }
  if (result.status !== 0) {
    throw new Error(`${command} exited with status ${result.status ?? 'unknown'}`)
  }
}

async function main() {
  const target = process.argv[2]
  if (!allowedTargets.has(target)) {
    throw new Error(
      `Expected target ${[...allowedTargets].join(', ')} as argv[2]; received ${target ?? 'nothing'}`
    )
  }

  const executable = path.join(releaseRoot, `devbox-${target}`)
  const archive = path.join(releaseRoot, `devbox-${target}.tar.gz`)
  const staging = await mkdtemp(path.join(os.tmpdir(), 'devbox-release-'))

  try {
    await mkdir(releaseRoot, { recursive: true })
    await copyFile(executable, path.join(staging, 'devbox'))
    await chmod(path.join(staging, 'devbox'), 0o755)
    await writeFile(
      path.join(staging, 'README.md'),
      `# Devbox ${target}\n\nThis archive contains the Devbox executable for ${target}.\n\nInstall it with the release installer or place the devbox executable on your PATH.\n`
    )
    await rm(archive, { force: true })
    run('tar', ['-czf', archive, '-C', staging, 'devbox', 'README.md'])
  } finally {
    await rm(staging, { recursive: true, force: true })
  }

  console.log(`Release asset ready: ${path.relative(repoRoot, archive)}`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
