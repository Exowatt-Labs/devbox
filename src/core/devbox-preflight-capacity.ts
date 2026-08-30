import type { DevboxProfileV1 } from '../shared/devbox-types'
import {
  errorFor,
  makeCheck,
  parseNumber,
  type DevboxPreflightExec
} from './devbox-preflight-checks'
import type {
  DevboxCapacityEstimate,
  DevboxMeasuredCapacity,
  DevboxPreflightCheck,
  DevboxPreflightDependencies,
  DevboxPreflightRunOptions
} from './devbox-preflight-types'

const GIB = 1024 ** 3

export async function runCapacityChecks(
  profile: DevboxProfileV1,
  deps: DevboxPreflightDependencies,
  options: DevboxPreflightRunOptions,
  exec: DevboxPreflightExec,
  checks: DevboxPreflightCheck[]
): Promise<DevboxMeasuredCapacity | undefined> {
  // GNU coreutils df rejects -P/-i combined with --output ("mutually
  // exclusive"), and the inode field is named `iavail`, not `ifree`
  // (verified against coreutils 9.4 on Ubuntu 24.04).
  const bytes = await exec('remote', {
    command: 'df',
    args: ['-B1', '--output=avail', profile.roots.remoteRoot]
  })
  const inodes = await exec('remote', {
    command: 'df',
    args: ['--output=iavail', profile.roots.remoteRoot]
  })
  const freeBytes = bytes?.exitCode === 0 ? parseNumber(bytes.stdout) : undefined
  const freeInodes = inodes?.exitCode === 0 ? parseNumber(inodes.stdout) : undefined
  const estimate =
    options.capacity ??
    (deps.capacityEstimator ? await deps.capacityEstimator().catch(() => undefined) : undefined)
  const component: DevboxCapacityEstimate = {
    leanSeedBytes: 0,
    trackedRestoreBytes: 0,
    syncStagingBytes: 0,
    runtimeGenerationBytes: 0,
    consistentWorkspaceBytes: 0,
    blockReserveBytes: 10 * GIB,
    inodeReserve: 100_000,
    ...estimate
  }
  const complete = Object.values(component).every(
    (value) => Number.isSafeInteger(value) && value >= 0
  )
  const requiredBytes =
    component.leanSeedBytes +
    component.trackedRestoreBytes +
    component.syncStagingBytes +
    component.runtimeGenerationBytes +
    component.consistentWorkspaceBytes +
    component.blockReserveBytes
  const requiredInodes = component.inodeReserve
  let capacity: DevboxMeasuredCapacity | undefined

  if (freeBytes !== undefined && freeInodes !== undefined && complete) {
    capacity = {
      ...component,
      freeBytes,
      freeInodes,
      requiredBytes,
      requiredInodes,
      byteDeficit: Math.max(0, requiredBytes - freeBytes),
      inodeDeficit: Math.max(0, requiredInodes - freeInodes)
    }
  }

  checks.push(
    makeCheck(
      'free-bytes',
      freeBytes === undefined ? 'unknown' : 'pass',
      'Ensure the remote workspace filesystem reports available bytes.',
      true,
      freeBytes === undefined ? undefined : { freeBytes },
      freeBytes === undefined ? errorFor('free-bytes') : undefined
    )
  )
  checks.push(
    makeCheck(
      'free-inodes',
      freeInodes === undefined ? 'unknown' : 'pass',
      'Ensure the remote workspace filesystem reports available inodes.',
      true,
      freeInodes === undefined ? undefined : { freeInodes },
      freeInodes === undefined ? errorFor('free-inodes') : undefined
    )
  )
  checks.push(
    makeCheck(
      'capacity',
      !capacity ? 'unknown' : capacity.byteDeficit || capacity.inodeDeficit ? 'fail' : 'pass',
      'Free the reported byte or inode deficit before pairing; no seed or provisioning write ' +
        'is permitted while capacity is short.',
      true,
      capacity
        ? {
            requiredBytes,
            requiredInodes,
            byteDeficit: capacity.byteDeficit,
            inodeDeficit: capacity.inodeDeficit
          }
        : undefined,
      !capacity
        ? errorFor('capacity')
        : capacity.byteDeficit || capacity.inodeDeficit
          ? errorFor('capacity', 'disk_pressure')
          : undefined
    )
  )

  const limits = await exec('remote', {
    command: 'bash',
    args: ['-c', 'printf "%s\\n%s\\n" "$(ulimit -u)" "$(ulimit -n)"']
  })
  const values = limits?.stdout.trim().split(/\s+/) ?? []
  const parseLimit = (value: string | undefined, minimum: number) =>
    value === 'unlimited' ||
    (value !== undefined && /^\d+$/.test(value) && Number(value) >= minimum)
  const limitsOk =
    limits?.exitCode === 0 &&
    values.length >= 2 &&
    parseLimit(values[0], 256) &&
    parseLimit(values[1], 1024)

  checks.push(
    makeCheck(
      'ulimit',
      limitsOk ? 'pass' : limits ? 'fail' : 'unknown',
      'Raise the remote nproc and file-descriptor limits to the reviewed workload budget.',
      true,
      values.length >= 2 ? { nproc: values[0]!, fileDescriptors: values[1]! } : undefined,
      limitsOk ? undefined : errorFor('ulimit')
    )
  )

  return capacity
}
