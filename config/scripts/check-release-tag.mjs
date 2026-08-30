import { readFile } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

const repoRoot = path.resolve(import.meta.dirname, '..', '..')
const packagePath = path.join(repoRoot, 'package.json')
const tag = process.argv[2]

async function main() {
  if (!tag || !/^v\d+\.\d+\.\d+$/u.test(tag)) {
    throw new Error(`Release tag must match v<major>.<minor>.<patch>; received ${tag ?? 'nothing'}`)
  }

  const packageJson = JSON.parse(await readFile(packagePath, 'utf8'))
  const expectedTag = `v${packageJson.version}`
  if (tag !== expectedTag) {
    throw new Error(`Release tag ${tag} does not match package.json version tag ${expectedTag}`)
  }

  console.log(`Release tag OK: ${tag}`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
