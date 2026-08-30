import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { createDevboxError, type DevboxError } from '../shared/devbox-errors'
import { isDevboxProfilesEnabled, type DevboxOperationEnvelope } from '../shared/devbox-types'

export const DEVBOX_OPERATION_JOURNAL_SCHEMA_VERSION = 1 as const
export type DevboxOperationJournalRecord = {
  schemaVersion: typeof DEVBOX_OPERATION_JOURNAL_SCHEMA_VERSION
  recordId: string
  sequence: number
  operation: DevboxOperationEnvelope
  checksum: string
}
export type DevboxOperationJournalCheckpoint = {
  lastSequence: number
  operations: readonly DevboxOperationEnvelope[]
  checksum: string
}
export type DevboxJournalReplay = {
  status: 'ok' | 'truncated-tail' | 'corrupt'
  checkpointStatus: 'missing' | 'valid' | 'invalid'
  operations: readonly DevboxOperationEnvelope[]
  recordsRead: number
  recordsApplied: number
  duplicateRecords: number
  lastSequence: number
  error?: DevboxError
}
type RecordValue = Record<string, unknown>
const record = (value: unknown): value is RecordValue =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const timestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const json = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(json).join(',')}]`
    : record(value)
      ? `{${Object.keys(value)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${json(value[key])}`)
          .join(',')}}`
      : JSON.stringify(value)
const digest = (value: unknown): string => createHash('sha256').update(json(value)).digest('hex')
const read = (path: string): string => (existsSync(path) ? readFileSync(path, 'utf8') : '')
function validRecord(value: unknown): value is DevboxOperationJournalRecord {
  if (
    !record(value) ||
    value.schemaVersion !== 1 ||
    !timestamp(value.sequence) ||
    !record(value.operation) ||
    !text(value.operation.operationId) ||
    !text(value.checksum)
  ) {
    return false
  }
  const typed = value as DevboxOperationJournalRecord
  const { checksum: _checksum, ...unsigned } = typed
  void _checksum
  return typed.checksum === digest(unsigned)
}
function validCheckpoint(value: unknown): value is DevboxOperationJournalCheckpoint {
  if (
    !record(value) ||
    !timestamp(value.lastSequence) ||
    !Array.isArray(value.operations) ||
    !text(value.checksum)
  ) {
    return false
  }
  const typed = value as DevboxOperationJournalCheckpoint
  const { checksum: _checksum, ...unsigned } = typed
  void _checksum
  return typed.checksum === digest(unsigned)
}
function scan(raw: string): {
  records: DevboxOperationJournalRecord[]
  truncated: boolean
  corrupt: boolean
} {
  if (!raw) {
    return { records: [], truncated: false, corrupt: false }
  }
  const lines = raw.split('\n'),
    terminated = raw.endsWith('\n'),
    records: DevboxOperationJournalRecord[] = []
  let truncated = false,
    corrupt = false
  lines.forEach((line, index) => {
    if (!line.trim()) {
      return
    }
    const tail = index === lines.length - 1 && !terminated
    try {
      const parsed: unknown = JSON.parse(line)
      if (validRecord(parsed)) {
        records.push(parsed)
      } else if (tail) {
        truncated = true
      } else {
        corrupt = true
      }
    } catch {
      if (tail) {
        truncated = true
      } else {
        corrupt = true
      }
    }
  })
  return { records, truncated, corrupt }
}
export class DevboxOperationJournal {
  private readonly journalPath: string
  private readonly checkpointPath: string
  private readonly enabled: boolean
  constructor(options: {
    journalPath: string
    checkpointPath?: string
    env?: NodeJS.ProcessEnv
    enabled?: boolean
  }) {
    this.journalPath = options.journalPath
    this.checkpointPath = options.checkpointPath ?? `${options.journalPath}.checkpoint`
    this.enabled = options.enabled ?? isDevboxProfilesEnabled(options.env ?? process.env)
  }
  replay(): DevboxJournalReplay {
    if (!this.enabled) {
      return {
        status: 'ok',
        checkpointStatus: 'missing',
        operations: [],
        recordsRead: 0,
        recordsApplied: 0,
        duplicateRecords: 0,
        lastSequence: 0
      }
    }
    let checkpoint: DevboxOperationJournalCheckpoint | null = null
    let checkpointStatus: DevboxJournalReplay['checkpointStatus'] = 'missing'
    if (existsSync(this.checkpointPath)) {
      try {
        const parsed: unknown = JSON.parse(read(this.checkpointPath))
        checkpoint = validCheckpoint(parsed) ? parsed : null
        checkpointStatus = checkpoint ? 'valid' : 'invalid'
      } catch {
        checkpointStatus = 'invalid'
      }
    }
    const result = scan(read(this.journalPath)),
      byId = new Map<string, DevboxOperationEnvelope>()
    for (const operation of checkpoint?.operations ?? []) {
      byId.set(operation.operationId, operation)
    }
    const seen = new Set<string>(),
      sameSequence = new Map<string, string>()
    let applied = 0,
      duplicates = 0,
      lastSequence = checkpoint?.lastSequence ?? 0
    const records = [...result.records].sort(
      (a, b) => a.sequence - b.sequence || a.recordId.localeCompare(b.recordId)
    )
    for (const entry of records) {
      lastSequence = Math.max(lastSequence, entry.sequence)
      if (entry.sequence <= (checkpoint?.lastSequence ?? 0)) {
        duplicates++
        continue
      }
      const operationJson = json(entry.operation),
        sequenceKey = `${entry.sequence}:${entry.operation.operationId}`
      const prior = sameSequence.get(sequenceKey)
      if (prior !== undefined && prior !== operationJson) {
        return {
          status: 'corrupt',
          checkpointStatus,
          operations: [],
          recordsRead: records.length,
          recordsApplied: applied,
          duplicateRecords: duplicates,
          lastSequence,
          error: createDevboxError('journal_corrupt')
        }
      }
      sameSequence.set(sequenceKey, operationJson)
      const eventKey = `${sequenceKey}:${operationJson}`
      if (seen.has(eventKey)) {
        duplicates++
        continue
      }
      seen.add(eventKey)
      byId.set(entry.operation.operationId, entry.operation)
      applied++
    }
    const status: DevboxJournalReplay['status'] = result.corrupt
      ? 'corrupt'
      : result.truncated
        ? 'truncated-tail'
        : 'ok'
    return {
      status,
      checkpointStatus,
      operations: [...byId.values()].sort((a, b) => a.operationId.localeCompare(b.operationId)),
      recordsRead: records.length,
      recordsApplied: applied,
      duplicateRecords: duplicates,
      lastSequence,
      ...(status === 'corrupt'
        ? { error: createDevboxError('journal_corrupt') }
        : status === 'truncated-tail'
          ? { error: createDevboxError('journal_truncated') }
          : {})
    }
  }
  append(operation: DevboxOperationEnvelope, options: { recordId: string }) {
    if (!this.enabled) {
      return { status: 'disabled', error: createDevboxError('feature_disabled') }
    }
    if (!text(operation.operationId) || !text(options.recordId)) {
      return { status: 'rejected', error: createDevboxError('journal_corrupt') }
    }
    const current = this.replay()
    if (current.status !== 'ok') {
      return {
        status: 'rejected',
        error:
          current.error ??
          createDevboxError(
            current.status === 'truncated-tail' ? 'journal_truncated' : 'journal_corrupt'
          )
      }
    }
    const unsigned: Omit<DevboxOperationJournalRecord, 'checksum'> = {
      schemaVersion: 1,
      recordId: options.recordId,
      sequence: current.lastSequence + 1,
      operation
    }
    const entry = { ...unsigned, checksum: digest(unsigned) }
    const raw = read(this.journalPath),
      payload = `${raw && !raw.endsWith('\n') ? '\n' : ''}${JSON.stringify(entry)}\n`
    try {
      mkdirSync(dirname(this.journalPath), { recursive: true, mode: 0o700 })
      const fd = openSync(this.journalPath, 'a', 0o600)
      try {
        writeFileSync(fd, payload, 'utf8')
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
    } catch {
      return { status: 'rejected', error: createDevboxError('journal_corrupt') }
    }
    return { status: 'written', record: entry }
  }
  checkpoint() {
    if (!this.enabled) {
      return { status: 'disabled', error: createDevboxError('feature_disabled') }
    }
    const replay = this.replay()
    if (replay.status !== 'ok') {
      return {
        status: 'rejected',
        error:
          replay.error ??
          createDevboxError(
            replay.status === 'truncated-tail' ? 'journal_truncated' : 'journal_corrupt'
          )
      }
    }
    const unsigned: Omit<DevboxOperationJournalCheckpoint, 'checksum'> = {
      lastSequence: replay.lastSequence,
      operations: replay.operations
    }
    const checkpoint = { ...unsigned, checksum: digest(unsigned) },
      tmp = `${this.checkpointPath}.${process.pid}.${Date.now()}.tmp`
    try {
      mkdirSync(dirname(this.checkpointPath), { recursive: true, mode: 0o700 })
      const fd = openSync(tmp, 'w', 0o600)
      try {
        writeFileSync(fd, `${JSON.stringify(checkpoint, null, 2)}\n`, 'utf8')
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(tmp, this.checkpointPath)
    } catch {
      return { status: 'rejected', error: createDevboxError('journal_checkpoint_invalid') }
    }
    return { status: 'checkpointed', checkpoint }
  }
}
