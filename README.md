# Devbox
> **Agents (and humans) doing first-time setup — local or remote — start here: [AGENT-SETUP.md](AGENT-SETUP.md).**

Resilient roaming dev workspaces: pair a local workspace with a remote Linux
host, keep it bidirectionally synced (Mutagen v0.18.1, two-way-safe), run
consistent detached jobs under `systemd --user`, and forward ports — all over
plain OpenSSH. Devbox is a standalone product with its own CLI and runtime.

## Install

Releases are private. With GitHub CLI authenticated, install the latest release for
this machine:

```sh
gh release download --repo Exowatt-Labs/devbox --pattern devbox-install.sh --output - | sh
```

Or download a target archive (`devbox-darwin-arm64.tar.gz`,
`devbox-darwin-x64.tar.gz`, `devbox-linux-x64.tar.gz`, `devbox-linux-arm64.tar.gz`) and
verify against `SHA256SUMS`. The installer also creates or updates the `db` symlink beside
`devbox`; it leaves a regular file or unrelated symlink at that path untouched. When
`devbox` there is another tool (the AWS devboxes CLI), it installs a real `db` file
instead and leaves `devbox` alone. AWS devboxes (`ssh devbox`): see
[docs/QUICKSTART.md](docs/QUICKSTART.md#aws-devboxes-ssh-devbox).

## Upgrade

Releases are private. With GitHub CLI already authenticated, install the latest
published release for the current platform, then verify both command names:

```sh
gh release download --repo Exowatt-Labs/devbox --pattern devbox-install.sh --output - | sh
devbox --version
db --version
```

The two version commands should report the same Devbox version. The installer
retrieves the token from `gh auth token`; when GitHub CLI is unavailable, use an
authenticated GitHub browser/API client to download the private `devbox-install.sh`
asset, then export `GH_TOKEN` and run the downloaded installer as shown in
[`docs/INSTALL.md`](docs/INSTALL.md).

## Set up in three commands (agents start here)

`db` and `devbox` are the same binary; use whichever name is shorter in a shell or script.
A workspace has one remote **hub** (Linux host + remote root, the source of truth) and one
or more local **spokes** (Mac or Linux machines). Spokes never sync with each other.

```text
laptop A (spoke)  <──────>  HUB: Ubuntu host + remote root  <──────>  laptop B (spoke)
                         ✗ A <──────────────> B
                         no spoke-to-spoke sync
```

Run these commands literally. The first machine seeds the hub; each additional machine
joins that same hub:

```sh
# 1. Machine that already has the files (it becomes a spoke; the remote becomes the hub):
db init --host 100.115.247.85 --user felipe --local-root ~/exowatt --remote-root /home/felipe/exowatt --yes
# 2. Any other machine that should join the same hub:
db connect --host 100.115.247.85 --user felipe --remote-root /home/felipe/exowatt --yes
# 3. Check the daemon service, sessions, topology, and hub registry:
db mutagen status
```

For the complete remote preparation, defaults, fingerprint flow, JSON acceptance checks,
recovery, and teardown, follow the canonical [first-time setup runbook](AGENT-SETUP.md).
It is the source of truth; this README intentionally does not duplicate those details.

### Verify

```sh
db mutagen status
db status
db shell
```

### Default device

With several devices configured, pick the one commands use when you pass no
`--profile`/`--device`: `db device --default <alias>` resolves the device alias (a
profile id also works) and sets it as the default profile, exactly like
`db profile use <id>`. `db device` lists devices (alias, profile, user@host; `*` marks
the default), `db device --default` shows the current one, and `db device --clear-default`
clears it. `DEVBOX_PROFILE` and an explicit `--profile`/`--device` still win per command.

```sh
db device --default aws
db shell new agents      # opens on aws, no --device needed
```

### Sync every machine now

`db sync` pushes everything Mutagen is hooked up to — the workspace, clipboard-paste
images, MCP credentials, phi sessions — to **all** machines at once, with a live view.
No flags means every machine (the default device does not narrow it); `--profile <id>`
or `--device <alias>` narrow it.

```sh
db sync                    # every machine, live board
db sync --device macmini   # one machine
db sync --wake             # also start a stopped AWS devbox
db sync --plain            # line log (cron/launchd); --json for the result envelope
```

A machine that does not answer a short ssh probe is skipped (`unreachable`), a stopped AWS
devbox is skipped unless `--wake`, a machine whose connection drops for 30 s mid-sync is
skipped (`stalled`), and `--timeout <seconds>` caps each machine (default 900, `0` = none).
A busy Mutagen daemon or a loaded Mac never skips a machine: it keeps waiting (`Mutagen busy`)
until the flush ends or the cap.
Skips never block the other machines or fail the command. Sessions that were paused stay
paused afterwards (also on Ctrl-C; a second Ctrl-C exits at once and leaves the pause to Mutagen). Optional per-profile
hooks live at `~/.local/state/devbox/hooks/sync/<profile-id>` (`<hook> before|after`).
Exit `0` = nothing failed, `1` = a machine failed, `130` = interrupted. One run at a time:
a second `db sync`, `db mutagen stop`, and `db mutagen restart` wait for the lock. Details:
[`docs/devbox.md`](docs/devbox.md#sync-every-machine-now-devbox-sync).

For the literal agent runbook, defaults, fingerprints, JSON acceptance checks, multi-machine
rules, and recovery, read [`AGENT-SETUP.md`](AGENT-SETUP.md). The longer operator reference
is [`docs/QUICKSTART.md`](docs/QUICKSTART.md).

## Quick start

Use [`AGENT-SETUP.md`](AGENT-SETUP.md) for first-time local + remote setup and
[`docs/QUICKSTART.md`](docs/QUICKSTART.md) for the longer operator workflow. Those guides
cover profiles, safe two-way sync, shells, jobs, ports, state, recovery, and cleanup.

**Copper on the box:** agents can drive a real, signed-in Copper browser on a devbox through
the `copper` MCP, viewable over VNC from the Mac — see [`docs/copper-view.md`](docs/copper-view.md)
(`sh integrations/copper-view/setup.sh`).

## Development

Node 24, pnpm 10.24.0. No Docker anywhere.

```sh
pnpm install --frozen-lockfile
pnpm ci          # typecheck + tests + lint + ratchet + requirement matrix
pnpm bundle      # dist/cli/index.mjs (esbuild fallback artifact)
pnpm build:sea   # native executable for the current platform
```

## License

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
