# Devbox releases

Devbox releases are tag-driven GitHub Releases in the private `Exowatt-Labs/devbox`
repository, built and published by **Roadrunner** (`.woodpecker/release.yaml`; never GitHub
Actions). A pushed `v*` tag runs the CI checks, builds a Node 24 SEA executable for every
target, packages each one, writes a checksum manifest, and publishes one release for the tag.

## Artifact contract

Every release contains exactly these distribution files:

- `devbox-darwin-arm64.tar.gz`
- `devbox-darwin-x64.tar.gz`
- `devbox-linux-x64.tar.gz`
- `devbox-linux-arm64.tar.gz`
- `SHA256SUMS`
- `devbox-install.sh`

Each target archive contains exactly a `devbox` executable and a `README.md`. Mutagen
v0.18.1 is an external managed dependency and is never bundled in a Devbox archive.
Each executable is the official Node `24.22.2` binary for its target (nodejs.org, checked
against `SHASUMS256.txt`) with the bundled CLI injected as a Node SEA blob. All four are built
on a Roadrunner engine VM (Linux x64) by `config/scripts/release.sh build`, which runs
`build-sea.mjs --target <target>` for each; the darwin executables are cross-built and
ad-hoc signed with `rcodesign` (apple-codesign). The build smoke-tests `--version` on
`linux-x64`, and the release is published only when verify and build both pass. Locally,
`pnpm build:sea` still builds the current platform from the running node (on a Mac, ad-hoc
signed unless `MAC_SIGN_IDENTITY` is set); a node built without SEA support (Homebrew) needs
`node config/scripts/build-sea.mjs --target <target>`, which uses the official binary.

## Cut a release

The next release is Devbox `0.6.10`. The latest published release and tag are `v0.6.9`.
The release number must advance from the latest published tag, not be chosen by blindly
incrementing or trusting `package.json`.

Before changing version metadata, verify the publication boundary with authenticated
GitHub state:

```sh
gh release view --repo Exowatt-Labs/devbox --json tagName --jq .tagName
```

For this cut it must report `v0.6.9`. If it reports a newer tag, stop and recalculate
the next version from that tag. Set both `package.json` and `src/cli/version.ts` to
`0.6.10`; the package value alone is not enough because the binary's `--version` output
reads `DEVBOX_VERSION`.

1. Bump both versions, add the release notes below, run the local gates, push to `main`, and
   wait for CI: `gh rr watch --timeout 20m`.
2. Tag that commit and push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z`.
3. Roadrunner runs `release.yaml` (verify, build, publish). Follow it with
   `gh rr watch "$(git rev-parse 'vX.Y.Z^{commit}')"` and read a failure with `gh rr logs`.
   Check the result:
   `gh release view vX.Y.Z --repo Exowatt-Labs/devbox --json assets --jq '[.assets[].name]'`.

A failed release publishes nothing: fix it on `main` and move the unpublished tag
(`git push origin :refs/tags/vX.Y.Z`, tag again, push). `publish` runs as
`exowatt-woodpecker-bot` (push on this repo) with its GitHub token in the Woodpecker repo
secret `github_release_token`, given to tag events only. A `401` from `publish` means that
token was rotated: set the secret again from the operator copy
(`~/.config/exowatt/ci/woodpecker-bot-github-token`).

### Devbox 0.6.10 release notes

- **Released from Roadrunner.** The first release built and published by
  `.woodpecker/release.yaml` on a Linux engine VM (darwin executables cross-built and
  ad-hoc signed with `rcodesign`); GitHub Actions is gone from this repo.
- **Probe timeouts say what the proxy last said.** A `db sync` / `db shell ls` probe that
  ran out of time behind `devbox proxy` always read `box still waking after N s`, even when
  the proxy had reported `running at <ip>, waiting for ssh` (the box was up; ssh just did
  not answer, e.g. the office firewall blocking SSH bursts). It now says
  `box running but ssh not answering after N s (devbox: running at <ip>, waiting for ssh)`
  or `box still waking after N s (devbox: <last proxy line>)`, and ssh connect failures
  carry the same note. Reason codes are unchanged.
- **devbox CLI 13 proxy hints.** Lines mentioning `Tailscale is off` or `devbox doctor` are
  explanations, not a power transition: they no longer extend the probe deadline, and they
  are preferred in the message above. Every other `devbox:` line (including the Tailscale
  self-heal `started it again`) still counts as waking.
- **phi `/transfer-to-devbox` heals instead of failing on ssh's raw text** (hub bundle
  `farce/transfer-to-devbox` v2). It reads `db sync --plain`'s per-device line, so a
  skipped device (exit 0) is treated as unreachable instead of failing later with
  `Connection to UNKNOWN port 65535 timed out`; a connection-level ssh probe failure is
  retried after 5 s and 10 s; an unreachable AWS devbox gets one `devbox doctor --fix`
  (devbox CLI 13+) and one more sync + probe; what is left is reported from doctor's first
  problem and its fix. ssh errors are translated (timeout through the proxy, changed host
  key → `devbox reset-hostkey`, refused key → `devbox key` + `devbox restart`). Its
  `node --test` suite now runs inside `pnpm test`.

### Devbox 0.6.9 release notes

- **Remote titles reach the local terminal.** The private tmux server now forwards the
  pane title (`set-titles on`, `set-titles-string '#{pane_title}'`), so a remote phi's
  `π …` working/needs-input/done titles reach Forca verbatim and drive its tab status and
  notifications. 0.6.8's `set-option -g terminal-features 'clipboard'` replaced tmux's
  whole feature array with a no-op entry, which also disabled title *and* clipboard
  (OSC 52) support for `TERM=xterm*`; the server now restores tmux's stock entries and
  pins `xterm*:clipboard:ccolour:cstyle:focus:title`. These are server-global on the
  profile's private socket, so the first 0.6.9 attach upgrades every session on it;
  clients attached by older CLIs pick them up on their next reattach.
  `allow-passthrough` stays off.
- **phi status titles inside devbox tmux.** phi only paints `π` state titles through a
  title extension; the new `integrations/phi/devbox-phi-status/` extension (Forca's painter,
  activated by the devbox tmux socket instead of `ORCA_PANE_KEY`) must be installed on the
  remote host for the forwarded titles above to carry working/idle state (`node --test test/` there).
  When phi quits it hands the pane back to the hostname, so the tab drops phi's glyph and done check.
- **Terminal markers say why and when.** The OSC 9998 `detach` marker gains `reason`
  (`exit` | `connection-lost` | `error`) and `exitCode`, and the reconnect loop announces
  each wait with a new `state` marker (`state: "reconnecting"`, `attempt`, `retryInMs`);
  an abandoned reconnect ends with a final `detach{reason:"exit"}`. All additive: older
  Forca builds ignore unknown events and keys (see `docs/INTEROP.md`).
- **`shell reconnect --all` skips sessions a Forca tab already shows.** When Forca
  publishes a terminal's devbox session in `forca terminal list --json` (`devbox` field),
  those rows report `status: "already-open"` with the existing tab's handle instead of
  opening a duplicate (a tab mid-reconnect has no tmux client, so `attached` missed it).
  Against Forca builds without that field, nothing changes.

### Devbox 0.6.8 release notes

- **`shell new --run <command>`.** Types `<command>` into the fresh shell once, as if
  typed and followed by Enter (aliases resolve; the shell survives the program's exit),
  then attaches as usual. A tmux session marker makes it idempotent across automatic
  reconnects. One line, at most 4096 bytes, `new` only. Used by phi's
  `/transfer-to-devbox` (`db shell new <name> --cwd <dir> --run "opus --session <id>"`).
- **phi `/transfer-to-devbox` extension source** lives in `integrations/phi/transfer-to-devbox/`
  (published as the phi hub bundle `farce/transfer-to-devbox`; `node --test test/` there).

### Devbox 0.6.7 release notes

- **`shell reconnect --all` reattaches every session, by name.** Each Forca tab now runs
  `devbox shell <tmux-session-name> --profile <id>` instead of `devbox shell <id>`;
  numeric ids are not unique (several sessions on one profile can share an id), so four
  sessions with id 2 used to open four tabs on the same one. Resuming this terminal's
  session in place attaches by name too, and an exact tmux name now always wins over a
  friendly-name match when resolving a shell target.
- **Titled tabs.** Each tab is titled with the session's name (`#<id>` when unnamed, and
  `<name>@<device>` when the same title appears on two devices).
- **Every device.** Without `--profile`/`--device`, `reconnect --all` covers every device
  `shell ls` lists (same parallel probe, budgets, and unreachable memory), launching each
  tab with that device's profile. Unreachable or skipped devices are reported and never
  fail the run. An explicit `--profile`/`--device` keeps the single-profile behaviour. The
  plan table and JSON gain per-row `device`, `profileId`, and `title`, plus
  `skippedDevices`.

### Devbox 0.6.6 release notes

- **Root-anchored excludes.** A profile exclude may start with one `/` to anchor it to the
  sync root: `devbox profile ignore add /.data/ --profile <id>` skips only `<root>/.data`,
  where `.data/` skips every `.data` directory at any depth. Mutagen's ignore syntax and
  rsync's filter rules both read a leading `/` that way. The profile store and
  `profile ignore` / `profile create --ignore` used to reject it (a hand-edited profile
  with one failed to load). `/`, `//x`, and `..` segments are still rejected.

### Devbox 0.6.5 release notes

- **Devbox never leaves a Mutagen session running.** Sync happens only inside `db sync`
  (on demand or from a timer); there is no continuous sync. On 2026-10-13 a `db sync`
  re-pause timed out against a hung daemon, the run stopped tracking those sessions, and
  every later run treated them as user-live and left them running, so two sessions
  live-watched all of `~/exowatt` for two days. Now:
  - `db sync` ends by pausing **every** session in its scope, including any it found
    already running (flushed, never resumed by the run) and those on a skipped machine. A
    pause that times out stays tracked and is asked again at the end of the run; the next
    run pauses anything still running, so a lost pause heals on the next round.
  - New sessions are created with `mutagen sync create --paused` (`pair`, `init`,
    `connect`, credential and paste roots), so pairing never starts a live sync.
  - `devbox mutagen resume` and `devbox mutagen flush` are now one-shot syncs, the same as
    `db sync --profile <id>` (they accept `--wake`, `--timeout`, `--plain`).
    `devbox mutagen pause` is unchanged.
  - In-process resume paths (git-roaming handoff and recovery, consistent-run generation
    snapshots and recovery) now run one resume → flush → pause cycle; conflict resolution
    leaves the session paused for the next `db sync`.
  - `devbox mutagen status` hints when a Devbox session is running while no `db sync`
    holds the run lock.
- **No duplicate workspace session.** `profile create` writes a `portable-declarative`
  class that no path-map entry uses, yet pairing created a second Mutagen session for it
  over the same root pair with the same ignores, doubling every scan and flush. Pairing
  now creates sessions only for portable classes the path map (or `sync.defaultClassId`)
  routes to. Existing pairs keep the old session until
  `devbox disable --profile <id> && devbox pair --profile <id>`; disable terminates
  sessions only and never deletes local or remote files.

### Devbox 0.6.4 release notes

- **The macOS Mutagen service no longer runs at background priority.** The LaunchAgent
  `db mutagen setup` writes set `ProcessType` `Background`, so the daemon and every child it
  spawns (Mutagen's ssh, the `devbox proxy` ProxyCommand and its curl/nc) ran under darwin
  background QoS. On a loaded Mac they starved: ssh to the AWS box failed with `Connection
  timed out during banner exchange` every attempt while the same `ssh devbox` from a shell
  took 1 s, which is what turned into the 0.6.2 resume `failed` and 0.6.3 `stalled` skips.
  The plist now says `Standard`; re-run `db mutagen setup` after upgrading to reload it.

### Devbox 0.6.3 release notes

- **A connection hiccup on resume no longer fails a machine in `db sync`.** Under heavy load
  the AWS box passed its probe, then `mutagen sync resume` returned ssh's `Connection to
  UNKNOWN port 65535 timed out` and the machine ended `failed` (exit 1). Connection-type
  resume errors (timed out, refused/reset/closed, `exit status 255`, host-key/handshake
  trouble) now leave the machine `connecting`: Mutagen keeps the session unpaused and
  retries itself, and the 30 s stall rule skips it as `unreachable` (detail = the ssh
  error) only if it never connects. Other resume errors still fail.
- **Lanes complete independently.** Every lane of a machine inherited the machine's final
  state, so a tiny phi-sessions or paste lane that had synced read `skipped` when the big
  workspace lane on the same machine hit `--timeout`. A lane whose own sessions finished
  flushing is now `synced` in the result and the summary, and the `after` hook runs for each
  profile whose lanes all synced even when another profile on the machine was skipped.

### Devbox 0.6.2 release notes

- **`db mutagen status` no longer flags Devbox's own paste and credential sessions.** The
  clipboard-paste session (`devbox-root-class=paste`) and the credential session
  (`devbox-root-class=credentials`) sync their own roots, not the profile's root pair, so the
  topology check reported them as `session does not point at the configured hub` and exited
  `1`. They are now valid when their local and remote roots match a root in the profile's
  `pasteSync` / `credentialSync` config on the same hub host and user; a different root or
  endpoint is still a violation, as is local ↔ local.
- **A busy daemon or a loaded Mac never skips a healthy machine in `db sync`.** Under a load
  average of 130+, `mutagen sync list` polls could not answer within 15 s and the run skipped
  a machine that was legitimately scanning as `stalled (Mutagen daemon not answering)`, and
  the 3 s / 6 s ssh probe skipped a healthy AWS box as `unreachable`. Failed status polls now
  only show a muted `Mutagen busy · no status for 1:20` note (after 10 s) while the machine
  keeps waiting, bounded by `--timeout`; silence never counts toward the 30 s stall rule,
  which applies only to an endpoint the daemon reports disconnected/connecting. The probe
  budgets are now 8 s connect / 10 s cap direct, 20 s behind a ProxyCommand, and 15 s for
  `devbox status` (and `ssh -G`).

### Devbox 0.6.1 release notes

- **`db mutagen setup` no longer leaves the macOS LaunchAgent unloaded after an upgrade.**
  An upgrade changes the generated wrapper, so setup boots the job out and bootstraps it
  again. launchd tears the old job down asynchronously, and a bootstrap inside that window
  could answer `37` ("Operation already in progress") without loading the job, leaving no
  keepalive service. Setup now waits (up to 10 s) for the label to disappear, then bootstraps
  until `launchctl print` finds the job (up to 5 attempts) and reports the last launchctl
  error otherwise. Sessions are untouched.
- **`db sync --timeout` is never cut short.** A timer that fired a millisecond before the
  clock reached the cap ended the machine early (a 1 s cap reported `timeout 0.9 s`); the
  deadline timer now re-arms for the remainder.

### Devbox 0.6.0 release notes

- **`db sync` syncs every machine now.** `db sync` flushes every Devbox-owned Mutagen
  session on this machine — workspace roots, clipboard-paste images, MCP credentials, phi
  sessions, any other Devbox-labelled session — to every paired machine, all machines in
  parallel, with a live board on a terminal. With no flags it covers all machines (the default
  device and `DEVBOX_PROFILE` do not narrow it); `--profile <id>` / `--device <alias>` narrow
  it. Each machine is probed first (3 s connect, 6 s cap, 10 s behind a ProxyCommand) and
  skipped without blocking the others when `unreachable`, `stopped` (an AWS devbox that is not
  running; `--wake` starts it and waits up to 4 min), `stalled` (an endpoint disconnected for
  30 s mid-sync, or the daemon silent for 60 s), or `timeout` (`--timeout <seconds>`, default
  900, `0` = no cap). `--plain` (or a non-TTY stderr) prints timestamped lines; `--json` prints
  only the result envelope (`.result.machines[]`, synced/skipped/failed counts). Optional
  executable hooks at `~/.local/state/devbox/hooks/sync/<profile-id>` run as `before` / `after`
  (120 s each; a failing hook is a warning). One run at a time: `<state root>/sync.lock` makes a
  second `db sync`, `db mutagen stop`, and `db mutagen restart` wait. Sessions that were paused
  before the run are paused again on every exit path, including Ctrl-C. Exit `0` = nothing
  failed (skips are expected), `1` = a machine failed, `130` = interrupted, `2` = usage error.
  See [`docs/devbox.md`](devbox.md#sync-every-machine-now-devbox-sync).
- **`devbox sync` changed meaning.** Up to 0.5.3, `devbox sync` was an alias for
  `devbox pair` (start/resume one profile's supervisor). Use `devbox pair` for that now; hints
  and docs that said `devbox sync` say `devbox pair`.
- **linux-arm64 release.** Releases now ship `devbox-linux-arm64.tar.gz`, built natively on
  GitHub's `ubuntu-24.04-arm` runner, so `db` runs on arm64 Linux (e.g. inside a `db shell` on
  an AWS Graviton devbox, where `db shell rm this` now works). `devbox-install.sh` picks it on
  Linux `aarch64`/`arm64` instead of refusing, and replaces the pre-release stopgap `db`
  wrapper (a script containing `Stopgap until a linux-arm64 Devbox release exists`); any other
  non-symlink `db` is still left alone.
- **`db shell rm this` reports the real reason.** Only a missing `TMUX`/`TMUX_PANE` prints
  "must run inside a devbox shell (TMUX is not set)"; a session outside the Devbox prefix, a
  session not owned by Devbox, or an unresolvable current tmux session now surface their own
  message instead.

### Devbox 0.5.3 release notes

- **`db device --default <alias>`.** A new `device` command group sets the default profile by
  device alias (a profile id also works), so `db shell new …`, `db shell`, `db run`,
  `db mutagen status`, … route there with no `--profile`/`--device`. It is `db profile use <id>`
  addressed by alias (same config, `profile use` is unchanged); an unknown alias fails with the
  known devices. `db device` / `db device ls` lists devices with `*` on the default (`--json`
  mirrors `profile list`), `db device --default` or `db device default` shows the default, and
  `db device --clear-default` clears it.
- **Faster, live `db shell ls`.** Listing every device now probes each SSH endpoint once (profiles
  sharing a host are no longer probed twice), all in parallel, with one remote script per host
  instead of three sequential ssh calls, and a listing budget of 3 s connect / 5 s per host (10 s
  through a ProxyCommand, extended while `devbox proxy` wakes a stopped box). A host that just
  failed is remembered for 60 s and skipped (`--refresh` retries). On a terminal each device shows
  a live status line on stderr and prints as soon as it answers; the layout is a summary line, an
  aligned line per device and a NAME/ID/STATE/AGE/CWD table. `--json` keeps its shape and adds
  per-device `status`/`elapsedMs`/`default` and top-level `elapsedMs`/`unreachableCount`; session
  rows gain `cwd`. Listing no longer installs tmux on a host that lacks it (that host just has no
  shells); `shell new`/attach still do.

### Devbox 0.5.2 release notes

- `db disable --profile <id>` no longer stops the shared Mutagen daemon while other profiles
  still have sessions. Before this fix, disabling one profile halted every other profile's sessions
  and could leave an on-demand daemon in place of the supervised one. It now stops the daemon only
  once no session of any profile remains.

### Devbox 0.5.1 release notes

Devbox 0.5.1 supports Exowatt's AWS devboxes (`ssh devbox`) as hubs.

- **arm64 Ubuntu hubs.** Preflight's `os-distro-arch` check accepts Ubuntu 22.04/24.04 on
  `aarch64`/`arm64` (e.g. AWS Graviton) as well as amd64. Mutagen 0.18.1's agent bundle
  already ships `linux_arm64`.
- **Per-profile ssh ProxyCommand.** Profiles can have an optional `sshTarget.proxyCommand`, set
  with `--proxy-command` on `db init`/`db connect`/`db profile create` or with
  `db profile proxy-command set|clear|show`. Devbox's own ssh spawns (commands, preflight,
  shell attach plus login relay, port forwards) add `ProxyCommand` and `HostKeyAlias=<host>`, so
  the pinned key is verified through the proxy. The host-key step reads keys with `ssh`
  through the proxy instead of `ssh-keyscan`. The new `ssh-proxy-route` preflight check blocks
  when `~/.ssh/config` does not route the alias, because Mutagen and rsync use plain `ssh`.
  A proxied host is never treated as hub-local. Existing profiles are unchanged.
- **Installer no-clobber.** When `$INSTALL_DIR/devbox` is another tool (a script such as the
  devboxes.apps.exowatt.com CLI), `devbox-install.sh` leaves it alone and installs this binary
  as a real `db` file, replacing a stale `db -> devbox` symlink. The Linux arm64 message now
  lists the published targets.

### Devbox 0.5.0 release notes

Devbox 0.5.0 makes `db shell` multi-device and fixes OAuth logins from a devbox shell.

- `db shell rm --unattached` works again: `--unattached` was parsed as a boolean flag but never
  registered as one, so the top-level validator rejected it with "requires a value".
- **Login relay.** While a `db shell` attach is open, OAuth logins started on the hub (phi
  `/login anthropic` on 53692, OpenAI Codex on 1455, radius on 1456) complete from the local
  browser: a per-attach `-R` unix-socket control channel lets a remote watcher report when the hub
  starts listening on one of those ports; only then does the local `db shell` process bind
  `127.0.0.1:<port>` and relay the browser's callback to the hub over the profile's SSH runner,
  releasing the port when the login finishes. Local phi logins are unaffected when no remote login
  is in progress. Opt out with `--no-login-relay` or `DEVBOX_SHELL_LOGIN_RELAY=0`; ports via
  `DEVBOX_LOGIN_RELAY_PORTS`. Relays are recorded (path only, never the code) in
  `~/.local/state/devbox/logs/login-relay.log`.
- **Device-aware `db shell ls`.** Without `--profile`/`--device`, `db shell ls` lists every
  configured device (profiles sharing one SSH endpoint are grouped under that device's alias) with
  one table per device, the overall most-recent session marked, unreachable profiles reported
  inline, and a JSON `scope: "all-devices"` shape. Explicit `--profile <id>`/`--device <name>` keeps
  the single-profile output and JSON shape that Forca consumes.
- **Cross-device targets.** `db shell <name>` and `db shell rm <name>` look the target up across
  devices when the selection is implicit; a unique match on another device is used with a stderr
  note, an ambiguous one lists the `--device` choices.
- `db shell rm --unattached --all-devices` closes detached sessions on every device; the
  single-device form now hints when other devices still have detached sessions.
- `db shell rm this` is local: it kills the current tmux session through the inherited `TMUX`
  socket and needs neither a profile nor SSH, so it works on any hub (including the Mac mini, which
  cannot SSH to itself).
- **Hub-local execution.** A profile whose SSH endpoint is this machine (matching username plus a
  local interface address, `localhost`, or the hostname) runs its shell commands and interactive
  attaches locally instead of through SSH-to-self; `DEVBOX_FORCE_REMOTE=1` restores SSH. Copying a
  spoke's profile JSON onto the hub is enough for `db shell ls`/`rm` and Forca's session discovery.

### Devbox 0.4.1 release notes

Devbox 0.4.1 fixes two preflight blockers seen on the first real macOS hub: the
`ulimit` check now reads the hard file-descriptor limit and, on darwin only, accepts the
platform's default 256 soft limit when the hard limit meets the budget (Linux hubs are
unchanged); and the local path inventory buffer grew from 128 MiB to 1.5 GiB so a large
multi-repo local root no longer fails with `path-inventory-failed`.

### Devbox 0.4.0 release notes

Devbox 0.4.0 adds macOS (darwin) remote hubs: `db init`/`db connect` accept a darwin
arm64/x86_64 hub alongside Ubuntu 22.04/24.04 amd64, preflight and bootstrap treat
`systemd-user-manager`/`user-linger`/`sudo` as not-applicable/optional on darwin (never
blocking), remote probes are portable (BSD `df`/`python3 shutil.disk_usage`, `shasum -a
256` fallback, POSIX `ls -A`/loop instead of GNU `find -printf`), missing `tmux` installs
via `brew install tmux` instead of `apt-get`, and `db run` fails fast with a clear error
on a darwin hub (`use db shell instead`) because detached jobs need `systemd-run`. A
single local root can now be a spoke of two different hubs at once (for example, one
Ubuntu hub and one macOS hub sharing `~/exowatt`) without tripping the topology guard;
local↔local and spoke-chained hubs are still rejected. The release also adds a global
`--device <name>` flag as an alias for `--profile` (both may be passed only if they
agree), resolved by profile ID first and then by the new optional per-profile `device`
alias field (`devbox profile device set|show|--clear`, mirroring `profile shell-dir`);
credential env staging keeps tmpfs `/dev/shm` on Linux hubs and, on macOS hubs only,
uses the per-user private temp dir (`getconf DARWIN_USER_TEMP_DIR`, mode 0700), still
written with mode 600 through an atomic rename.

### Devbox 0.3.1 release notes

Devbox 0.3.1 fixes app-private daemon status false negatives by wiring the production
process probe, forwards wrapper termination signals so stop/restart cannot orphan a
daemon, and gracefully stops Mutagen before asking the service manager to stop or
restart it.

### Devbox 0.3.0 release notes

Devbox 0.3.0 adds turnkey `db init` and `db connect` bootstrap for a hub-and-spoke
workspace, app-private Mutagen keepalive services on macOS and Linux, hub/spoke registry
and topology checks, and the `db mutagen status|setup|start|stop|restart|delete|logs|flush|pause|resume|spokes` command family. A hub is one remote Linux host and root; every
spoke owns its local daemon and syncs only to that hub. The release retains the unlimited
Mutagen staging behavior introduced in 0.2.17; sessions created by `<= 0.2.16` still
need disable-and-pair recreation after upgrading.

Release from a clean `main` checkout after the normal CI checks are green:

1. Set `version` in `package.json` and `DEVBOX_VERSION` in `src/cli/version.ts` to
   `0.3.0`; update `pnpm-lock.yaml` only if package metadata requires it.
2. Install with `pnpm install --frozen-lockfile`, then run the local validation and
   current-platform SEA smoke check described below.
3. Commit the version bump and merge it to `main` through the repository's normal
   review process.
4. From the merged `main`, create the matching semantic-version tag and push it:

   ```sh
   git checkout main
   git pull --ff-only origin main
   git tag v0.3.0
   git push origin v0.3.0
   ```

The release workflow rejects a tag unless it matches `^v\d+\.\d+\.\d+$` and exactly
matches both `v${package.json.version}` and the `DEVBOX_VERSION` constant. A tag push
starts the Roadrunner release: verify, build, and GitHub Release creation with generated
notes.

For a local preflight, use:

```sh
bash -n scripts/devbox-install.sh
node config/scripts/check-release-tag.mjs v0.3.0
pnpm bundle
pnpm build:sea
```

Before promotion, manually verify a v0.3.0 shell on a tmux 3.4 host: the private
`devbox-<sha256(profile-id UTF-8).hex.slice(0,12)>` socket is used for a new session,
status/mouse/clipboard defaults are present, an existing default-socket session remains
attachable, and repeated `shell rm --all` removes only owned canonical and validated
v0.1.5 sessions on both sockets. Verify `shell rm this` requires the inherited current
session and removes only that exact owned session; verify `shell rm --unattached` removes
only sessions observed detached (`session_attached=0`) and skips attached/unknown races.
Capture the local OSC 9998 attach and detach frames in a TTY, verify
`DEVBOX_TERMINAL_MARKERS=0` suppresses them, exercise human output in a TTY plus
`NO_COLOR=1` and `TERM=dumb`, and verify both `devbox --version` and `db --version`
report `0.3.0`.

Verify the 0.3.0 bootstrap contract as well:

- On macOS, `db mutagen setup` installs and loads the LaunchAgent, and
  `db mutagen status` reports daemon origin `service`.
- `db init` against an empty remote root ends `ready`.
- From a second machine, `db connect` ends `ready`, and `db mutagen spokes` lists both
  spokes on the hub.

Also kill the SSH transport of an attached shell from another terminal (for example,
`pkill -f 'ssh -t.*devbox'`) and confirm the in-place reconnect prompt successfully
re-attaches to the same session. Run `devbox shell reconnect --all --dry-run` and confirm
detached sessions appear with the correct action column. Never use `kill-server` or a
wildcard as a release cleanup step.

## Rollback

Releases are immutable and the installer accepts an explicit version. Roll back by
pointing users or automation at a prior release tag, then verify that prior archive's
checksum before installing it:

```sh
gh release download vX.Y.Z --repo Exowatt-Labs/devbox --pattern devbox-install.sh --output - | DEVBOX_VERSION=vX.Y.Z sh
```

With GitHub CLI unavailable, use an authenticated GitHub browser/API client to download
the private `devbox-install.sh` asset for `vX.Y.Z` and save it as
`./devbox-install.sh`. A bare private-release URL, including one sent with a token
header, returns 404. Then run it with the release-read token:

```sh
export GH_TOKEN='<release-read-token>'
DEVBOX_VERSION=vX.Y.Z sh ./devbox-install.sh
```

Rollback does not remove Devbox state; profiles, generations, Mutagen state, journals,
and remote state remain available for the selected binary to recover. Do not delete
state as part of a release rollback.
