# transfer-to-devbox

phi extension: `/transfer-to-devbox [device]` hands the current phi session to your devbox
and closes it here.

```
/transfer-to-devbox            # db's default device
/transfer-to-devbox macmini    # another `db device` alias
```

## What it does

1. **Preflight**: TUI mode, agent idle, transcript saved, running in a Forca pane, `db` ≥ 0.6.8.
2. **Sync**: `db sync --device <d> --wake --plain` (workspace, phi transcripts, credentials, images).
3. **Verify**: one ssh probe checks the devbox copy of this transcript is byte-identical
   (size + sha256), finds the working directory there (same absolute path, else the same
   `$HOME`-relative path) and checks that the launcher resolves. A devbox copy that is behind
   triggers one more sync; one that is ahead or diverged aborts (never overwrites).
4. **Split**: splits this Forca pane down (Cmd+Shift+D) and types
   `db shell new <session-name> --device <d> --cwd <dir> --run "opus --session <id>"`.
   The shell name is the phi session name, lowercased, spaces → `-` (deduped against
   `db shell ls`; `phi-<id tail>` when the session is unnamed).
5. **Confirm**: polls `db shell ls` until that devbox shell runs phi (two sightings).
6. **Hand off**: exits this phi; a detached helper closes this pane once the process is gone,
   leaving the devbox pane.

Nothing is closed until the devbox phi is confirmed. Esc during the transfer cancels; after the
split it rolls back (closes the split, `db shell rm <name>`). If phi is not confirmed within
150 s you choose: close here anyway, or keep the session here and roll back.

## Gating and settings

- Registered only when `PI_TUI_MODE=1` and active only in the interactive TUI.
- `PHI_TRANSFER_LAUNCHER` — command typed on the devbox (default `opus`, the alias for
  `phi --model anthropic/opus`; falls back to `phi` when the alias does not resolve there).
- `PHI_TRANSFER_DEVICE` — default device when no argument is given.

## Requirements

- Devbox CLI `db` ≥ 0.6.8 (`db shell new --run`), a paired device, and the phi transcript lane
  (the `phi-sessions` sync profile) so transcripts reach the devbox.
- Forca (`forca` CLI, `ORCA_TERMINAL_HANDLE` in the pane).
- ssh to the device without a prompt (`BatchMode=yes`, the same `user@host` `db device` lists).

## Install / uninstall (phi hub)

```
/hub install farce/transfer-to-devbox
/hub remove farce/transfer-to-devbox
```

## Develop

Source of truth: `Exowatt-Labs/devbox` → `integrations/phi/transfer-to-devbox/`.

```sh
node --test test/                 # pure helpers (Node >= 22.18)
```

Publish: copy the folder to `~/.pi/agent/extensions/transfer-to-devbox`, publish with phi hub
(`/hub push`, item `extensions/transfer-to-devbox`), then delete that local copy so only the
hub bundle loads.
