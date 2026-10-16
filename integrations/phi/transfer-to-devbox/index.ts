/**
 * /transfer-to-devbox — hand this phi session to the devbox and close it here.
 *
 *   1. `db sync --device <d> --wake` (workspace + phi transcripts), then verify over ssh that
 *      the devbox copy of this transcript is byte-identical (sha256). Re-syncs once if behind;
 *      refuses if the devbox copy is ahead or diverged.
 *   2. Splits this Forca pane down (Cmd+Shift+D) running
 *      `db shell new <session-name> --cwd <cwd> --run "opus --session <id>"`.
 *   3. Waits until that devbox shell is running phi, then exits this phi and closes this pane.
 *
 * Nothing destructive happens before the devbox phi is confirmed; Esc cancels and rolls back
 * (closes the split, removes the new devbox shell). Only registered when PI_TUI_MODE=1.
 *
 * Env: PHI_TRANSFER_LAUNCHER (default "opus"; falls back to "phi" when the alias is missing),
 *      PHI_TRANSFER_DEVICE (default: db's default device; `/transfer-to-devbox <device>` wins).
 */
import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent'
import { DynamicBorder } from '@earendil-works/pi-coding-agent'
import { CancellableLoader, Container, Spacer, Text } from '@earendil-works/pi-tui'
import { buildPaneCloserScript } from './lib.ts'
import { CONFIRM_TIMEOUT_MS, Cancelled, DEFAULT_LAUNCHER, rollback, transfer, type Outcome, type Progress } from './transfer.ts'

let busy = false

export default function transferToDevbox(pi: ExtensionAPI): void {
  if (process.env.PI_TUI_MODE !== '1') {return}

  pi.registerCommand('transfer-to-devbox', {
    description: 'Hand this session to the devbox (db sync, Forca split running db shell + opus --session), then close it here',
    handler: async (args, ctx) => {
      if (ctx.mode !== 'tui' || !ctx.hasUI) {
        ctx.ui.notify('/transfer-to-devbox needs the interactive TUI.', 'error')
        return
      }
      if (busy) {
        ctx.ui.notify('A transfer is already running.', 'warning')
        return
      }
      if (!ctx.isIdle() || ctx.hasPendingMessages()) {
        ctx.ui.notify('Wait for the current turn to finish (or press Esc) before transferring.', 'warning')
        return
      }
      busy = true
      try {
        await transferCommand(pi, args.trim(), ctx)
      } finally {
        busy = false
      }
    }
  })
}

async function transferCommand(pi: ExtensionAPI, args: string, ctx: ExtensionCommandContext): Promise<void> {
  const sessionFile = ctx.sessionManager.getSessionFile()
  const sessionId = ctx.sessionManager.getSessionId()
  if (sessionFile === undefined || !isFile(sessionFile)) {
    ctx.ui.notify('This session has no saved transcript yet (nothing to transfer). Send a message first, or start phi on the devbox.', 'warning')
    return
  }
  const requestedDevice = args.length > 0 ? args.split(/\s+/u)[0] : process.env.PHI_TRANSFER_DEVICE
  const launcher = (process.env.PHI_TRANSFER_LAUNCHER ?? DEFAULT_LAUNCHER).trim() || DEFAULT_LAUNCHER
  const sessionName = pi.getSessionName()

  const outcome = await ctx.ui.custom<Outcome>((tui, theme, _kb, done) => {
    const log: string[] = []
    const title = new Text(theme.fg('accent', theme.bold('Transfer to devbox')), 1, 0)
    const logText = new Text('', 1, 0)
    const loader = new CancellableLoader(tui, (s) => theme.fg('accent', s), (s) => theme.fg('muted', s), 'Starting…')
    const container = new (class extends Container {
      handleInput(data: string): void {
        loader.handleInput(data)
      }
      dispose(): void {
        loader.dispose()
      }
    })()
    container.addChild(new DynamicBorder((s: string) => theme.fg('border', s)))
    container.addChild(title)
    container.addChild(logText)
    container.addChild(loader)
    container.addChild(new Text(theme.fg('dim', 'esc cancel'), 1, 0))
    container.addChild(new Spacer(1))
    container.addChild(new DynamicBorder((s: string) => theme.fg('border', s)))

    const progress: Progress = {
      signal: loader.signal,
      step(message) {
        loader.setMessage(message)
        tui.requestRender()
      },
      done(message) {
        log.push(`${theme.fg('success', '✓')} ${message}`)
        logText.setText(log.join('\n'))
        tui.requestRender()
      }
    }

    void transfer({ sessionFile, sessionId, sessionName, cwd: ctx.cwd, launcher, requestedDevice }, progress)
      .then(done)
      .catch((error: unknown) => {
        done(error instanceof Cancelled ? { kind: 'cancelled' } : { kind: 'failed', message: errorMessage(error) })
      })
    return container
  })

  switch (outcome.kind) {
    case 'cancelled':
      ctx.ui.notify('Transfer cancelled; this session stays here.', 'info')
      return
    case 'failed':
      ctx.ui.notify(`Transfer failed; this session stays here. ${outcome.message}`, 'error')
      return
    case 'unconfirmed': {
      const close = await ctx.ui.confirm(
        'Devbox phi not confirmed',
        `The devbox shell "${outcome.name}" did not show phi running within ${Math.round(CONFIRM_TIMEOUT_MS / 1000)} s. ` +
          'Close this local session anyway? (No = keep it here and remove the devbox shell.)'
      )
      if (close) {
        handOff(ctx, outcome.forca, `Closed locally; check the devbox shell "${outcome.name}".`)
      } else {
        await rollback(outcome.forca, outcome.split, outcome.db, outcome.name, outcome.device.device)
        ctx.ui.notify('Kept the session here; removed the devbox shell and its pane.', 'info')
      }
      return
    }
    case 'handoff':
      handOff(ctx, outcome.forca, `Session is now on ${outcome.device} in devbox shell "${outcome.name}". Closing this pane.${outcome.note === undefined ? '' : ` ${outcome.note}`}`)
      break
  }
}

/** Exit this phi; a detached helper closes the Forca pane once the process is gone. */
function handOff(ctx: ExtensionCommandContext, forca: string, message: string): void {
  ctx.ui.notify(message, 'info')
  const terminal = process.env.ORCA_TERMINAL_HANDLE
  if (terminal !== undefined && terminal.length > 0) {
    try {
      const closer = spawn('/bin/sh', ['-c', buildPaneCloserScript({ pid: process.pid, forca, terminal, maxWaitSeconds: 20 })], {
        detached: true,
        stdio: 'ignore'
      })
      closer.unref()
    } catch {
      // The pane just stays open at a shell prompt; nothing is lost.
    }
  }
  ctx.shutdown()
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
