# Audit: commands, flags, and environment

Status labels: **confirmed** = official v0.18.1 source/docs; **contradicted** =
source proves the wrapper assumption wrong; **docs-unverified** = not asserted by
official docs, so this audit does not guess.

<table>
<thead>
<tr><th>Assumption</th><th>Local assertion</th><th>v0.18.1 status</th><th>Blast radius</th></tr>
</thead>
<tbody>
<tr>
<td>Run Mutagen as an executable with argv, not a shell.</td>
<td><code>mutagen-cli-argv.ts:21-35</code></td>
<td>Docs-unverified app-runner policy.</td>
<td>Shell-only behavior would fail; shell interpolation would add injection risk.</td>
</tr>
<tr>
<td><code>sync create</code> accepts two endpoint URLs after <code>--</code>.</td>
<td><code>mutagen-cli-argv.ts:68-92</code></td>
<td>Confirmed: <code>sync/create.go:98-110</code>; SSH URL docs.</td>
<td>Every new session fails if ordering or delimiter differs.</td>
</tr>
<tr>
<td><code>sync list</code> is the state-discovery command.</td>
<td><code>mutagen-cli.ts:124-130</code></td>
<td>Confirmed: <code>sync/list.go:55-68</code>.</td>
<td>Adoption, status, cleanup, and upgrade discovery fail.</td>
</tr>
<tr>
<td><code>sync monitor</code> is the streaming state command.</td>
<td><code>mutagen-cli.ts:132-143</code></td>
<td>Confirmed: <code>sync/monitor.go:168-198</code>.</td>
<td>Live status needs cancellation and correct framing.</td>
</tr>
<tr>
<td><code>sync pause</code>, <code>resume</code>, <code>flush</code>, <code>terminate</code> exist.</td>
<td><code>mutagen-cli.ts:145-159</code></td>
<td>Confirmed by the four v0.18.1 action files.</td>
<td>Lifecycle control, safe upgrade, and cleanup fail.</td>
</tr>
<tr>
<td>An identifier is accepted as the positional selector for monitor/actions.</td>
<td><code>mutagen-cli.ts:137,180-199</code></td>
<td>Source-confirmed: actions build positional selections.</td>
<td>A name/label-only selector would target the wrong session or fail.</td>
</tr>
<tr>
<td><code>daemon start</code> and <code>daemon stop</code> exist.</td>
<td><code>mutagen-cli.ts:161-167</code></td>
<td>Confirmed by v0.18.1 daemon sources and docs.</td>
<td>Isolated daemon setup and upgrades fail.</td>
</tr>
<tr>
<td><code>--no-global-configuration</code> is valid on create.</td>
<td><code>mutagen-cli-argv.ts:68-72</code></td>
<td>Confirmed: <code>sync/create.go:692-694</code>.</td>
<td>Create avoids user-config drift as intended.</td>
</tr>
<tr>
<td>The same flag is valid on list, monitor, actions, and daemon commands.</td>
<td><code>mutagen-cli-argv.ts:95-117</code></td>
<td><strong>Contradicted:</strong> v0.18.1 registers it on create only.</td>
<td><strong>Critical:</strong> all those commands reject an unknown flag.</td>
</tr>
<tr>
<td><code>--template</code> is valid on list and monitor.</td>
<td><code>mutagen-cli-argv.ts:95-103,112-114</code></td>
<td>Confirmed: list/monitor register templating flags.</td>
<td>State parsing fails if templating is removed.</td>
</tr>
<tr>
<td>v0.18.1 has no <code>--json</code> flag.</td>
<td><code>mutagen-cli-types.ts:5</code></td>
<td>Confirmed: source registers template/template-file, not json.</td>
<td>Replacing the template with <code>--json</code> fails immediately.</td>
</tr>
<tr>
<td><code>--template='{{json .}}'</code> is machine-readable output.</td>
<td><code>mutagen-cli-types.ts:5</code></td>
<td>Confirmed by templating flags/helper; exact helper is not explicit in docs.</td>
<td>Human output or a template error becomes malformed state.</td>
</tr>
<tr>
<td><code>--mode=two-way-safe</code> is a valid create mode.</td>
<td><code>mutagen-cli-argv.ts:72</code></td>
<td>Confirmed by create flag help and sync docs.</td>
<td>A mode drift can permit destructive or one-way propagation.</td>
</tr>
<tr>
<td><code>--name</code> and <code>--label=key=value</code> are create flags.</td>
<td><code>mutagen-cli-argv.ts:73,85-87</code></td>
<td>Confirmed: <code>sync/create.go:685-687,117-135</code>.</td>
<td>Sessions become unowned, undiscoverable, or mis-owned.</td>
</tr>
<tr>
<td><code>--permissions-mode=portable</code> is valid.</td>
<td><code>mutagen-cli-argv.ts:74</code></td>
<td>Confirmed by create flags and permissions docs.</td>
<td>Permission fidelity changes or create fails.</td>
</tr>
<tr>
<td><code>--default-file-mode=0600</code> is valid.</td>
<td><code>mutagen-cli-argv.ts:75</code></td>
<td>Docs-unverified exact value; source accepts a string and validates it.</td>
<td>Create can fail or generated files can be too permissive.</td>
</tr>
<tr>
<td><code>--default-directory-mode=0700</code> is valid.</td>
<td><code>mutagen-cli-argv.ts:76</code></td>
<td>Docs-unverified exact value; source accepts a string and validates it.</td>
<td>Create can fail or generated directories can be too permissive.</td>
</tr>
<tr>
<td><code>--symlink-mode=portable</code> is valid.</td>
<td><code>mutagen-cli-argv.ts:77</code></td>
<td>Confirmed by create flags and symlink docs.</td>
<td>Symlink fidelity or root safety changes.</td>
</tr>
<tr>
<td><code>--watch-mode=portable</code> is valid.</td>
<td><code>mutagen-cli-argv.ts:78</code></td>
<td>Confirmed by create flags and watching docs.</td>
<td>Watching can silently become expensive or unavailable.</td>
</tr>
<tr>
<td><code>--watch-polling-interval=10</code> is valid.</td>
<td><code>mutagen-cli-argv.ts:79</code></td>
<td>Confirmed: <code>sync/create.go:714-720</code>.</td>
<td>Poll latency or CPU usage changes.</td>
</tr>
<tr>
<td><code>--stage-mode=neighboring</code> is valid.</td>
<td><code>mutagen-cli-argv.ts:80</code></td>
<td>Confirmed for v0.18.1: create flags and staging docs.</td>
<td>Remote staging/rename can fail; see staging audit.</td>
</tr>
<tr>
<td><code>--max-entry-count=100000</code> is valid.</td>
<td><code>mutagen-cli-argv.ts:81</code></td>
<td>Confirmed flag type and size-limit docs.</td>
<td>Large workspaces can fail or lose the guardrail.</td>
</tr>
<tr>
<td><code>--max-staging-file-size</code> is only emitted when a caller opts in; no default cap.</td>
<td><code>mutagen-cli-argv.ts</code> (<code>buildMutagenCreateArgs</code>)</td>
<td>Contradicted the former 100 MB default: <code>staging/store/store.go</code> <code>Storage.Write</code> returns <code>maximum file size reached</code>, so over-cap files are not skipped — staging aborts, the transition fails with <code>no such file or directory</code>, and the full transfer is retried every cycle.</td>
<td>With any cap, every over-cap file re-transfers on every cycle forever and stretches cycle time; exclude large artifacts with ignores instead.</td>
</tr>
<tr>
<td><code>--ignore-vcs</code> enables VCS ignores.</td>
<td><code>mutagen-cli-argv.ts:83</code></td>
<td>Confirmed: <code>sync/create.go:722-726</code> and ignore docs.</td>
<td>VCS content is included if the flag drifts or is rejected.</td>
</tr>
<tr>
<td>Each repeated <code>--ignore</code> receives an exclusion pattern.</td>
<td><code>mutagen-cli-argv.ts:88-89</code></td>
<td>Flag existence confirmed; exact local patterns are contradicted by ignore docs.</td>
<td><strong>High:</strong> credentials, sessions, and generated state may sync.</td>
</tr>
<tr>
<td><code>--label-selector=&lt;profile&gt;</code> is valid for list.</td>
<td><code>mutagen-cli-argv.ts:126</code></td>
<td>Confirmed: <code>sync/list.go:135-140</code>.</td>
<td>Profile discovery can include foreign sessions or fail closed.</td>
</tr>
<tr>
<td><code>MUTAGEN_DATA_DIRECTORY</code> isolates daemon/session state.</td>
<td><code>mutagen-cli.ts:75-78</code></td>
<td>Documentation-confirmed; it must be absolute.</td>
<td>Sessions can collide with <code>~/.mutagen</code> or another profile.</td>
</tr>
<tr>
<td><code>MUTAGEN_SSH_PATH</code> is a directory containing ssh/scp.</td>
<td><code>mutagen-cli.ts:78</code></td>
<td>Documentation and source-confirmed: <code>pkg/ssh/ssh.go:52-84</code>.</td>
<td>The wrong SSH client/config is used or transport cannot start.</td>
</tr>
</tbody>
</table>

## Specific confirmed contradiction: exclusion syntax

`DEVBOX_SYNC_EXCLUSIONS` is declared as rsync/Mutagen rules at
`devbox-sync-backend.ts:7-75`, but entries are written as `- node_modules/` and
similar. The official ignore guide describes Git-like patterns such as
`node_modules/`, with `!` for negation. A leading `- ` is not the documented
Mutagen syntax. This is not a documentation gap; it is a production finding.
