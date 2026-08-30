# Audit: output shape and backend assumptions

<table>
<thead>
<tr><th>Assumption</th><th>Local assertion</th><th>v0.18.1 status</th><th>Blast radius</th></tr>
</thead>
<tbody>
<tr>
<td>List JSON is one JSON array of public sessions.</td>
<td><code>mutagen-cli-output.ts:130-135</code></td>
<td>Confirmed: <code>sync/list.go:55-60</code> exports a slice.</td>
<td>Every list/create/adoption operation becomes malformed-state.</td>
</tr>
<tr>
<td>A record has identifier, name, labels, paused, status, cycles, conflicts.</td>
<td><code>mutagen-cli-output.ts:70-118</code></td>
<td>Mostly confirmed by <code>api/models/synchronization/session.go:10-53</code>.</td>
<td>Missing required fields fail closed; incorrect optional fields lie.</td>
</tr>
<tr>
<td>Enum JSON values are strings, not numeric ordinals.</td>
<td><code>mutagen-cli-output.ts:112</code></td>
<td>Confirmed by v0.18.1 <code>synchronization/state.go:44-79</code>.</td>
<td>Numeric/title-case values break phase and watch mapping.</td>
</tr>
<tr>
<td>The public JSON has a nested <code>watch</code> object.</td>
<td><code>mutagen-cli-output.ts:98-123</code></td>
<td><strong>Contradicted:</strong> configuration is flattened as watchMode/watchPollingInterval.</td>
<td><strong>High:</strong> polling interval is null and native watch is unreachable.</td>
</tr>
<tr>
<td>The nested watch object has a boolean <code>native</code> field.</td>
<td><code>mutagen-cli-output.ts:104-122</code></td>
<td><strong>Contradicted:</strong> no native field exists in the v0.18.1 public model.</td>
<td>Backend reports Polling even when Mutagen uses native watching.</td>
</tr>
<tr>
<td>JSON contains <code>lastChangeAt</code> and <code>lastSynchronizedAt</code>.</td>
<td><code>mutagen-cli-output.ts:124-126</code></td>
<td><strong>Contradicted:</strong> SessionState exposes lastError, cycles, conflicts.</td>
<td><strong>High:</strong> lag/freshness is fabricated or remains unknown.</td>
</tr>
<tr>
<td>Conflict JSON has path, alpha, and beta content sides.</td>
<td><code>mutagen-cli-output.ts:55-67</code></td>
<td><strong>Contradicted:</strong> v0.18.1 uses root, alphaChanges, betaChanges.</td>
<td><strong>High:</strong> any real conflict makes list parsing fail.</td>
</tr>
<tr>
<td>Conflict sides have kind/hash/mode/size.</td>
<td><code>mutagen-cli-types.ts:22-33</code></td>
<td><strong>Contradicted:</strong> source uses change old/new Entry trees and digest.</td>
<td>Conflict backup and resolution cannot operate on real output.</td>
</tr>
<tr>
<td><code>successfulCycles</code> is safely representable as a JS number.</td>
<td><code>mutagen-cli-output.ts:113-117</code></td>
<td>Docs-unverified local constraint; source declares uint64.</td>
<td>After 2^53 cycles it resets to zero and freshness drifts.</td>
</tr>
<tr>
<td>Omitted conflicts and paused SessionState are valid.</td>
<td><code>mutagen-cli-output.ts:94-118</code></td>
<td>Confirmed: source omits SessionState while paused and conflicts when empty.</td>
<td>Defaults are safe only if future omissions remain compatible.</td>
</tr>
<tr>
<td>Monitor emits newline-delimited JSON arrays.</td>
<td><code>mutagen-cli-output.ts:152-163</code></td>
<td><strong>Contradicted:</strong> json helper strips newline; monitor adds no delimiter.</td>
<td><strong>Critical:</strong> two frames concatenate and parser rejects them.</td>
</tr>
<tr>
<td>Monitor is finite like list.</td>
<td><code>mutagen-cli.ts:137-140</code></td>
<td><strong>Contradicted:</strong> v0.18.1 monitor loops indefinitely.</td>
<td>A normal call never resolves without cancellation.</td>
</tr>
<tr>
<td>The monitor runner can return a complete result after cancellation.</td>
<td><code>mutagen-cli.ts:137-142</code></td>
<td>Docs-unverified application runner contract.</td>
<td>An aborted process is reported as generic command failure.</td>
</tr>
<tr>
<td>Status words containing connect/stage/transfer/sync map to phases.</td>
<td><code>mutagen-sync-backend-status-mapping.ts:30-40</code></td>
<td>Status strings confirmed; transfer/sync are absent from the enum.</td>
<td>Reconciling/transitioning/saving can be mislabeled as staging/watch.</td>
</tr>
<tr>
<td>Phase fallback can infer watch mode from the parsed record.</td>
<td><code>mutagen-sync-backend-status-mapping.ts:10-17,40</code></td>
<td><strong>Contradicted in practice:</strong> parser never sees the real flattened watch fields.</td>
<td>Native/polling UI and SLO state are wrong.</td>
</tr>
<tr>
<td>Forced flush creates a local observation timestamp.</td>
<td><code>mutagen-sync-backend-status-mapping.ts:43-58</code></td>
<td>Docs-unverified application policy.</td>
<td>Freshness can look fresh without a remote cycle completing.</td>
</tr>
<tr>
<td>A nonzero exit is the only command failure signal.</td>
<td><code>mutagen-cli.ts:202-215</code></td>
<td>Docs-unverified; Mutagen normally uses exit status.</td>
<td>Auth/flag/transport errors lose classification and become retryable generic errors.</td>
</tr>
<tr>
<td>Command stderr can be discarded after a failure.</td>
<td><code>mutagen-cli.ts:202-215</code></td>
<td>Docs-unverified local policy.</td>
<td>Operators lose the exact cause of a transport or version failure.</td>
</tr>
<tr>
<td>Owned sessions are identified only by four labels.</td>
<td><code>mutagen-cli-output.ts:138-149</code></td>
<td>Docs-unverified application ownership policy.</td>
<td>Label collision or mutation can hide a session or cause wrong ownership.</td>
</tr>
</tbody>
</table>

## Exact source basis for the contradictions

The v0.18.1 public session model is in
`pkg/api/models/synchronization/session.go:10-53`. Configuration is an anonymous
embedded field, so JSON fields are flattened. `SessionState` has
`lastError`, `successfulCycles`, and `conflicts`, not the two timestamps. Conflict
shape is in `pkg/api/models/synchronization/conflict.go:7-16` and change shape is
in `change.go:7-18`.

For monitor framing, `cmd/mutagen/common/templating/templating.go:12-33` uses a
JSON encoder and explicitly removes its trailing newline. The templated branch in
`cmd/mutagen/sync/monitor.go:190-198` executes repeatedly without writing a
separator. The transport fixture intentionally captures more than one update so
this finding remains visible after binary approval.
