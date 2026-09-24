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

### What `db init` does

`db init` records these bootstrap steps in this order (a step that was not requested is
still present with `status: "skipped"`):

```text
local-root → host-key → profile → remote → preflight → default-profile
→ env-file → shell-dir → service → pair → hub-registry
```

- `local-root` creates the local root (and permits existing seed files).
- `host-key` scans the endpoint and pins `--fingerprint`, or accepts the first scanned
  key with `--yes`.
- `profile` saves the profile under `${DEVBOX_STATE_ROOT:-$HOME/.local/state/devbox}/profiles/`.
- `remote` creates the remote root and the remote user's `$HOME/.local/state/devbox/<profile>`
  state, and checks/installs remote tmux and user linger.
- `preflight` verifies the endpoint and host prerequisites; a blocker saves the profile
  but does not pair it.
- `default-profile`, `env-file`, and `shell-dir` apply the corresponding local settings.
- `service` installs the local app-private Mutagen keepalive unless `--no-service` is
  supplied; `pair` creates sessions and starts syncing unless `--no-pair` is supplied.
  `--no-pair` deliberately leaves the bootstrap `result.status: "blocked"` (exit `1`)
  so the profile can be paired later.
- `hub-registry` records this spoke on the remote hub. A paired successful run ends
  `result.status: "ready"`; a blocked or failed run ends `"blocked"` or `"failed"`.

The default profile ID is the basename of `--local-root` for `init` or `--remote-root`
for `connect`, sanitized to `[A-Za-z0-9._-]` (other characters become `-`, capped at
64 characters, required to start alphanumeric, with fallback `devbox`). A local hub
(`hub-is-local`) is refused before any bootstrap step with an error envelope code
`operation_conflict` and exit `6`. A remote root that is itself a spoke root
(`hub-root-is-a-spoke`) is refused in the `remote` step for both `init` and `connect`,
producing `result.status: "failed"` and exit `1`.

`db mutagen setup` registers the spoke only when a profile is selected and
`--no-remote` is not passed. `db mutagen logs --lines <n>` accepts a positive integer
(default `80`; minimum `1`; `0` is rejected with usage exit `2`).

For non-JSON output, step progress is written to stderr and the final rendered result to
stdout. With `--json`, only the final standard envelope is written to stdout.

### Verify

```sh
db mutagen status
db status
db shell
```

For the literal agent runbook, defaults, fingerprints, JSON acceptance checks, multi-machine
rules, and recovery, read [`docs/AGENT-SETUP.md`](docs/AGENT-SETUP.md). The longer operator
reference is [`docs/QUICKSTART.md`](docs/QUICKSTART.md).

## Quick start

Use [`docs/QUICKSTART.md`](docs/QUICKSTART.md) for the complete workflow and
[`docs/AGENT-SETUP.md`](docs/AGENT-SETUP.md) when an agent must set up a Mac or Linux
spoke against an Ubuntu hub without guessing. Those guides cover profiles, safe two-way
sync, shells, jobs, ports, state, recovery, and cleanup.

## Development

Node 24, pnpm 10.24.0. No Docker anywhere.

```sh
pnpm install --frozen-lockfile
pnpm ci          # typecheck + tests + lint + ratchet + requirement matrix
pnpm bundle      # dist/cli/index.mjs (esbuild fallback artifact)
pnpm build:sea   # native executable for the current platform
```
