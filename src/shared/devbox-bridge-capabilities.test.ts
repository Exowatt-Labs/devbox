import { describe, expect, it } from 'vitest'
import {
  canUseDevboxBridgeCapability,
  issueDevboxBridgeCapability,
  isDevboxBridgeCapability,
  type DevboxManagedBridgeSession
} from './devbox-bridge-capabilities'
import type { DevboxAuthorityEpoch } from './devbox-types'

const session: DevboxManagedBridgeSession = {
  kind: 'managed-phi-session',
  profileId: 'profile-1',
  targetId: 'target-1',
  sessionId: 'phi-session-1',
  relayEpoch: 'opaque-epoch' as DevboxAuthorityEpoch,
  sshIdentity: {
    host: 'devbox.example.test',
    port: 22,
    username: 'felipe',
    hostKeyFingerprint: 'SHA256:abc123'
  }
}

describe('Devbox remote bridge capabilities', () => {
  it('is default-deny and gives detached jobs no capability', () => {
    expect(
      issueDevboxBridgeCapability(session, {
        capabilityId: 'cap-1',
        now: 100,
        env: {}
      })
    ).toEqual({ ok: false, reason: 'feature-disabled' })
    expect(
      issueDevboxBridgeCapability(
        { kind: 'detached-job', profileId: 'profile-1', targetId: 'target-1' },
        { capabilityId: 'cap-1', now: 100, env: { ORCA_FEATURE_DEVBOX_PROFILES: '1' } }
      )
    ).toEqual({ ok: false, reason: 'detached-job' })
  })

  it('issues only the existing MCP OAuth operation scope with a short TTL', () => {
    const result = issueDevboxBridgeCapability(session, {
      capabilityId: 'cap-1',
      now: 100,
      ttlMs: 1_000,
      operations: ['prepare', 'open'],
      env: { ORCA_FEATURE_DEVBOX_PROFILES: '1' }
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(isDevboxBridgeCapability(result.capability)).toBe(true)
      expect(result.capability.scope).toBe('remote-mcp-oauth')
      expect(result.capability.operations).toEqual(['prepare', 'open'])
      expect(canUseDevboxBridgeCapability(result.capability, 'prepare', 500)).toEqual({ ok: true })
      expect(canUseDevboxBridgeCapability(result.capability, 'close', 500)).toEqual({
        ok: false,
        reason: 'operation-denied'
      })
      expect(canUseDevboxBridgeCapability(result.capability, 'prepare', 1_100)).toEqual({
        ok: false,
        reason: 'expired'
      })
    }
  })
})
