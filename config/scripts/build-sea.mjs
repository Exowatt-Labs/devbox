import { appendFile, chmod, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'

// `--target <os-arch>` cross-builds from the official Node binary of this exact version
// (nodejs.org, checked against its SHASUMS256.txt). Without it, the running node is used.
const NODE_VERSION = '24.22.2'
const TARGETS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64']

const repoRoot = path.resolve(import.meta.dirname, '..', '..')
const seaRoot = path.join(repoRoot, 'dist', 'sea')
const releaseRoot = path.join(repoRoot, 'dist', 'release')
const entry = process.env.DEVBOX_SEA_ENTRY
  ? path.resolve(process.env.DEVBOX_SEA_ENTRY)
  : path.join(repoRoot, 'src', 'cli', 'index.ts')
const esbuildBin = path.join(repoRoot, 'node_modules', 'esbuild', 'bin', 'esbuild')
const postjectBin = path.join(repoRoot, 'node_modules', 'postject', 'dist', 'cli.js')

function fail(message) {
  throw new Error(`SEA build failed: ${message}`)
}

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
    fail(`${command} exited with status ${result.status ?? 'unknown'}`)
  }
}

function platformTarget() {
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    fail(`unsupported operating system ${process.platform}; expected darwin or linux`)
  }
  if (process.arch !== 'arm64' && process.arch !== 'x64') {
    fail(`unsupported architecture ${process.arch}; expected arm64 or x64`)
  }
  return `${process.platform}-${process.arch}`
}

async function download(url) {
  const response = await fetch(url)
  if (!response.ok) {
    fail(`GET ${url} returned HTTP ${response.status}`)
  }
  return Buffer.from(await response.arrayBuffer())
}

let shasums
// The official node binary for target, downloaded once into dist/sea/node and verified
// against nodejs.org's SHASUMS256.txt on every use.
async function officialNode(target) {
  const name = `node-v${NODE_VERSION}-${target}`
  const dir = path.join(seaRoot, 'node', name)
  const archive = path.join(dir, `${name}.tar.gz`)
  const base = `https://nodejs.org/dist/v${NODE_VERSION}`
  shasums ??= (await download(`${base}/SHASUMS256.txt`)).toString('utf8')
  const expected = shasums
    .split('\n')
    .find((line) => line.endsWith(`  ${name}.tar.gz`))
    ?.split(' ')[0]
  await mkdir(dir, { recursive: true })
  if (!existsSync(archive)) {
    await writeFile(archive, await download(`${base}/${name}.tar.gz`))
  }
  const actual = createHash('sha256')
    .update(await readFile(archive))
    .digest('hex')
  if (actual !== expected) {
    await rm(archive, { force: true })
    fail(`${name}.tar.gz sha256 ${actual} does not match SHASUMS256.txt (${expected ?? 'missing'})`)
  }
  run('tar', ['-xzf', archive, '-C', dir, '--strip-components=2', `${name}/bin/node`])
  return path.join(dir, 'node')
}

async function main() {
  const { values } = parseArgs({ options: { target: { type: 'string' } } })
  const host = platformTarget()
  const target = values.target ?? host
  if (!TARGETS.includes(target)) {
    fail(`unsupported target ${target}; expected one of ${TARGETS.join(', ')}`)
  }
  const darwin = target.startsWith('darwin-')
  const macHost = process.platform === 'darwin'
  const seaEntry = path.join(seaRoot, 'devbox-sea.cjs')
  const seaConfig = path.join(seaRoot, 'sea-config.json')
  const blob = path.join(seaRoot, 'devbox.blob')
  const executable = path.join(releaseRoot, `devbox-${target}`)

  await mkdir(seaRoot, { recursive: true })
  await mkdir(releaseRoot, { recursive: true })
  await rm(seaEntry, { force: true })
  await rm(seaConfig, { force: true })
  await rm(blob, { force: true })
  await rm(executable, { force: true })

  run(esbuildBin, [
    entry,
    '--bundle',
    '--platform=node',
    '--format=cjs',
    '--target=node24',
    `--outfile=${seaEntry}`
  ])
  // The CLI's ESM entry guard is intentionally false in a CJS SEA bundle. Invoke
  // the exported main function explicitly so --version and normal commands run.
  await appendFile(seaEntry, '\nmain();\n')

  // useSnapshot/useCodeCache stay off (the default), so the blob is platform-independent:
  // a cross build makes it with the host's copy of the same pinned Node as the target.
  await writeFile(
    seaConfig,
    `${JSON.stringify(
      {
        main: seaEntry,
        output: blob,
        disableExperimentalSEAWarning: true
      },
      null,
      2
    )}\n`
  )

  const cross = values.target !== undefined
  run(cross ? await officialNode(host) : process.execPath, ['--experimental-sea-config', seaConfig])
  await copyFile(cross ? await officialNode(target) : process.execPath, executable)
  await chmod(executable, 0o755)

  if (darwin && macHost) {
    run('codesign', ['--remove-signature', executable])
  }

  // Node 24 embeds the complete postject fuse in its executable. The short
  // NODE_SEA prefix occurs more than once and is rejected by postject.
  // postject also drops an existing Mach-O signature (so the Linux path needs no removal).
  const postjectArgs = [
    executable,
    'NODE_SEA_BLOB',
    blob,
    '--sentinel-fuse',
    'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'
  ]
  if (darwin) {
    postjectArgs.push('--macho-segment-name', 'NODE_SEA')
  }
  run(process.execPath, [postjectBin, ...postjectArgs])

  // macOS refuses unsigned arm64 code: sign ad hoc (or with MAC_SIGN_IDENTITY on a Mac).
  // On Linux, rcodesign (apple-codesign) writes the same ad-hoc signature.
  if (darwin && macHost) {
    run('codesign', ['--sign', process.env.MAC_SIGN_IDENTITY || '-', executable])
  } else if (darwin) {
    run(process.env.RCODESIGN || 'rcodesign', ['sign', executable])
  }

  if (target === host) {
    run(executable, ['--version'])
  } else {
    console.log(`Skipping the --version smoke test: ${target} does not run on ${host}`)
  }
  console.log(`SEA executable ready: ${path.relative(repoRoot, executable)}`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
