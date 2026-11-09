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
   db exits 0 when it skips a machine, so the device's own line (`aws  skipped: <reason>`) is
   read: a skipped device counts as unreachable (see *When the devbox does not answer*).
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

## When the devbox does not answer

1. A connection-level ssh failure of the probe (timeout, refused, reset, no route; not a
   refused key or a changed host key) is retried after 5 s and 10 s.
2. Still unreachable (or `db sync` skipped the device): for the AWS devboxes (`devbox`,
   `devbox-extra`) with a `devbox` CLI that has `doctor` (CLI 13+), it runs
   `devbox [--box extra] doctor --fix` (90 s cap, Esc stops it), shows its lines, and on
   exit 0 syncs and probes once more.
3. Still unreachable: `Can't reach the devbox (<check>): <detail>. Fix: <fix>` from doctor's
   first FAIL (else warn) line; without doctor, `The devbox did not answer (<reason>). Try:
   devbox update && devbox doctor`.

ssh errors are never shown raw: `Connection to UNKNOWN port 65535 timed out` reads
`ssh to devbox timed out before the box answered (through the devbox proxy)`, a changed host
key says `devbox reset-hostkey`, a refused key says `devbox key` then `devbox restart`, and
the proxy's last `devbox: …` line (a hint first) is appended.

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
node --test test/                 # Node >= 22.18; also part of the repo's `pnpm test`
```

`lib.ts` and `diagnose.ts` are pure (unit-tested), `reach.ts` runs sync + probe + doctor
(tested with fake `db`/`ssh`/`devbox` on PATH), `transfer.ts` is the flow, `index.ts` the TUI.

## Versions

- **v2** (Devbox 0.6.10): reads the device's `db sync` verdict, retries the ssh probe,
  runs `devbox doctor --fix` once, plain-language ssh errors.
- **v1** (Devbox 0.6.8): first release.

Publish: copy the folder to `~/.pi/agent/extensions/transfer-to-devbox`, publish with phi hub
(`/hub push`, item `extensions/transfer-to-devbox`), then delete that local copy so only the
hub bundle loads.
