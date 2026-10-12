# Devbox first-time setup (local + remote)
Devbox is the `db`/`devbox` CLI for a local ↔ remote workspace: an app-private Mutagen daemon provides two-way-safe file sync, persistent remote tmux shells, detached jobs, and SSH port forwards over plain OpenSSH. `db` and `devbox` are the same binary. This file is the complete first-time setup for both the local machine and a fresh remote hub.
```text
spoke A (local)  <──────────>  HUB (remote Ubuntu host + root)
spoke B (local)  <──────────>  HUB (same source of truth)
spoke N (local)  <──────────>  HUB (same source of truth)
                                  one hub per workspace
                 ✗ spoke A  <────>  spoke B
invariant: spokes ↔ hub only; never spoke ↔ spoke
```
## 1. Pick your situation
| Situation | Do this |
| --- | --- |
| **A.** Files live on this machine and the remote root is empty or missing | Prepare the hub in §3, then run `db init` in §4. |
| **B.** A hub already exists because someone ran `init`; this is another laptop | Run `db connect` in §5. The first sync pulls the hub down. |
| **C.** This machine already has a Devbox profile (upgrade from ≤0.2.17) | Run `db mutagen setup --profile <id>` in §6. |
| **D.** A brand-new remote box is needed | Do §3 first, then follow **A**. |
## 2. Local prerequisites and install
The local control machine must be macOS arm64/x64 or Linux x64/arm64 with the OpenSSH
client (`ssh`, `ssh-keyscan`, `ssh-keygen`). Authenticate the private release first:
```sh
gh auth login
gh release download --repo Exowatt-Labs/devbox --pattern devbox-install.sh --output - | sh
db --version
```
`db --version` must print `0.3.0` or newer; `devbox --version` and `db --version`
must agree. If GitHub CLI is unavailable, download the authenticated release asset,
set `GH_TOKEN`, and run the downloaded `devbox-install.sh` (see
[docs/INSTALL.md](docs/INSTALL.md)). `pnpm` is only needed to develop this repository
(Node 24, pnpm 10.24.0), not to use a release. A leading `~` in local-root and
`--env-file` expands to the local home and resolves relative paths from the current
working directory; `--remote-root` and `--shell-dir` must be absolute POSIX paths.
On first sync-touching use, Devbox downloads Mutagen **0.18.1**, verifies its pinned
SHA-256, and caches it at
`$HOME/.local/state/devbox/tools/mutagen-0.18.1/mutagen` (or the equivalent under
`DEVBOX_STATE_ROOT`). Its private data directory is
`${DEVBOX_STATE_ROOT:-$HOME/.local/state/devbox}/mutagen`; Devbox never adopts a
user-wide Mutagen namespace.
## 3. Remote (hub) first-time preparation
The remote Ubuntu host plus its remote root is the **hub** and source of truth. Keep
credentials and agent state host-local; do not copy `~/.pi`, `.env`, SSH keys, or OAuth
caches. The full Tailscale, Phi, and P3 procedure is
[docs/ubuntu-developer-box-bootstrap.md](docs/ubuntu-developer-box-bootstrap.md).
### 3a. Run ON the remote once (needs root/sudo)
Use a console or already verified root path. Confirm Ubuntu 22.04/24.04 on amd64 or
arm64 (aarch64, e.g. AWS Graviton) before changing anything:
```sh
. /etc/os-release
case "$ID:$VERSION_ID:$(uname -m)" in
  ubuntu:22.04:x86_64|ubuntu:22.04:amd64|ubuntu:22.04:aarch64|ubuntu:22.04:arm64) ;;
  ubuntu:24.04:x86_64|ubuntu:24.04:amd64|ubuntu:24.04:aarch64|ubuntu:24.04:arm64) ;;
  *) echo 'Devbox requires Ubuntu 22.04/24.04 on amd64 or arm64' >&2; exit 1 ;;
esac
```
If the engineering account does not exist, create it (replace placeholders):
```sh
sudo adduser --disabled-password --gecos '' <user>
```
Only where the organization has reviewed this access, grant passwordless sudo:
```sh
echo '<user> ALL=(ALL) NOPASSWD:ALL' | sudo tee /etc/sudoers.d/<user> >/dev/null
sudo chmod 0440 /etc/sudoers.d/<user>
sudo visudo -cf /etc/sudoers.d/<user>
```
Install the commands Devbox probes. Preflight directly invokes `printf`, `cat`, `uname`,
`sudo`, `systemctl`, `loginctl`, `bash`, `python3`, `df`, and `rsync`; its path inventory
uses `python3`, and rsync must advertise zstd support. The init remote step also probes `tmux`.
This package list is deliberately limited to those preflight/runtime requirements: `bash`,
`python3`, `coreutils` (`cat`, `df`, `printf`, `uname`), `rsync`, `zstd`, `sudo`,
`systemd` (`systemctl`/`loginctl`), and `tmux` for remote shells:
```sh
sudo apt-get update
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
  bash coreutils python3 rsync zstd sudo systemd tmux
```
Install this local machine's public key on the account (replace `<public-key-line>`
with one complete `ssh-ed25519 ...` or equivalent line), then enforce SSH modes:
```sh
sudo install -d -m 0700 -o <user> -g <user> /home/<user>/.ssh
printf '%s\n' '<public-key-line>' | sudo tee -a /home/<user>/.ssh/authorized_keys >/dev/null
sudo chown <user>:<user> /home/<user>/.ssh/authorized_keys
sudo chmod 0600 /home/<user>/.ssh/authorized_keys
```
Enable durable user services and verify the user manager. The final command must print
`running` from a **fresh** SSH login, not just from an existing console:
```sh
sudo loginctl enable-linger <user>
sudo -iu <user> systemctl --user is-system-running
```
This one-time host preparation is what `db init` cannot safely infer or own. `db init`
will automatically create the remote root and
`~/.local/state/devbox/<profile>`, install tmux with
`sudo -n apt-get install -y --no-install-recommends tmux` when missing and noninteractive
sudo works, run `sudo -n loginctl enable-linger "$USER"` when `Linger=no` and sudo works,
and write the hub registry. It will **not** create users, install SSH keys, enroll
Tailscale, install Node/Phi, or perform the Phi/P3 setup; use the linked bootstrap guide.
### 3b. Verify FROM the local machine before `db init`

Example values below are Felipe's setup; replace them for another host:

```sh
HOST=100.115.247.85  # example
USER=felipe           # example
REMOTE_ROOT="/home/$USER/exowatt"  # example
ssh "$USER@$HOST" 'printf "OS="; . /etc/os-release; printf "%s %s\\n" "$ID" "$VERSION_ID"; printf "ARCH="; uname -m; printf "TOOLS\\n"; for tool in bash python3 df rsync zstd tmux sudo systemctl loginctl; do printf "%s=" "$tool"; command -v "$tool" || true; done; printf "SUDO="; sudo -n true >/dev/null 2>&1 && echo yes || echo no; printf "SYSTEMD_USER="; systemctl --user is-system-running 2>&1 || true; printf "LINGER="; loginctl show-user "$USER" -p Linger --value 2>/dev/null || true; printf "FREE_BYTES\\n"; df -B1 --output=avail "$HOME" 2>/dev/null || true'
```

Expected output is `OS=ubuntu` with `VERSION_ID=22.04` or `24.04`, `ARCH=x86_64`
(or `amd64`, `aarch64`, `arm64`), a path for every listed tool, `SUDO=yes`, `SYSTEMD_USER=running`,
`LINGER=yes`, and a nonzero `FREE_BYTES` value. Preflight additionally checks free
inodes, workload capacity, and the actual workspace path after it exists.
### 3c. macOS hub (darwin arm64/x86_64)

A remote hub can also be a Mac (Apple Silicon or Intel) instead of Ubuntu. macOS has no
`/etc/os-release`, so preflight detects the platform with `uname -s`/`uname -m` instead
and accepts `Darwin` + `arm64`/`x86_64`. macOS also has no `systemd --user` and no
user-linger concept, so `systemd-user-manager` and `user-linger` report
`not-applicable: darwin` and never block; `sudo` is optional on a darwin hub (Devbox
needs no privileged step there). Install the same limited package set with Homebrew
instead of `apt`:

```sh
brew install rsync tmux
```

Homebrew's `rsync` is 3.x with zstd support, satisfying the same `remote-rsync` check as
Ubuntu. `db init`/`db connect` install missing `tmux` with `brew install tmux` instead of
`sudo apt-get`, and never attempt `loginctl enable-linger` or `systemctl --user` on a
darwin hub. One real limitation: **`db run` (detached systemd-unit jobs) is not
supported on a macOS hub** — it needs `systemd-run`, which macOS does not have. Detached
jobs fail fast with `detached jobs require a systemd hub; <profile> is a macOS hub — use
db shell instead`; use `db shell` for anything that needs to run on a darwin hub.

A single local root can be a spoke of **two different hubs at once** — for example, one
Ubuntu hub and one Mac mini hub both syncing the same `~/exowatt`. Give the second hub
its own profile (`--profile`/`--device`) pointing at the same `--local-root`; Devbox
tracks each hub relationship independently and only refuses local↔local and
spoke-chained topologies, never "this root already has a hub."

### Running db on the hub itself

For a hub that also runs Devbox, copy the spoke's profile JSON to `~/.local/state/devbox/profiles/` on the hub. Commands whose endpoint is the hub itself run locally without SSH; only shell commands are meaningful there.

Two more things learned on the first real Mac mini hub (2026-09-26):

- macOS ssh/login sessions default to a **256 soft file-descriptor limit** (hard limit
  unlimited). Preflight accepts that on darwin as long as the hard limit meets the
  budget, but real workloads (phi, node, watchers) will still hit `EMFILE` at 256. Raise
  it persistently once with a LaunchDaemon, then new ssh sessions inherit 65536:

  ```sh
  sudo tee /Library/LaunchDaemons/limit.maxfiles.plist >/dev/null <<'EOF'
  <?xml version="1.0" encoding="UTF-8"?>
  <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
  <plist version="1.0"><dict>
    <key>Label</key><string>limit.maxfiles</string>
    <key>ProgramArguments</key><array><string>launchctl</string><string>limit</string><string>maxfiles</string><string>65536</string><string>200000</string></array>
    <key>RunAtLoad</key><true/>
  </dict></plist>
  EOF
  sudo chown root:wheel /Library/LaunchDaemons/limit.maxfiles.plist
  sudo launchctl limit maxfiles 65536 200000
  sudo launchctl bootstrap system /Library/LaunchDaemons/limit.maxfiles.plist
  ```

- **`db init` creates the new profile with an empty exclude list.** On a large local root
  that means the path inventory and the first sync walk every `node_modules/`, `.git/`,
  `.venv/`, … (one superrepo overflowed the inventory buffer and would have shipped all of
  it to the hub). When a second hub shares a local root that already has a tuned profile,
  replay that profile's excludes **before** pairing — `db init` will stop at `preflight`
  if the inventory is too large, which is your cue:

  ```sh
  args=(); while IFS= read -r p; do args+=("$p"); done \
    < <(jq -r '.sync.excludes[]' ~/.local/state/devbox/profiles/<existing>.json)
  db profile ignore add "${args[@]}" --profile <new>
  db profile sync-watch-polling-interval set 60 --profile <new>
  db pair --profile <new> && db mutagen setup --profile <new>
  ```

### 3d. AWS devboxes (`ssh devbox`)

Exowatt's AWS devboxes (<https://devboxes.apps.exowatt.com>, Ubuntu 24.04 on Graviton
arm64) have no fixed address: the devboxes CLI installs `~/.local/bin/devbox` and a
`Host devbox` block in `~/.ssh/config` whose `ProxyCommand ~/.local/bin/devbox proxy`
wakes the box and pipes to its current public IP. Point a Devbox profile at the stable
alias and pin the same ProxyCommand:

```sh
db init --host devbox --user <user> --port 22 \
  --proxy-command "$HOME/.local/bin/devbox proxy" \
  --local-root ~/exowatt --remote-root /home/<user>/exowatt \
  --fingerprint <SHA256:fingerprint>
```

- `--host devbox` is also the known_hosts token. Every Devbox ssh spawn (commands,
  scripts, preflight, `db shell` attach and its login relay, port forwards) adds
  `-o ProxyCommand=<cmd> -o HostKeyAlias=devbox`, so `StrictHostKeyChecking=yes` verifies
  the pinned key through the proxy even though the box's IP changes.
- `ssh-keyscan` cannot use a ProxyCommand, so the host-key step reads the keys with `ssh`
  through the proxy (no authentication; the first probe may wait for a stopped box to
  start). `--fingerprint` must match one of them. Get it with
  `ssh devbox 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub'`.
- Mutagen's daemon and the rsync classes run your plain `ssh <user>@devbox`, so they rely
  on the `Host devbox` block in `~/.ssh/config`. Preflight's `ssh-proxy-route` check
  blocks, with the fix, when `ssh -G` shows no ProxyCommand for the alias.
- Set, change, or remove the ProxyCommand on an existing profile:
  `db profile proxy-command set "$HOME/.local/bin/devbox proxy" --profile <id>`,
  `db profile proxy-command clear --profile <id>`, `db profile proxy-command show --profile <id>`.
  `db connect` and `db profile create` accept `--proxy-command` too. OpenSSH expands
  `%h`/`%p`/`%r` in the command; write a literal `%` as `%%`.
- The installer never clobbers the devboxes CLI: when `~/.local/bin/devbox` is a script
  (the devboxes CLI), it installs this release as a real `~/.local/bin/db` file and leaves
  `devbox` alone, so use `db` on those machines.
- Profiles without `proxyCommand` behave exactly as before.

## 4. Path A — `db init` (seed a new hub)

Use this on the machine whose files are the seed. Placeholders are always shown in
angle brackets; the following are real-value examples only:

```sh
HOST=100.115.247.85                 # example hub host
USER=felipe                          # example hub user
LOCAL_ROOT="$HOME/exowatt"          # example local root
REMOTE_ROOT="/home/$USER/exowatt"   # optional; omit the flag for the default
PROFILE=exowatt                      # optional; omit the flag for the default
```

Review the host key through an independent channel:

```sh
ssh-keyscan -T 10 -p 22 "$HOST" | ssh-keygen -lf - -E sha256
FINGERPRINT='SHA256:<reviewed-host-key>'
```

Prefer the reviewed fingerprint. Use `--yes` only when pre-verification is impossible;
never treat a changed fingerprint as routine. With the variables above, run:

```sh
db init --host "$HOST" --user "$USER" --local-root "$LOCAL_ROOT" \
  --remote-root "$REMOTE_ROOT" --profile "$PROFILE" \
  --fingerprint "$FINGERPRINT"
```

For `init`, omitted `--profile` is the sanitized basename of `--local-root` (non-alphanumerics become `-`, capped at 64 characters, must start alphanumeric, otherwise `devbox`); omitted `--remote-root` is remote `$HOME`/basename; `--port` defaults to 22. `--local-root` may contain
seed files. The remote root must be empty/missing unless `--adopt-remote` is explicit;
divergent files are two-way-safe conflicts, never silent deletions.

Human progress is on stderr. On a successful run, the eleven step lines appear in this order (a failure stops at the failed step):

```text
local-root      → host-key → profile → remote → preflight → default-profile
→ env-file → shell-dir → service → pair → hub-registry
```

Each line is `ok` (completed), `skipped` (not requested, normally env-file/shell-dir or
`--no-pair`), `warning` (best-effort service/registry or remote repair needs attention),
or `failed` (the step blocked). The usual successful tail is `... pair ok → hub-registry
ok → result.status: ready`; a warning can accompany `ready`. `--no-pair` intentionally
ends `blocked` (exit 1) so pairing can happen later.

For machine output, save the standard JSON envelope (no human progress):

```sh
db init --host "$HOST" --user "$USER" --local-root "$LOCAL_ROOT" \
  --remote-root "$REMOTE_ROOT" --profile "$PROFILE" \
  --fingerprint "$FINGERPRINT" --json >init.json
```

Acceptance checks are literal:

```sh
jq -e '.result.status == "ready"' init.json
DB_STATUS="$(db mutagen status --profile "$PROFILE" --json)"
printf '%s\n' "$DB_STATUS" | jq -e '.result.daemon.running == true'
printf '%s\n' "$DB_STATUS" | jq -e '.result.daemon.origin == "service"'
printf '%s\n' "$DB_STATUS" | jq -e '.result.service.running == true'
printf '%s\n' "$DB_STATUS" | jq -e '.result.topology.verdict == "ok"'
printf '%s\n' "$DB_STATUS" | jq -e '.result.hub.registered == true'
printf '%s\n' "$DB_STATUS" | jq -e '[.result.sessions[].topology] | all(. == "spoke-to-hub")'
```

Recovery: if preflight is blocked, run `db preflight --profile "$PROFILE" --json`, fix
each blocker, then `db pair --profile "$PROFILE"`; if the remote root is non-empty,
use `db connect` for an existing hub or rerun `db init --adopt-remote` only after review;
if the profile exists, choose another ID, pass `--force` deliberately, or run
`db mutagen setup --profile "$PROFILE"` for the existing profile.

## 5. Path B — `db connect` (join an existing hub)

Use a fresh/missing local root on another laptop. The remote root already exists and is
the source of truth; the first sync pulls it down. Example values are the same host as
§4:

```sh
HOST=100.115.247.85                 # example
USER=felipe                          # example
REMOTE_ROOT="/home/$USER/exowatt"   # example existing hub root
LOCAL_ROOT="$HOME/exowatt"          # optional; default is $HOME/<remote-basename>
PROFILE=exowatt                      # optional; default is remote-root basename
ssh-keyscan -T 10 -p 22 "$HOST" | ssh-keygen -lf - -E sha256
FINGERPRINT='SHA256:<reviewed-host-key>'
```

Run the same fingerprint-reviewed command shape as §4:

```sh
db connect --host "$HOST" --user "$USER" --remote-root "$REMOTE_ROOT" \
  --local-root "$LOCAL_ROOT" --profile "$PROFILE" --fingerprint "$FINGERPRINT"
db connect --host "$HOST" --user "$USER" --remote-root "$REMOTE_ROOT" \
  --local-root "$LOCAL_ROOT" --profile "$PROFILE" --fingerprint "$FINGERPRINT" --json >connect.json
```

For `connect`, omitted `--profile` is the same sanitized basename of `--remote-root`; omitted `--local-root` is local `$HOME`/basename; `--port` defaults to 22. Check `jq -e '.result.status == "ready"' connect.json`, then run the §4 status checks. The local root must be empty or missing unless `--allow-non-empty-local` is explicit;
with that override, differences become conflicts rather than deletions. `connect` runs
the same eleven steps, preflight, service setup, pairing, and hub registry checks as
`init`; use the §4 JSON acceptance checks after it returns `ready`.

Two topology refusals are intentional: `hub-is-local` is rejected before any step with
`operation_conflict` and exit **6**, because Devbox never syncs local ↔ local;
`hub-root-is-a-spoke` fails the `remote` step with exit **1**, because a spoke must never
become another spoke's hub. Connect to the actual remote hub instead. Recovery is the
same as §4: blocked preflight → `db preflight --json`, fix, `db pair`; non-empty local →
empty it or explicitly use `--allow-non-empty-local`; existing profile → a new ID or
`--force`.
## 6. Path C — existing profile / upgrade

For a profile created by Devbox ≤0.2.17, or any profile whose daemon service was not
installed, run:

```sh
db mutagen setup --profile <id>
db mutagen status --profile <id>
```

Setup is idempotent and installs the app-private LaunchAgent on macOS or
`systemd --user` unit on Linux, then registers the spoke/hub when a profile is selected.
A `legacy wrapper found` message means the unused pre-0.3.0 hand-written
`~/.local/bin/devbox-mutagen-daemon` still exists; setup has taken ownership with the
canonical state-root wrapper, so remove the old wrapper only after checking its path.
`db mutagen status` should show `daemon.origin: service`, a running service, and
`topology.verdict: ok`.
## 7. Daily use

```sh
db shell                                  # attach/create persistent remote tmux shell
db shell new <name>                       # create a named shell
db status                                 # workspace and sync health
db sync                                   # sync every machine now (live view; skips unreachable ones)
db pair                                   # start/resume this profile's sessions
db run -- <command>                       # detached remote job
db jobs log --job-id <id>                 # bounded job-log tail
db ports open --remote-port <port>        # foreground SSH port forward
db mutagen status                         # daemon/service/topology/hub health
db mutagen logs                           # keepalive log tail
db mutagen restart                        # graceful daemon stop, then service restart (about 45s)
db profile env-file set ~/.pi/agent/phi.env  # opt-in local credential passthrough
db profile device set <alias> --profile <id>  # give a profile a human-facing alias
db shell new foobar --device <alias>       # --device is a global alias for --profile
db device --default <alias>                # make that device the default (= profile use <id>)
```

`--device <name>` works everywhere `--profile <id>` does (they must agree if both are
passed) and resolves by profile ID first, then by the profile's `device` alias — handy
when one local root is a spoke of two hubs, for example `db shell new foobar --device
exodell` and `db shell new foobar --device macmini` from the same machine and the same
local root, each attaching to its own hub.

To stop passing the flag, make one device the default: `db device --default <alias>`
resolves the alias (or a profile id) and sets that profile as the default, exactly like
`db profile use <id>`; every later command without `--profile`/`--device`
(`db shell new`, `db shell`, `db run`, `db mutagen status`, ...) then routes there.
`db device` lists devices with the default marked, `db device --default` shows it, and
`db device --clear-default` clears it.

```bash
db device --default aws
db shell new agents      # opens on aws, no --device needed
```

The env-file path is local-authoritative and its values are never printed or synced.
Never sync `.git`, `.env`/`.env.*`, `node_modules`, caches, sessions, credentials, or
runtime state; see [docs/QUICKSTART.md](docs/QUICKSTART.md) for the complete exclusion
and conflict policy. Spokes always sync only with the one hub.

### Logging in to phi/Claude from a devbox shell

An attached shell relays the hub's OAuth callback listeners (`53692` for Anthropic,
`1455` for Codex, and `1456` for radius) to localhost only while a login is active.
Use `db shell --no-login-relay` or `DEVBOX_SHELL_LOGIN_RELAY=0` to opt out. If a hub
listener refuses the callback, paste the full redirect URL shown by the browser into
the phi prompt; this manual fallback is always safe and keeps OAuth credentials on the
hub.

## 8. Troubleshooting, teardown, and automation

| Symptom | Command/action | Meaning |
| --- | --- | --- |
| Preflight blocked | `db preflight --profile <id> --json` | Read every blocker/remediation; fix the host, then `db pair`. |
| Host key mismatch | Re-run the fingerprint recipe; do not use `--yes` blindly | The pinned endpoint changed or is not the reviewed host. |
| Remote root non-empty | `db connect` or reviewed `db init --adopt-remote` | `init` protects existing hub data. |
| Local root non-empty on connect | Use an empty root or `--allow-non-empty-local` | Connect pulls the hub; the override preserves conflicts. |
| Profile already exists | New `--profile`, deliberate `--force`, or `db mutagen setup --profile <id>` | Replacement is never implicit. |
| `hub-is-local` | Choose a remote Ubuntu hub | Local ↔ local is an operation conflict (exit 6). |
| `hub-root-is-a-spoke` | Connect to that spoke's actual hub | Spoke-to-spoke chaining is forbidden (exit 1). |
| `origin: on-demand` | `db mutagen setup --profile <id>` | The service does not own the daemon across reboot. |
| Service installed but daemon stopped | `db mutagen logs --lines 80`; `db mutagen restart` | Devbox gracefully stops Mutagen first; the wrapper forwards SIGTERM and recovery should take about 45s. |
| `systemd --user`/linger failure | `sudo loginctl enable-linger <user>`; fresh SSH; rerun setup | Durable user services need a healthy manager and `Linger=yes`. |
| Topology not `ok` | `db mutagen status --profile <id> --json` | Inspect every session; repair to local root → hub, never spoke → spoke. |

**Teardown (scope it; inspect other profiles first).** Service-only is
`db mutagen delete`: it removes only the local service unit and canonical wrapper;
sessions and `${STATE_ROOT}/mutagen` remain. Stop syncing one profile with
`db disable --profile <id>`; this cleans owned sessions (stopping the shared daemon only
when no other profile has a session) but does not delete the profile. Full removal, only after every spoke is disabled and the paths
are confirmed disposable, removes the exact local workspace, profile, and matching
remote state — never the whole state root:

```sh
STATE_ROOT="${DEVBOX_STATE_ROOT:-$HOME/.local/state/devbox}"
PROFILE=<id>
LOCAL_ROOT=<absolute-local-root>
REMOTE_ROOT=<absolute-remote-root>
HUB_ID=<12-hex-hub-id>
SPOKE_ID=<spoke-id>
db disable --profile "$PROFILE"
db mutagen delete
rm -rf -- "$LOCAL_ROOT" "$STATE_ROOT/profiles/$PROFILE" "$STATE_ROOT/profiles/$PROFILE.json"
# Also inspect before removing: $STATE_ROOT/spoke.json, spoke-roots.json, config.json.
ssh <user>@<host> "rm -rf -- '$REMOTE_ROOT' \"\$HOME/.local/state/devbox/$PROFILE\" \"\$HOME/.local/state/devbox/hub/$HUB_ID/spokes/$SPOKE_ID.json\""
# Remove hub.json / the hub directory only after all spokes are gone.
```

Exact local state includes `${STATE_ROOT}/profiles/<id>/` (known_hosts, journals and
job logs), `${STATE_ROOT}/profiles/<id>.json`, `${STATE_ROOT}/mutagen/`,
`${STATE_ROOT}/bin/devbox-mutagen-daemon`, `${STATE_ROOT}/logs/mutagen-daemon.log`,
`spoke.json`, `spoke-roots.json`, and `config.json`; macOS also has
`~/Library/LaunchAgents/com.exowatt.devbox.mutagen-daemon.plist`, while Linux has
`${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/devbox-mutagen-daemon.service`.
The remote exact paths are `<remote-root>`, `~/.local/state/devbox/<profile>`, and
`~/.local/state/devbox/hub/<hubId>/hub.json` plus
`.../spokes/<spokeId>.json`. Mutagen's remote agent cache may be
`~/.mutagen/agents/0.18.1/`.

**Automation contract.** Every command accepts `--json` and uses the standard envelope
`{ "schemaVersion": 1, "command": "...", "ok": true, "result": {} }`; errors put
`code`, `message`, `retryable`, and optional `context` under `error`. Inspect both JSON
and the process exit code. Exit codes are: **0** successful/ready; **1** blocked or
failed bootstrap, topology violation, unhealthy installed service, or uncategorized
failure; **2** `invalid_argument` usage; **3** `devbox_operation_blocked`; **5**
`auth_required`, `bridge_denied`, or `bridge_scope_denied`; **6**
`operation_conflict` (including `hub-is-local`); and **130** `cancelled`.

## 9. Report back to your human

After setup, paste these six facts (from `--json` where possible):

1. **Profile:** `<profile-id>`.
2. **Hub:** `<user>@<host>:<remote-root>`.
3. **Spoke:** `<spoke-id>`.
4. **Daemon:** `origin` and whether it is running (`service` + `true` is expected).
5. **Sessions:** count and every `topology` (all should be `spoke-to-hub`; verdict `ok`).
6. **Next command:** the command you will run, normally `db shell` or `db status`.

### Multiple devices and local shell cleanup

When more than one profile is configured, `db shell ls` (without `--profile` or
`--device`) probes every SSH device once, in parallel, in a single round trip (3 s
connect budget, 5 s per host; longer through a ProxyCommand that is waking a box). On a
terminal it shows a live line per device and prints each device as soon as it answers;
`--json` and piped output stay plain. A device that just failed is skipped for 60 s
(`--refresh` retries it).
Targets are searched across devices; a unique match on another hub is selected and
reported. Use `--device <alias>` when a numeric/name target is ambiguous. Detached
cleanup can stay scoped (`db shell rm --unattached --device <alias>`) or cover every
hub (`db shell rm --unattached --all-devices`). From inside any Devbox tmux shell,
`db shell rm this` kills the current local tmux session and does not require a
self-profile or self-SSH connection.
