# devbox-phi-status

phi extension: paints phi's working / needs-input / idle titles inside a devbox tmux shell,
so the Forca tab attached with `db shell` shows the same status dot, done bell and native
notifications as a local phi pane.

## Why

Forca reads agent status from terminal titles only. devbox ≥ 0.6.9 forwards the tmux pane
title to the attached terminal (`set-titles on`, `#{pane_title}`, sent as OSC 0), but phi
itself only titles the pane `phi - <cwd>`, which carries no state. The state titles come from
Forca's managed extension (`~/.pi/agent/extensions/orca-titlebar-spinner.ts`), which returns
early without `ORCA_PANE_KEY`, and that is never set inside devbox tmux.

This file is that extension: Forca commit `8766bf4406`,
`src/main/pi/titlebar-extension-source.ts` rendered for `pi` exactly as
`titlebar-extension-service.ts` writes it. Only the activation differs:

| | Pane key | Outside |
|---|---|---|
| Forca's copy | `ORCA_PANE_KEY` | inert |
| this copy | `ORCA_PANE_KEY`, else `devbox:<socket>:<TMUX_PANE>` when `TMUX` names a `devbox-…` private server | inert |

Both register in the same `Symbol.for('orca.pi.titlebar.owners')` registry and use the same
`ORCA_PI_TITLE_MARKER_OWNED` logic, so in a Forca pane where both load, the later one retires
the earlier and exactly one painter runs.

## Titles

| State | Title |
|---|---|
| working | `⠋ π - [<session> - ]<cwd>` (braille frame every 80 ms) |
| needs input | `π ! [<session> - ]<cwd>` |
| idle / done | `π - [<session> - ]<cwd>` |
| phi quit (devbox pane only, marker owner) | the short hostname, tmux's default pane title, which Forca reads as no agent; painted at process exit (after phi's own `phi - <cwd>` repaint), and on an external SIGINT before re-raising it |

Needs-input fires on phi's `ui_prompt_start` / `ui_prompt_end` events (upstream pi
`ccfe79ed2`, #8355), which phi has since `0.83.0-exo.70`; older phi shows working and done
but not needs-input.

It writes nothing but titles (`ctx.ui.setTitle`), never throws, and touches no hooks, files
or network.

## Install

On the devbox (and on any Mac that runs `db shell` against itself):

```sh
mkdir -p ~/.pi/agent/extensions
cp devbox-phi-status.ts ~/.pi/agent/extensions/devbox-phi-status.ts
```

Or ship it as a phi hub bundle item `extensions/devbox-phi-status.ts`. Already-running phi
sessions pick it up on `/reload` or their next start. One-off test: `phi -e ./devbox-phi-status.ts`.

## Develop

Source of truth: `Exowatt-Labs/devbox` → `integrations/phi/devbox-phi-status/`.

```sh
node --test test/                 # Node >= 22.18
```

`test/fixtures/orca-titlebar-spinner.8766bf4406.ts` is Forca's render, verbatim. The drift
test fails if the extension body differs from it by anything but the activation and the devbox quit reset. When Forca's
painter changes, re-render it, replace the fixture, and copy the body again.
