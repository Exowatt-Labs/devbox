# Audit: SSH trust, ProxyJump, upgrade, downgrade, and staging

<table>
<thead>
<tr><th>Assumption</th><th>Local assertion</th><th>v0.18.1 status</th><th>Blast radius</th></tr>
</thead>
<tbody>
<tr>
<td><code>user@alias:path</code> is passed as an SSH endpoint.</td>
<td><code>devbox-mutagen-ssh-config.ts:235-249</code></td>
<td>Documentation-confirmed by SSH endpoint syntax.</td>
<td>Mutagen cannot connect or targets the wrong path.</td>
</tr>
<tr>
<td>A relative remote path resolves under the user's home.</td>
<td><code>devbox-mutagen-ssh-config.ts:245-249</code></td>
<td>Documentation-confirmed for SSH synchronization URLs.</td>
<td>The fixture or production syncs to an unexpected absolute path.</td>
</tr>
<tr>
<td><code>[host]:port</code> is the known_hosts token for non-22 endpoints.</td>
<td><code>devbox-mutagen-ssh-config.ts:60-62,142-144</code></td>
<td><strong>CONFIRMED:</strong> real v0.18.1 fixture uses a random non-22 port and connects.</td>
<td>Pinning rejects every port or does not protect the intended host.</td>
</tr>
<tr>
<td>Strict checking and an app-owned known_hosts file pin the final host.</td>
<td><code>devbox-mutagen-ssh-config.ts:121-152</code></td>
<td><strong>CONFIRMED:</strong> real v0.18.1 sync succeeds only with the pinned entry.</td>
<td>A wrong key could be accepted, or every transport could fail closed.</td>
</tr>
<tr>
<td>Global known_hosts is disabled.</td>
<td><code>devbox-mutagen-ssh-config.ts:126-128,150</code></td>
<td><strong>CONFIRMED:</strong> real v0.18.1 session uses the app-owned file with global entries disabled.</td>
<td>User/global entries can unexpectedly affect trust if omitted.</td>
</tr>
<tr>
<td>ProxyJump aliases pin each hop in the same known_hosts file.</td>
<td><code>devbox-mutagen-ssh-config.ts:212-223</code></td>
<td><strong>CONFIRMED:</strong> real v0.18.1 proxy session pins the hop and final host.</td>
<td>A jump host may be unpinned, or final access may fail only through a hop.</td>
</tr>
<tr>
<td>Changed alias, endpoint, or key is detected as stale.</td>
<td><code>devbox-mutagen-ssh-config.ts:155-169,243-259</code></td>
<td><strong>CONFIRMED:</strong> real fixture rejects stale material and connects with changed material.</td>
<td>Roaming can continue with stale trust material.</td>
</tr>
<tr>
<td>Approved fingerprint and public key are mutually verified.</td>
<td><code>devbox-mutagen-ssh-config.ts:94-113</code></td>
<td><strong>Not implemented:</strong> code never hashes publicKey.</td>
<td>Metadata fingerprint and wire-level key can diverge.</td>
</tr>
<tr>
<td>Changing approved key material invalidates currentness.</td>
<td><code>devbox-mutagen-ssh-config.ts:155-169</code></td>
<td><strong>Fragile:</strong> currentness compares fingerprint, not algorithm/publicKey.</td>
<td>A reused or misreported fingerprint can preserve stale currentness.</td>
</tr>
<tr>
<td>No control socket, agent, or X11 forwarding is used.</td>
<td><code>devbox-mutagen-ssh-config.ts:127-137,146-152</code></td>
<td><strong>CONFIRMED:</strong> real session config asserts all forwarding/control restrictions.</td>
<td>Defaults can create shared connections or expose an agent if omitted.</td>
</tr>
<tr>
<td>Flush and pause all owned sessions before binary replacement.</td>
<td><code>mutagen-cli-upgrade.ts:21-28</code></td>
<td>Docs-unverified sequencing policy.</td>
<td>An active session can write during replacement or lose a checkpoint.</td>
</tr>
<tr>
<td>Daemon stop/start is required around an upgrade.</td>
<td><code>mutagen-cli-upgrade.ts:29-36</code></td>
<td>Documentation-confirmed by daemon upgrade guidance.</td>
<td>RPC can be incompatible across versions if omitted.</td>
</tr>
<tr>
<td>A post-stop data snapshot is sufficient for rollback.</td>
<td><code>mutagen-cli-upgrade.ts:30-45</code></td>
<td>Docs-unverified application rollback contract.</td>
<td>Failure can leave binary and data generations mismatched.</td>
</tr>
<tr>
<td>The same flow safely supports downgrade.</td>
<td><code>mutagen-cli-upgrade.ts:7-45</code></td>
<td><strong>Docs-unverified and unproven:</strong> no older-binary read test exists.</td>
<td><strong>High:</strong> app downgrade can reject, corrupt, or mutate sessions.</td>
</tr>
<tr>
<td>Configuration is locked at session creation, including staging.</td>
<td><code>mutagen-cli-argv.ts:68-83</code></td>
<td>Documentation-confirmed by configuration docs.</td>
<td>Bad staging or ignores require recreation, not a later flag change.</td>
</tr>
<tr>
<td><code>neighboring</code> staging is safe for every SSH endpoint.</td>
<td><code>mutagen-cli-argv.ts:80</code></td>
<td>Docs describe sibling/same-filesystem behavior, not universal remote safety.</td>
<td><strong>Medium/high:</strong> cross-filesystem, permission, or rename failures halt sync.</td>
</tr>
<tr>
<td>Transport identity fencing is safe after a change.</td>
<td><code>mutagen-sync-backend-session.ts:215-230</code></td>
<td><strong>CONFIRMED:</strong> real fixture rejects stale material before reuse.</td>
<td>A stale session may be paused, resumed, flushed, or terminated under changed trust.</td>
</tr>
<tr>
<td>Backend list/terminate uses only the currently scoped profile.</td>
<td><code>mutagen-sync-backend-session.ts:148-177</code></td>
<td>Docs-unverified application ownership policy.</td>
<td>Label drift can leave foreign sessions alive or select the wrong one.</td>
</tr>
</tbody>
</table>

## Real-binary transport evidence

Run with Mutagen v0.18.1 at
`/home/felipe/.local/opt/mutagen-0.18.1/extracted/mutagen` on 2026-08-29:

```text
DEVBOX_TRANSPORT_FIXTURE=1 DEVBOX_TRANSPORT_MUTAGEN_BINARY=.../mutagen
./node_modules/.bin/vitest run --config config/vitest.config.ts \
  src/main/devbox/harness/transport/transport-fixture.test.ts --reporter=verbose
1 passed; 1 test passed; 9.19s
```

- **Host-key pinning through Mutagen/OpenSSH — CONFIRMED.** A real sync connected
  only with the app-owned known_hosts entry and `StrictHostKeyChecking yes`.
- **`[host]:port` known-hosts behavior — CONFIRMED.** The fixture uses a random
  non-22 loopback port; the direct real sync succeeded with the bracketed token.
- **ProxyJump hop and final-host pinning — CONFIRMED.** A real proxy session
  reached the changed final server through the hop; the fixture observed a
  `direct-tcpip` hop.
- **Changed alias/endpoint/key handling — CONFIRMED.** Changing profile,
  endpoint/port, and host key made the original material stale and
  `assertCurrent()` rejected it; changed material connected in the real proxy
  session.
- **StrictHostKeyChecking, ControlMaster, agent/X11, and ClearAllForwardings —
  CONFIRMED.** The real-session config asserts `StrictHostKeyChecking yes`,
  `ControlMaster no`, `ControlPath none`, `ForwardAgent no`, `ForwardX11 no`,
  and `ClearAllForwardings yes`.
- **Transport identity fencing — CONFIRMED.** The stale initial material was
  rejected before reuse after endpoint and approved-key changes.

The transport test separately probes monitor with a bounded cancellation. The
exact argv was `mutagen sync monitor --template={{json .}} transport-direct`; the
runner captured empty stdout before cancellation, and `mutagen-cli.ts:137-141`
reported the expected `operation_conflict/malformed-monitor-output`. This is an
unrelated monitor limitation, not a transport result, and is outside this write
set. Existing monitor protocol findings remain in `audit-output.md`.

Independently, the approved fingerprint/public-key cross-check remains
**WRONG / NOT IMPLEMENTED** at `devbox-mutagen-ssh-config.ts:94-113`; the code
does not hash the supplied public key. Do not treat the transport pass as evidence
that this metadata boundary is safe.

## Specific staging discrepancy

The v0.18.1 create CLI accepts generic, alpha-specific, and beta-specific staging
flags. The wrapper always emits only generic
`--stage-mode=neighboring` at `mutagen-cli-argv.ts:80`. Official staging docs say
neighboring mode uses a hidden sibling temporary directory and is valuable only
when the staging root shares a filesystem with the synchronization root. The docs
do not establish that every remote SSH filesystem, permission model, or root shape
can perform that sibling staging and atomic relocation. This is a required real
transport check, not a unit-test fact.

## ProxyJump and fingerprint boundary

The SSH docs confirm that Mutagen delegates to OpenSSH and that aliases are passed
to OpenSSH. They do not specify how a Mutagen release combines a `ProxyJump`
configuration with host-key fingerprints. The fixture creates separate local SSH2
hop and final servers, pins both host keys, and counts a direct-tcpip hop. That is stronger evidence than a generated-config assertion, and the real-binary
run above exercised it successfully.
