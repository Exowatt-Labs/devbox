# Forca interop contract

Devbox is the authoritative standalone implementation of profiles, state, sync,
generations, jobs, recovery, and the `devbox` CLI. Forca is the control-plane
integration for SSH authority, terminals, ports, browser access, and the desktop
surface. Forca is removing its vendored Devbox copy; new behavior must not be added to
that copy or treated as a second state owner.

## Feature and relay capability

`ORCA_FEATURE_DEVBOX_PROFILES` remains the hard feature gate. It is off unless the
operator explicitly enables it. Forca's relay environment allowlist preserves the
exact key `ORCA_DEVBOX_BRIDGE_CAPABILITY`, exposed by Devbox only for an approved,
scoped bridge operation. The value is a capability, not a general-purpose shell or
credential channel. Forca must reject unscoped or expired capabilities before using
its relay/SSH authority.

The remote OAuth bridge is also a frozen private contract. The command name
`__forca_mcp_oauth` and the wire constants/types in
`src/shared/remote-mcp-oauth-contract.ts` must remain byte-for-byte compatible with
Forca's relay implementation. Do not rename the command, broaden its authorization,
or create a competing OAuth protocol in Devbox.

The shared environment policy in `src/shared/devbox-job-environment.ts` is the source
of truth for allowed Devbox job environment keys. Keep that allowlist aligned with the
Forca relay policy. Job commands must not inherit arbitrary local-control or secret
variables.

## State and paths

Devbox local state is rooted at `${DEVBOX_STATE_ROOT:-$HOME/.local/state/devbox}` and
uses these subdirectories:

- `profiles/` for profile records, journals, and durable profile state;
- `generations/` for isolated workspace generations and recovery checkpoints; and
- `mutagen/` for app-private Mutagen data.

The remote state root remains `$HOME/.local/state/forca-devbox/<profile>`. Preserve this
remote identity for jobs, witnesses, checkpoints, and recovery. Do not adopt the user's
unrelated global `~/.mutagen` namespace, and do not move remote state under a workspace
root.

## Binary discovery and ownership

Forca discovers the standalone `devbox` executable through `PATH`. The future Forca
settings key `devboxBinaryPath` may add an explicit executable override, but it is not
part of the current standalone install contract. Forca must not bundle a second Devbox
binary or silently fall back to its old vendored implementation. The private release
installer places `devbox` in `$HOME/.local/bin` by default; operators must ensure that
directory is visible to the Forca launch environment as well as their interactive shell.

Forca may retain thin adapters for its live SSH connection, terminal, port-forward, and
browser/OAuth capabilities. It must not write standalone profiles, journals, generation
roots, jobs, or Mutagen data as a competing owner. If the Devbox process is unavailable,
Forca reports the structured interop failure and does not construct an unsynchronized
second supervisor.

## Compatibility rules

- Keep profile IDs, remote paths, job IDs, operation keys, and safety/error semantics
  stable across standalone releases.
- Preserve the feature-off invariant: no Devbox binary lookup, state read, relay
  registration, SSH work, or job work occurs when the gate is disabled. `devbox --version`
  is the intentional gate-off exception.
- Keep all safety behavior from `docs/devbox.md` and `docs/devbox-recovery.md`: no
  silent conflict winner, no destructive `rsync --delete`, no unverified handoff, no
  global Mutagen adoption, and no copying of primary SSH private keys.
- Treat the standalone repository as authoritative while Forca removes its vendored
  copy. Changes to a shared wire contract require coordinated updates and contract
  evidence in both repositories.
