# Mutagen v0.18.1 documentation-vs-reality audit

Task T-009. Audited 2026-08-29 from the wrapper source and the official Mutagen
v0.18.1 source tag. The official documentation site was reachable, but it does not
publish a version selector. **Source-confirmed** means the exact v0.18.1 source
tag. **Documentation-unverified** means the evidence was not present in the docs;
it is not a guess.

## Audit tables

- [Commands, flags, and environment](audit-commands.md)
- [Output shape and backend assumptions](audit-output.md)
- [SSH trust, ProxyJump, upgrade, downgrade, and staging](audit-transport.md)

Every row records the assumption, exact local file and line, v0.18.1 status, and
blast radius. The tables include the imported argv/output/backend modules on which
`mutagen-cli.ts` and `mutagen-sync-backend.ts` rely.

## Official evidence consulted

- SSH: <https://mutagen.io/documentation/transports/ssh/>
- Daemon: <https://mutagen.io/documentation/introduction/daemon/>
- Configuration: <https://mutagen.io/documentation/introduction/configuration/>
- Synchronization: <https://mutagen.io/documentation/synchronization/>
- Ignores: <https://mutagen.io/documentation/synchronization/ignores/>
- Staging: <https://mutagen.io/documentation/synchronization/staging/>
- Watching: <https://mutagen.io/documentation/synchronization/watching/>
- Permissions: <https://mutagen.io/documentation/synchronization/permissions/>
- Exact source: <https://github.com/mutagen-io/mutagen/tree/v0.18.1>

## Ranked findings

1. **Critical — `--no-global-configuration` is appended to commands that do not
   register it.** v0.18.1 registers it on create only (plus forward create and
   project start). List, monitor, actions, and daemon calls reject it. This blocks
   normal sync operation and the upgrade rollback path.

2. **Verified — monitor output is newline-delimited in v0.18.1.** A real-binary
   capture contained seven newlines, and each line was independently valid JSON.
   `mutagen-cli-monitor-framing.ts` tolerates both newline-separated and
   concatenated frames for compatibility.

3. **High — exclusions use rsync-style `- ` prefixes as Mutagen patterns.** Official
   ignore docs describe Git-like patterns, not rsync filter records. Credentials,
   sessions, VCS data, and generated state may therefore sync.

4. **High — the parser models fields absent from the v0.18.1 public session.** Watch
   is flattened, timestamps are absent, and conflicts are change trees. This yields
   false watch/lag state and fails closed on real conflicts.

5. **High — downgrade is not verified.** The helper snapshots and restores on an
   upgrade failure, but never proves an older binary can read newer state. App
   downgrade remains blocked.

6. **Medium/high — ProxyJump host-key handling is not confirmed by Mutagen docs.**
   OpenSSH should check each host, but the real daemon must prove final and hop keys.
   The gated fixture exercises both.

7. **Medium — fingerprint is metadata-only.** The materializer never derives a
   fingerprint from the approved key, and currentness ignores algorithm/public-key
   changes. Identity and wire trust can diverge.

8. **Medium — phase mapping assumes `transfer` or `sync`, absent from the v0.18.1
   status enum.** Reconciling, transitioning, and saving need explicit mapping for
   truthful UI/SLO state.

The real-binary fixture is gated because approval is pending. A skipped run is
environmental evidence, not transport or SLO evidence.
