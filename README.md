# Devbox

Resilient roaming dev workspaces: pair a local workspace with a remote Linux
host, keep it bidirectionally synced (Mutagen v0.18.1, two-way-safe), run
consistent detached jobs under `systemd --user`, and forward ports — all over
plain OpenSSH. Extracted from forca (PR #38 lineage) into a standalone
product; it **interops** with forca but does not depend on it.

## Install

```sh
curl -fsSL https://github.com/Exowatt-Labs/devbox/releases/latest/download/devbox-install.sh | sh
```

Or download a target archive (`devbox-darwin-arm64.tar.gz`,
`devbox-darwin-x64.tar.gz`, `devbox-linux-x64.tar.gz`) and verify against
`SHA256SUMS`.

## Quick start

```sh
export ORCA_FEATURE_DEVBOX_PROFILES=1   # hard gate, off by default
devbox profile create --profile my-box --host <ssh-host> --user <user> \
  --local-root ~/src/project --remote-root /home/<user>/project
devbox preflight --profile my-box
devbox pair --profile my-box
devbox status --profile my-box
devbox run --profile my-box --id build-1 --cwd /home/<user>/project --consistent -- pnpm build
devbox ports open --profile my-box --remote-port 8080
devbox disable --profile my-box
```

Docs: `docs/devbox.md` (operator guide), `docs/devbox-recovery.md`
(recovery), `docs/INTEROP.md` (forca interop contract), `docs/RELEASE.md`
(release/runbook).

## Development

Node 24, pnpm 10.24.0 (corepack). No Docker anywhere.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm ci          # typecheck + tests + lint + ratchet + requirement matrix
corepack pnpm bundle      # dist/cli/index.mjs (esbuild fallback artifact)
corepack pnpm build:sea   # native executable for the current platform
```
