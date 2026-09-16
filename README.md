# Devbox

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
`devbox-darwin-x64.tar.gz`, `devbox-linux-x64.tar.gz`) and verify against
`SHA256SUMS`. The installer also creates or updates the `db` symlink beside
`devbox`; it leaves a regular file or unrelated symlink at that path untouched.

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

## Quick start

See [`docs/QUICKSTART.md`](docs/QUICKSTART.md) for the turnkey install, shell setup,
fingerprint-pinned profile lifecycle, safe two-way sync, jobs, ports, disable guarantees,
state locations, zero-environment contract, automatic Mutagen resolution, and cleanup recipe.

Installing the binary is the opt-in; everyday commands work with zero required environment variables and use the selected profile automatically:

```sh
devbox profile list
devbox status
devbox shell                 # attach to the most recent (or create session 1)
devbox shell new agents       # create another named shell
devbox shell new agents --cwd /home/user/project  # one-off remote start directory
devbox shell ls               # list sessions; rm <id-or-name> closes one
devbox shell resume           # reattach to this terminal's last shell
devbox shell reconnect --all  # reopen detached shells in Forca terminal tabs
db shell rm this              # close exactly the current Devbox-owned session
db shell rm --unattached      # close only detached, profile-owned sessions
db shell rm --all             # close all profile-owned sessions safely
devbox run -- /bin/sh -c 'echo hello'
devbox jobs log --job-id <job-id>
devbox ports open --remote-port 8080
```

**Disconnected?** An SSH transport drop keeps an interactive shell in place: Devbox offers
an in-place retry and reattaches to the same tmux session. Use `devbox shell resume` to
pick up the session this terminal last used, or `devbox shell reconnect --all` to reopen
every detached session through Forca. Pass `--no-reconnect` or set
`DEVBOX_SHELL_RECONNECT=0` to opt out.

Human output is terminal-aware: titles and status lines use restrained semantic
colour on an interactive TTY, and tables adapt to the available width by dropping
low-priority optional columns before truncating values. Use `--json` for a stable,
ANSI-free machine-readable envelope. Automatic colour is disabled whenever
`NO_COLOR` is present (even when empty) or `TERM=dumb`; status symbols also fall back
to ASCII in a dumb or non-UTF-8 locale. `FORCE_COLOR=1` can explicitly opt back into
ANSI colour, while `FORCE_COLOR=0`/`false`/`no` disables it.

Use `--profile <id>` when selecting a different profile on a multi-profile machine;
`DEVBOX_PROFILE` and `devbox profile use <id>` also set the default. For local-authoritative
credentials, set once with `devbox profile env-file set ~/.pi/agent/phi.env`; values are
streamed ephemerally to VM tmpfs for shells and jobs. MCP OAuth credential roaming is
disabled by default; opt in the shared `~/.mcp-auth` cache for a profile with:

```sh
devbox profile credentials enable --profile <profile-id>
```

Images pasted into a remote terminal host land in the laptop's temp dir as
`terminal-paste-*.png`; mirror just those files to the same absolute path on the remote so
the agent can read the pasted path (opt-in, one-way, laptop → remote):

```sh
devbox profile paste enable --profile <profile-id>   # then: devbox sync --profile <profile-id>
```

Docs: [`docs/ubuntu-developer-box-bootstrap.md`](docs/ubuntu-developer-box-bootstrap.md) (Ubuntu host bootstrap),
[`docs/devbox.md`](docs/devbox.md) (operator guide),
[`docs/devbox-recovery.md`](docs/devbox-recovery.md) (recovery),
[`docs/embedding.md`](docs/embedding.md) (embedding contract), [`docs/INTEROP.md`](docs/INTEROP.md) (terminal host interop contract), and
[`docs/RELEASE.md`](docs/RELEASE.md) (release/runbook).

## Development

Node 24, pnpm 10.24.0 (corepack). No Docker anywhere.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm ci          # typecheck + tests + lint + ratchet + requirement matrix
corepack pnpm bundle      # dist/cli/index.mjs (esbuild fallback artifact)
corepack pnpm build:sea   # native executable for the current platform
```
