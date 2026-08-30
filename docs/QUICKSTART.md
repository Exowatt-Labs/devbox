# Devbox quickstart

Devbox is a standalone CLI for a resilient roaming development workspace: an approved
Linux host is the execution machine, your Mac remains the control surface, and the
workspace's portable files stay synchronized over pinned OpenSSH and Mutagen. The same
profile can run consistent detached jobs under the remote user's `systemd --user`, read
job logs, and forward ports without copying credentials or treating Git metadata and
runtime state as ordinary two-way files.

## Install and enable the feature

Devbox releases are private GitHub releases. Authenticate first with GitHub CLI or give
the installer a token that can read `Exowatt-Labs/devbox` releases:

```sh
gh auth login
# Or, in a shell where the token is already available:
export GH_TOKEN=…
curl --fail --location --proto '=https' --tlsv1.2 \
  https://github.com/Exowatt-Labs/devbox/releases/latest/download/devbox-install.sh | sh
```

The installer places the standalone binary on your `PATH` (Felipe's install is
`$HOME/.local/bin/devbox`). Verify it:

```sh
devbox --version
```

Profiles are a hard, off-by-default gate. Put this exact managed block in the startup
file read by your login shell (for zsh login shells, `~/.zprofile`):

```sh
# >>> devbox (managed) >>>
export DEVBOX_PROFILES=1
export DEVBOX_MUTAGEN_BINARY="$HOME/.local/opt/mutagen-0.18.1/extracted/mutagen"
# <<< devbox (managed) <<<
```

Start a fresh login shell and check both the binary and the gate:

```sh
zsh -lc 'devbox --version && echo flag=$DEVBOX_PROFILES'
```

`DEVBOX_MUTAGEN_BINARY` must be an absolute path to the approved Mutagen v0.18.1
binary. Devbox uses a private data directory; do not point it at the default global
Mutagen namespace.

## Create and pair a profile

A profile pins one SSH endpoint, its host key, and an absolute local/remote root pair.
For a new or disposable workspace, guard both roots before creating the profile; do not
adopt a directory that already contains data:

```sh
PROFILE=roam
HOST=100.115.247.85
USER=felipe
LOCAL_ROOT="$HOME/scratch/roam"
REMOTE_ROOT=/home/felipe/roam

# Create only missing roots. Stop instead of adopting either non-empty root.
if [ -e "$LOCAL_ROOT" ] && [ -n "$(find "$LOCAL_ROOT" -mindepth 1 -print -quit)" ]; then
  printf 'Refusing non-empty local root: %s\n' "$LOCAL_ROOT" >&2; exit 1
fi
mkdir -p "$LOCAL_ROOT"
ssh "$USER@$HOST" 'set -eu
  root=/home/felipe/roam
  if [ -e "$root" ] && [ -n "$(find "$root" -mindepth 1 -print -quit)" ]; then
    printf "Refusing non-empty remote root: %s\\n" "$root" >&2; exit 1
  fi
  mkdir -p "$root"'
```

Scan the endpoint, choose the exact SHA-256 fingerprint you reviewed, and pass it to
`profile create`. `--fingerprint` is the pin; `--yes` accepts the scanned host keys
without an interactive prompt. The profile writes its private `known_hosts` file under
local Devbox state.

```sh
ssh-keyscan -T 10 -p 22 "$HOST" > /tmp/devbox-known-hosts
ssh-keygen -lf /tmp/devbox-known-hosts -E sha256
FINGERPRINT='SHA256:replace-with-the-reviewed-key-fingerprint'

devbox profile create \
  --profile "$PROFILE" \
  --host "$HOST" \
  --port 22 \
  --user "$USER" \
  --local-root "$LOCAL_ROOT" \
  --remote-root "$REMOTE_ROOT" \
  --fingerprint "$FINGERPRINT" \
  --yes
rm -f /tmp/devbox-known-hosts
```

If `--fingerprint` is omitted, the CLI can accept the first key returned by
`ssh-keyscan` when `--yes` is supplied. Pinning is preferred. A profile ID may not be
overwritten unless `--force` is explicitly passed; do not use `--force` as a routine
recovery action.

Run the read-only checks, then start the paired profile. With one saved profile, Devbox
resolves the profile automatically, so everyday commands stay short:

```sh
devbox preflight --profile "$PROFILE" --json
devbox profile use "$PROFILE"
devbox pair --json
devbox status --json
```

For a multi-profile machine, keep the explicit form when you need a different target:

```sh
devbox status --profile "$PROFILE" --json
```

Preflight must report `status: "ready"` with no blockers. It checks the exact endpoint
and host key, Ubuntu 22.04/24.04 amd64, reviewed sudo access, a running user systemd
manager, user linger, required tools, capacity, and path safety. Pairing returns a
`ready` profile and starts the app-owned sync supervisor. Leave it paired; use `sync`
to resume the supervisor after a reconnect:

```sh
devbox sync --json
devbox status --json
```

## Sync behavior and safety

The hot backend is Mutagen v0.18.1 in `two-way-safe` mode for the
`portable-working` and `portable-declarative` classes. Both roots may receive ordinary
portable-file edits. Mutagen preserves modify/modify, delete/modify, type, permission,
case, and Unicode conflicts for review; it does not silently choose a last writer.
`devbox-backend=mutagen` sessions are private to the profile and are labeled with the
complete set below:

```text
devbox-backend=mutagen
devbox-profile=<profile-id>
devbox-root-class=portable-working | portable-declarative
devbox-session=<profile-id>-portable-working | <profile-id>-portable-declarative
```

`two-way-safe` does not mean every path is a replica. Git metadata (`.git`), active Phi
sessions, credentials and OAuth state, databases, sockets, package stores, virtual
environments, generated/build output, and stateful services are excluded or handled by
their own authority policy. If Mutagen is unavailable, the configured rsync fallback is
directional and degraded; it is **not** a safe two-way mirror. Check `sync.capability`,
`sync.state`, `sync.watchMode`, `sync.conflictCount`, and observation freshness in JSON
status before treating a profile as healthy.

## Run jobs and read logs

Runs are consistent by default: Devbox verifies and materializes a remote generation
before launching the command, so the job does not run against an unverified workspace.
Jobs are detached by default, IDs are generated when omitted, and the profile's remote
root is the default working directory:

```sh
devbox run -- pnpm build
# prints the generated job ID prominently

devbox jobs status --job-id <job-id> --json
devbox jobs log --job-id <job-id> --json
```

Pass `--consistent` when scripting for clarity; it remains accepted as a no-op. Use
`--profile`, `--id`, and `--cwd` when you need to override the defaults.

Use a new job ID for a deliberate retry after a terminal failure. Reusing an ID attaches
to the existing registry record and does not launch a duplicate command. Add
`--attach` to `run` when the CLI should remain in the foreground until the job ends;
Ctrl-C requests cancellation. `jobs log` is a bounded tail; its output can contain
sensitive workload data.

## Persistent terminal (`devbox shell`)

`devbox shell` opens a tmux-managed terminal on the profile's remote host at the
profile remote root. If the network drops or the terminal window closes, tmux keeps
the terminal and its long-running work running. Run `devbox shell` again to attach to
the `devbox-<profile>-main` session, or choose another suffix with `--name <s>`. Use
`Ctrl-b d` to detach cleanly; closing the window is equally safe. List owned sessions
with `devbox shell --list` (add `--json` for scripts), and stop one with
`devbox shell --kill <s>`.

The first shell/list/kill operation checks for `tmux`. If it is absent, Devbox uses
only non-interactive `sudo -n apt-get install -y --no-install-recommends tmux`; if
that is unavailable, it prints the exact command to run and never prompts.

## Open a port

Port forwarding is foreground-only. The command prints the local binding and stays in
the foreground until `SIGINT`/`SIGTERM`; Ctrl-C closes the forward cleanly:

```sh
devbox ports open --remote-port 8080
```

Use `--label "my service"` for an operator label. Add `--public` only when you have
intentionally approved a non-loopback listener; it is the actual v0.1.5 acknowledgement
flag (`--allow-public-listener` is not valid).

## Inspect and disable safely

Use human output for a quick check and JSON when recording evidence:

```sh
devbox status
devbox status --json
```

`devbox disable` is the cleanup boundary for a running profile. It flushes and pauses
each app-owned backend, terminates every session carrying the complete Devbox label set,
verifies that no owned sessions remain, stops the private Mutagen daemon, and performs
only profile-scoped remote agent cleanup. If any ownership, pause, flush, or verification
step cannot be proven, disable fails closed; do not replace it with a global `pkill`, a
global `mutagen daemon stop`, or broad `rsync --delete`:

```sh
devbox disable --json
```

## State and the feature gate

Local state defaults to `${DEVBOX_STATE_ROOT:-$HOME/.local/state/devbox}`:

```text
${DEVBOX_STATE_ROOT:-$HOME/.local/state/devbox}/profiles/       profiles, operations, and pinned known_hosts
${DEVBOX_STATE_ROOT:-$HOME/.local/state/devbox}/generations/    local generation and recovery data
${DEVBOX_STATE_ROOT:-$HOME/.local/state/devbox}/mutagen/        private Mutagen data directory
```

The remote state root is
`$HOME/.local/state/devbox/<profile-id>`; job units use the `devbox-*.service` prefix
under the remote user's `systemd --user`. The remote workspace itself is the profile's
configured `remote-root` (for example `/home/felipe/roam`). To inspect only Devbox's
Mutagen sessions:

```sh
MUTAGEN_DATA_DIRECTORY="$HOME/.local/state/devbox/mutagen" \
  "$DEVBOX_MUTAGEN_BINARY" sync list
```

The feature gate is strict: unset, empty, whitespace, or `0` disables profiles. Any
other non-empty value enables them; use `DEVBOX_PROFILES=1`. With the gate off, an
operational CLI command refuses to run and exits with status **2**:

```sh
set +e
env -u DEVBOX_PROFILES devbox status --profile "$PROFILE"
printf 'exit=%s\n' "$?"  # exit=2
set -e
```

Enable the variable in the environment of both the standalone CLI and any Devbox runtime
before using the profile.

## Uninstall and complete cleanup

There is no `devbox uninstall` subcommand in v0.1.5. For a disposable profile, first
stop it and prove that the private Mutagen selector is empty. Only then remove the exact
profile roots and profile state; inspect every path before running the destructive lines:

```sh
PROFILE=roam
LOCAL_ROOT="$HOME/scratch/roam"
REMOTE_ROOT=/home/felipe/roam

# Stop and verify ownership-scoped cleanup.
devbox disable --profile "$PROFILE" --json
MUTAGEN_DATA_DIRECTORY="$HOME/.local/state/devbox/mutagen" \
  "$DEVBOX_MUTAGEN_BINARY" sync list

# Only if these exact roots are disposable and the list above has no Devbox sessions.
rm -rf -- "$LOCAL_ROOT"
rm -rf -- "$HOME/.local/state/devbox/profiles/$PROFILE" \
         "$HOME/.local/state/devbox/profiles/$PROFILE.json"
ssh felipe@100.115.247.85 'rm -rf -- \
  /home/felipe/roam \
  /home/felipe/.local/state/devbox/roam'

# Remove the exact marked block from ~/.zprofile, then remove the installed CLI.
rm -f -- "$HOME/.local/bin/devbox"
```

Do not remove the whole `$HOME/.local/state/devbox` tree if another profile uses it.
Remove the dedicated Mutagen binary only if it is not used by another workflow. Keep
`docs/devbox-recovery.md` beside this guide for network loss, conflicts, host-key drift,
failed jobs, and VM reboot recovery.
