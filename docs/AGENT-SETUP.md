# Devbox agent setup

This is the literal runbook for putting a Mac or Linux laptop in front of an Ubuntu
execution host. The remote host is the workspace **hub** (source of truth); each laptop
is a **spoke** with its own app-private Mutagen daemon. `db` and `devbox` are the same
binary. Do not invent a second sync path.

## Prerequisites

Local machine:

- macOS or Linux;
- OpenSSH client (`ssh`, `ssh-keyscan`, and `ssh-keygen`); and
- `gh auth login` completed if installing the private release.

Remote machine:

- Ubuntu 22.04 or 24.04 amd64, reachable over SSH (Tailscale is typical);
- an account with key-based SSH authentication;
- passwordless `sudo` (optional, but recommended for tmux and user linger); and
- at least a few GB of free space.

The hub installs no Devbox binary and runs no Mutagen daemon. It only hosts the
`mutagen-agent` processes spawned over SSH by spoke daemons.

## Step 0: install

On each local machine, authenticate GitHub and install the latest private release:

```sh
gh auth login
gh release download --repo Exowatt-Labs/devbox --pattern devbox-install.sh --output - | sh
db --version
```

`db --version` and `devbox --version` must report the same version. If `gh` is not
available, use an authenticated GitHub client to download `devbox-install.sh`, export
`GH_TOKEN`, and run the downloaded script as described in [INSTALL.md](INSTALL.md).

## Step 1: choose the endpoint and roots

Set these values before running a command:

```sh
HOST=100.115.247.85
USER=felipe
LOCAL_ROOT="$HOME/exowatt"
REMOTE_ROOT="/home/$USER/exowatt"
```

For `db init`, `--profile` defaults to the basename of `--local-root` sanitized to
`[A-Za-z0-9._-]` (every other character becomes `-`, the value is capped at 64
characters, it must start with an alphanumeric character, and otherwise falls back to
`devbox`), `--remote-root` defaults to `<remote $HOME>/<basename(local root)>`, and
`--port` defaults to `22`. For `db connect`, `--profile` defaults to the same
sanitized basename of `--remote-root` and `--local-root` defaults to `<local
$HOME>/<basename(remote root)>`. Roots must be
absolute after shell expansion; quote a `~` path if you need Devbox (rather than the
shell) to expand it.

Get the SSH host-key fingerprint through a reviewed channel:

```sh
ssh-keyscan -T 10 -p 22 "$HOST" | ssh-keygen -lf - -E sha256
```

Prefer the reviewed `SHA256:<reviewed-host-key>` value with `--fingerprint`. `--yes` accepts the first
key returned by the scan when you cannot pre-verify it; without either option Devbox
prints the fingerprints and stops. Never treat a changed fingerprint as routine.

## Step 2A: seed a new hub with `db init`

Run this on the machine that already contains the files:

```sh
db init --host "$HOST" --user "$USER" --local-root "$LOCAL_ROOT" --yes
```

The local root is the seed and may already contain files. The remote root must be missing
or empty unless `--adopt-remote` is supplied. Adoption is two-way-safe: files that differ
on both sides become conflicts; Devbox never turns a difference into a deletion. Use
`--no-service` to skip the local keepalive service or `--no-pair` to save the profile
without creating sessions. `--no-pair` deliberately ends with `result.status: "blocked"`
and exit `1`; run `db pair` after the prerequisites are ready. `--force` is required to
replace an existing profile ID.

The command reports these steps in order, each as `ok`, `skipped`, `warning`, or
`failed`: `local-root`, `host-key`, `profile`, `remote`, `preflight`,
`default-profile`, `env-file`, `shell-dir`, `service`, `pair`, and `hub-registry`.
`env-file` and `shell-dir` are always present: they are `skipped` when not requested.
The `remote` step creates the root for `init`, verifies it exists for `connect`, and
creates the remote `~/.local/state/devbox/<profile>` state. If tmux is missing and
passwordless sudo works it runs `sudo -n apt-get install -y --no-install-recommends
tmux`. If `Linger` is not `yes` and `sudo -n` works it runs the exact command
`sudo -n loginctl enable-linger "$USER"`; otherwise it emits a warning with that
command. `default-profile` sets this profile only when none is configured; otherwise it
prints `devbox profile use <id>`. The normal successful tail is `result.status: "ready"`
plus Next steps. A preflight blocker ends `result.status: "blocked"` (the profile is saved but not
paired); `--no-pair` has the same blocked result by request; a non-recoverable failure
ends `"failed"`. Expected successful
shape is `local-root: ok → host-key: ok → profile: ok → remote: ok → preflight: ok →
default-profile: ok → env-file: skipped → shell-dir: skipped → service: ok → pair: ok
→ hub-registry: ok → result.status: "ready"` (requested settings change their step to
`ok`; service or registry warnings can still accompany an overall `ready`). Progress is
stderr; the final human result or JSON envelope is stdout.

## Step 2B: join the existing hub with `db connect`

Run this on every other laptop:

```sh
db connect --host "$HOST" --user "$USER" --remote-root "$REMOTE_ROOT" --yes
```

The remote root must exist. If it has no hub record, `connect` registers one; by
contract the remote root is the source of truth. The local root must be missing or
empty unless `--allow-non-empty-local` is supplied. With an empty local root the first
sync pulls the hub into it; with the override, differing files become two-way-safe
conflicts rather than deletions. `connect` uses the same ordered steps and statuses as
`init`; its `remote` step verifies instead of creating the root.

The full forms are (the `--shell-dir` value must be an absolute remote POSIX path;
`--env-file` expands a leading `~` and resolves relative paths against the current
working directory before saving the absolute path):

```text
devbox init --host <h> --user <u> --local-root <abs> [--remote-root <abs>] [--profile <id>] [--port <n>] [--fingerprint <sha256>|--yes] [--env-file <path>] [--shell-dir <remote-dir>] [--adopt-remote] [--no-service] [--no-pair] [--force] [--json]
devbox connect --host <h> --user <u> --remote-root <abs> [--local-root <abs>] [--profile <id>] [--port <n>] [--fingerprint <sha256>|--yes] [--env-file <path>] [--shell-dir <remote-dir>] [--allow-non-empty-local] [--no-service] [--no-pair] [--force] [--json]
```

## Step 3: verify the machine and hub

Use JSON for an acceptance check:

```sh
db mutagen status --json
```

Check all of the following fields (these are JSON paths inside `result`):

```sh
DB_STATUS="$(db mutagen status --json)"
printf '%s\n' "$DB_STATUS" | jq -e '.ok == true and .result.daemon.running == true'
printf '%s\n' "$DB_STATUS" | jq -e '.result.service.running == true'       # when a service was installed
printf '%s\n' "$DB_STATUS" | jq -e '.result.topology.verdict == "ok"'
printf '%s\n' "$DB_STATUS" | jq -e '.result.hub.registered == true'
printf '%s\n' "$DB_STATUS" | jq -e 'all(.result.sessions[]?; (.status | ascii_downcase) != "error")'
```

For `init` and `connect`, the acceptance fields are `.result.status` and
`.result.steps[]`; require `.result.status == "ready"` and verify every step's
`.id`/`.status`. Also check ordinary Devbox status and open a shell:

```sh
db status --json                  # inspect .result.sync.state
db shell
```

The service status reports manager (`launchd` or `systemd-user`), label, installed,
loaded, running, pid, unit path, and log path. The daemon probe reports binary, version,
private data directory, origin (`service`, `on-demand`, `unknown`, or `none`), pid, and
last cycle. `db mutagen status` sets exit `1` for a topology violation or an installed
service with no running daemon; a healthy status returns `0` (with no sessions its
verdict is `"no-sessions"`). Hints are actionable strings: one asks the operator to run
`devbox mutagen setup` to keep the daemon alive across reboots; others cover the
service-installed/no-daemon `start`/`logs` path, on-demand handover, and hub
reachability/registration.

## Step 4: daily use

```sh
db shell                                  # persistent remote tmux shell
db status                                  # workspace and sync health
db sync                                    # resume/reconcile Devbox-owned sessions
db ports open --remote-port <n>            # foreground SSH port forward
db run -- <command>                        # detached remote job
db jobs status --job-id <id>               # inspect a job
db jobs log --job-id <id>                  # read its bounded log tail
```

## Multi-machine rules

A workspace has exactly one hub: the remote Linux host plus remote root. It can have N
spokes, each with a local root and a separate app-private daemon. Every Devbox session is
`alpha = local root` and `beta = ssh://<hub user>@<hub host>/<hub root>`:

```text
laptop A (spoke)  <──────>  HUB  <──────>  laptop B (spoke)
                         ✗ A <──> B
```

Never sync local roots directly, and never use a spoke root as another machine's hub.
For both `db init` and `db connect`, `hub-is-local` is refused before any bootstrap step
with an error envelope whose code is `operation_conflict` and exit code `6`. If the
remote root is recorded as a spoke root, `hub-root-is-a-spoke` is refused in the
`remote` step for both commands: the result status is `failed` and exit code is `1`;
the later `hub-registry` warning path is not reached. Two spokes
editing the same file produce a Mutagen two-way-safe conflict, never a silent overwrite.
`.git` does not roam.

## State paths

Local spoke state defaults to `${DEVBOX_STATE_ROOT:-$HOME/.local/state/devbox}`;
set `DEVBOX_STATE_ROOT` to relocate it. Under the default root, the exact paths are:

- `~/.local/state/devbox/bin/devbox-mutagen-daemon` — generated service wrapper;
- `~/.local/state/devbox/logs/mutagen-daemon.log` — service log;
- `~/.local/state/devbox/spoke.json` — this machine's spoke identity;
- `~/.local/state/devbox/spoke-roots.json` — local roots this machine syncs as a spoke (the chaining guard reads it);
- `~/.local/state/devbox/mutagen/` — private `MUTAGEN_DATA_DIRECTORY`;
- macOS `~/Library/LaunchAgents/com.exowatt.devbox.mutagen-daemon.plist` (RunAtLoad + KeepAlive); or
- Linux `${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/devbox-mutagen-daemon.service`
  (Restart=always; `XDG_CONFIG_HOME` is honored).

Linux user services require a logged-in user session or `loginctl enable-linger`.
The remote hub installs nothing. It stores
`~/.local/state/devbox/hub/<hubId>/hub.json` and
`~/.local/state/devbox/hub/<hubId>/spokes/<spokeId>.json`, where `hubId` is the first
12 hex characters of sha256(remote root path), plus the existing
`~/.local/state/devbox/<profile>/` state. Mutagen may install its agent under
`~/.mutagen/agents/0.18.1/`.

The generated wrapper runs `mutagen daemon run` in a loop. If no managed binary is
available it logs the condition and retries after 300 seconds. If the child exits within
5 seconds (typically because an on-demand daemon holds the lock), it retries every 60
seconds and takes over when the lock is free; otherwise it restarts after 15 seconds.
It never kills a running sync.

## Troubleshooting

| Symptom | Command or safe action |
| --- | --- |
| Preflight blocked | `db preflight --json`; read each blocker and its remediation. |
| Daemon not running | `db mutagen setup`, then `db mutagen start`. |
| `origin: on-demand` after reboot risk | `db mutagen setup` so the service owns the daemon. |
| Linux `systemd --user` unavailable | `loginctl enable-linger "$USER"` or log in to a user session, then `db mutagen setup`. |
| `hub-is-local` | Both `db init` and `db connect` are refused before any step; inspect the error envelope (`.error.code == "operation_conflict"`, `.error.context.field == "hub-is-local"`) and exit `6`, then choose the remote Ubuntu hub. |
| `hub-root-is-a-spoke` | Both `db init` and `db connect` refuse it in the `remote` step with `result.status == "failed"` and exit `1`; connect to that machine's hub instead. |
| Hub unreachable/write failure | `db mutagen status --profile <id> --json`; inspect `.result.hub.reachable`, `.result.hub.detail`, and `.result.hints[]`. Registry failures handled by `init`, `connect`, or `setup` are reported as a warning step/hint, not necessarily as a top-level error. |
| Remote root is not empty | Use `db connect` for an existing hub, or `db init --adopt-remote` only after reviewing both sides. |
| Local root is not empty | Use an empty/missing local root, or explicitly pass `--allow-non-empty-local` to `db connect`. |
| Profile exists | Select a new `--profile` or pass `--force` deliberately. |
| Service or daemon details unclear | `db mutagen status --json`; then `db mutagen logs --lines 80`. `--lines` must be a positive integer (minimum `1`; `0` is rejected). |
| Topology violation | Stop and inspect `.result.sessions[].alpha`/`.beta` endpoints and `.result.sessions[].topology`; repair the profile to point local → hub, never spoke → spoke. |

`db mutagen setup` is idempotent and should be rerun after upgrading Devbox. It
registers/touches the spoke and hub registry only when a profile is selected and
`--no-remote` is not passed; with no profile or `--no-remote`, remote registry work is
skipped. It reports
an unused pre-0.3.0 `~/.local/bin/devbox-mutagen-daemon` wrapper; delete that legacy
wrapper after setup has taken ownership. `db mutagen status` attempts to touch the
selected spoke's `lastSeenAt` record when the remote hub is reachable and this spoke is
already registered; `--no-remote` skips the attempt. `db mutagen spokes` only reads the
registry.

## Teardown

- `db mutagen delete` (alias `uninstall`) removes only the LaunchAgent/systemd unit and
  wrapper. Sessions and the private Mutagen data directory stay; sync-touching commands
  such as `db pair`/`db sync` use on-demand daemon startup again (status probes do not).
- `db disable --profile <id>` stops syncing that profile and performs the ownership-scoped
  session cleanup. It does not mean the service is deleted.
- Remove only disposable local paths under `${DEVBOX_STATE_ROOT:-$HOME/.local/state/devbox}`
  (`profiles/<id>.json`, profile state, `spoke.json`, and `spoke-roots.json`) after checking
  other profiles. Remove the exact local workspace only when it is disposable.
- On the hub, remove only the matching remote workspace, `~/.local/state/devbox/<profile>`,
  and `~/.local/state/devbox/hub/<hubId>/` records after all spokes are disabled. Never
  remove the entire state root for another profile.

## Automation contract

Commands that support machine output accept `--json` and return the standard envelope:

```json
{ "schemaVersion": 1, "command": "...", "ok": true, "operationKey": "...", "result": {} }
```

Errors use `{ "schemaVersion": 1, "command": "...", "ok": false, "error": { "code": "...", "message": "...", "retryable": false, "context": {} } }`;
`context.field` is where hub guard/registry fields such as `hub-is-local`,
`hub-unreachable`, and `hub-write` appear when an `operation_conflict` propagates;
`hub-root-is-a-spoke` is the direct registry API field, while `init`/`connect` refuse
it earlier in the `remote` step as described above. Bootstrap JSON uses `.result.status` and
`.result.steps[]`; Mutagen status uses `.result.daemon.running`,
`.result.service.running`, `.result.topology.verdict`, `.result.hub.registered`, and
`.result.sessions[].status`. Human bootstrap progress is stderr; the final result is
stdout. JSON result/error output is stdout.

Exit codes are: `0` for a successful `ok` result (and bootstrap `ready`); `1` for
bootstrap `blocked`/`failed`, a topology violation, an installed service with no
running daemon, or other uncategorized failures; `2` for `invalid_argument` usage
errors; `3` for `devbox_operation_blocked`; `5` for `auth_required`, `bridge_denied`,
or `bridge_scope_denied`; `6` for a propagated `operation_conflict` (including a hub
guard/registry conflict); and `130` for `cancelled`. Scripts must inspect both the
exit code and JSON `ok`/`result` fields; do not infer readiness from human output.
