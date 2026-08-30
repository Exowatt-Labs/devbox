import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DevboxOperationJournal } from './devbox-operation-journal'
import type { DevboxAuthorityEpoch, DevboxOperationEnvelope } from '../shared/devbox-types'

const enabledEnv = { ORCA_FEATURE_DEVBOX_PROFILES: '1' }

function operation(operationId: string, updatedAt: number): DevboxOperationEnvelope {
  return {
    operationId,
    kind: 'sync',
    phase: 'ready',
    idempotencyKey: `idem-${operationId}`,
    cancellation: { requested: false },
    timestamps: { startedAt: 1, updatedAt },
    authorityEpoch: {
      epoch: `epoch-${updatedAt}` as DevboxAuthorityEpoch,
      sequence: updatedAt,
      owner: 'remote',
      observedAt: updatedAt,
      committedAt: updatedAt
    },
    status: {
      execution: { side: 'remote', state: 'running' },
      authority: { side: 'remote', state: 'owner' },
      freshness: { state: 'fresh', observedAt: updatedAt },
      conflict: { state: 'none' },
      drift: { state: 'none' },
      connectivity: { state: 'online' },
      auth: { state: 'healthy' },
      disk: { state: 'healthy', freeBytes: 100 }
    }
  }
}

function makeJournal() {
  const root = mkdtempSync(join(tmpdir(), 'forca-devbox-journal-'))
  return {
    root,
    journal: new DevboxOperationJournal({
      journalPath: join(root, 'operations.jsonl'),
      checkpointPath: join(root, 'operations.checkpoint'),
      env: enabledEnv
    })
  }
}

describe('DevboxOperationJournal', () => {
  it('appends checksummed records and checkpoints atomically', () => {
    const { journal } = makeJournal()
    const written = journal.append(operation('op-1', 1), { recordId: 'record-1' })
    expect(written.status).toBe('written')
    expect(journal.checkpoint()).toMatchObject({ status: 'checkpointed' })
    const replay = journal.replay()
    expect(replay.status).toBe('ok')
    expect(replay.checkpointStatus).toBe('valid')
    expect(replay.operations.map((entry) => entry.operationId)).toEqual(['op-1'])
  })

  it('replays duplicate records deterministically', () => {
    const { root, journal } = makeJournal()
    journal.append(operation('op-1', 1), { recordId: 'record-1' })
    const path = join(root, 'operations.jsonl')
    const raw = readFileSync(path, 'utf8')
    writeFileSync(path, `${raw}${raw}`)
    const replay = journal.replay()
    expect(replay.status).toBe('ok')
    expect(replay.duplicateRecords).toBe(1)
    expect(replay.operations).toHaveLength(1)
    expect(replay.operations[0]?.operationId).toBe('op-1')
  })

  it('detects a complete record with an invalid checksum', () => {
    const { root, journal } = makeJournal()
    journal.append(operation('op-1', 1), { recordId: 'record-1' })
    const path = join(root, 'operations.jsonl')
    const record = JSON.parse(readFileSync(path, 'utf8')) as { checksum: string }
    record.checksum = '0'.repeat(64)
    writeFileSync(path, `${JSON.stringify(record)}\n`)
    expect(journal.replay()).toMatchObject({
      status: 'corrupt',
      error: { code: 'journal_corrupt' }
    })
  })

  it('detects a truncated tail and refuses to append over it', () => {
    const { root, journal } = makeJournal()
    journal.append(operation('op-1', 1), { recordId: 'record-1' })
    const path = join(root, 'operations.jsonl')
    writeFileSync(path, `${readFileSync(path, 'utf8')} {"schemaVersion":1`)
    const replay = journal.replay()
    expect(replay.status).toBe('truncated-tail')
    expect(replay.operations.map((entry) => entry.operationId)).toEqual(['op-1'])
    expect(journal.append(operation('op-2', 2), { recordId: 'record-2' })).toMatchObject({
      status: 'rejected',
      error: { code: 'journal_truncated' }
    })
  })

  it('does no filesystem work while the feature is off', () => {
    const { root } = makeJournal()
    const journal = new DevboxOperationJournal({
      journalPath: join(root, 'off.jsonl'),
      env: {}
    })
    expect(journal.replay()).toMatchObject({ status: 'ok', checkpointStatus: 'missing' })
    expect(journal.append(operation('op-1', 1), { recordId: 'record-1' })).toMatchObject({
      status: 'disabled',
      error: { code: 'feature_disabled' }
    })
  })
})
