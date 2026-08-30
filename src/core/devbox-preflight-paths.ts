import type { DevboxProfileV1 } from '../shared/devbox-types'
import { DevboxPathMapper, findDevboxCaseCollisionCandidates } from './devbox-path-mapper'
import {
  errorFor,
  inventoryEntries,
  makeCheck,
  type DevboxPreflightExec
} from './devbox-preflight-checks'
import type {
  DevboxExecRequest,
  DevboxInventoryEntry,
  DevboxPathIssue,
  DevboxPreflightCheck
} from './devbox-preflight-types'

const inventoryKindLine = [
  '  k="symlink" if stat.S_ISLNK(m) else "directory" if stat.S_ISDIR(m) else ',
  '"file" if stat.S_ISREG(m) else "fifo" if stat.S_ISFIFO(m) else ',
  '"device" if stat.S_ISCHR(m) or stat.S_ISBLK(m) else ',
  '"socket" if stat.S_ISSOCK(m) else "unknown"'
].join('')
const inventoryScript = [
  'import json,os,stat,sys',
  'for b,ds,fs in os.walk(sys.argv[1],followlinks=False):',
  ' for n in ds+fs:',
  '  p=os.path.join(b,n)',
  '  try:m=os.lstat(p).st_mode',
  '  except OSError:continue',
  inventoryKindLine,
  '  print(json.dumps({"path":p,"kind":k,"target":os.readlink(p) ' +
    'if k=="symlink" else None},ensure_ascii=False))',
  ''
].join('\n')

function inventoryCommand(root: string): DevboxExecRequest {
  return {
    command: 'python3',
    args: ['-c', inventoryScript, root]
  }
}

function createPathMapper(profile: DevboxProfileV1): DevboxPathMapper {
  return new DevboxPathMapper(profile)
}

function addCaseCollisionIssues(
  issues: DevboxPathIssue[],
  localPaths: readonly string[],
  remotePaths: readonly string[]
): ReadonlySet<string> {
  const localCandidates = findDevboxCaseCollisionCandidates(localPaths, 'local')
  const remoteCandidates = findDevboxCaseCollisionCandidates(remotePaths, 'remote')
  for (const candidate of [...localCandidates, ...remoteCandidates]) {
    issues.push({
      path: candidate.paths[0]!,
      reason: 'case-or-unicode-collision',
      candidates: candidate.paths
    })
  }
  return new Set(localCandidates.flatMap((candidate) => candidate.paths))
}

const remotePathIndexKey = (path: string): string => path.normalize('NFD').toLowerCase()

function addUnsupportedEntryIssues(
  issues: DevboxPathIssue[],
  entries: readonly DevboxInventoryEntry[],
  mapper: DevboxPathMapper,
  side: 'local-to-remote' | 'remote-to-local'
): void {
  for (const entry of entries) {
    if (['device', 'fifo', 'socket', 'unknown'].includes(entry.kind)) {
      issues.push({
        path: entry.path,
        reason: `unsupported-${entry.kind}`
      })
    }
    if (
      entry.kind === 'symlink' &&
      entry.target &&
      mapper.relocateSymlinkTarget(entry.target, side).status === 'out-of-root'
    ) {
      issues.push({
        path: entry.path,
        reason: 'out-of-root-link'
      })
    }
  }
}

export async function runPathChecks(
  profile: DevboxProfileV1,
  exec: DevboxPreflightExec,
  checks: DevboxPreflightCheck[],
  issues: DevboxPathIssue[]
): Promise<void> {
  const localResult = await exec('local', inventoryCommand(profile.roots.localRoot))
  const remoteResult = await exec('remote', inventoryCommand(profile.roots.remoteRoot))
  const local = inventoryEntries(localResult)
  const remote = inventoryEntries(remoteResult)
  const mapper = createPathMapper(profile)
  const localPaths = local.map((entry) => entry.path)
  const remotePaths = remote.map((entry) => entry.path)

  const localCollisionPaths = addCaseCollisionIssues(issues, localPaths, remotePaths)
  const remoteByComparablePath = new Map<string, DevboxInventoryEntry>()
  for (const entry of remote) {
    const key = remotePathIndexKey(entry.path)
    // Match remote.find's NFD/lowercase comparison and preserve its first match.
    if (!remoteByComparablePath.has(key)) {
      remoteByComparablePath.set(key, entry)
    }
  }
  addUnsupportedEntryIssues(issues, local, mapper, 'local-to-remote')
  addUnsupportedEntryIssues(issues, remote, mapper, 'remote-to-local')

  for (const entry of local) {
    if (localCollisionPaths.has(entry.path)) {
      continue
    }
    const mapped = mapper.map(entry.path)
    if (mapped.status !== 'mapped') {
      continue
    }

    const counterpart = remoteByComparablePath.get(remotePathIndexKey(mapped.mappedPath))
    if (counterpart && counterpart.path !== mapped.mappedPath) {
      issues.push({
        path: mapped.mappedPath,
        reason: 'case-or-unicode-collision',
        candidates: [mapped.mappedPath, counterpart.path]
      })
    }
    if (counterpart && counterpart.kind !== entry.kind) {
      issues.push({
        path: mapped.mappedPath,
        reason: 'path-type-conflict',
        candidates: [entry.path, counterpart.path]
      })
    }
  }

  const inventoryOk = localResult?.exitCode === 0 && remoteResult?.exitCode === 0
  const status = !inventoryOk ? 'unknown' : issues.length ? 'fail' : 'pass'
  checks.push(
    makeCheck(
      'path-safety',
      status,
      inventoryOk
        ? 'Resolve case/Unicode collisions, unsupported entries, and out-of-root links ' +
            'before accepting a baseline.'
        : 'Inventory both roots successfully before accepting a baseline.',
      true,
      { issueCount: issues.length },
      status === 'pass' ? undefined : errorFor('path-safety')
    )
  )
}
