# Devbox

Resilient roaming dev workspaces: pair a local workspace with a remote Linux
host, keep it bidirectionally synced (Mutagen v0.18.1, two-way-safe), run
consistent detached jobs under `systemd --user`, and forward ports — all over
plain OpenSSH. Devbox is a standalone product with its own CLI and runtime.

## Install

```sh
curl -fsSL https://github.com/Exowatt-Labs/devbox/releases/latest/download/devbox-install.sh | sh
```

Or download a target archive (`devbox-darwin-arm64.tar.gz`,
`devbox-darwin-x64.tar.gz`, `devbox-linux-x64.tar.gz`) and verify against
`SHA256SUMS`.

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
devbox run -- /bin/sh -c 'echo hello'
devbox jobs log --job-id <job-id>
devbox ports open --remote-port 8080
```

Use `--profile <id>` when selecting a different profile on a multi-profile machine;
`DEVBOX_PROFILE` and `devbox profile use <id>` also set the default. For local-authoritative
credentials, set once with `devbox profile env-file set ~/.pi/agent/phi.env`; values are
streamed ephemerally to VM tmpfs for shells and jobs.

Docs: [`docs/devbox.md`](docs/devbox.md) (operator guide),
[`docs/devbox-recovery.md`](docs/devbox-recovery.md) (recovery),
[`docs/embedding.md`](docs/embedding.md) (embedding contract), [`docs/INTEROP.md`](docs/INTEROP.md) (Forca interop contract), and
[`docs/RELEASE.md`](docs/RELEASE.md) (release/runbook).

## Development

Node 24, pnpm 10.24.0 (corepack). No Docker anywhere.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm ci          # typecheck + tests + lint + ratchet + requirement matrix
corepack pnpm bundle      # dist/cli/index.mjs (esbuild fallback artifact)
corepack pnpm build:sea   # native executable for the current platform
```
