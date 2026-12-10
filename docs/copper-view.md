# Copper on a devbox (copper-view)

Agents on a devbox can drive a **real, signed-in Copper browser** through the
`copper` MCP server. Copper is not Mac-only: the Linux `.deb`
([copper-browser/copper-linux](https://github.com/copper-browser/copper-linux))
runs in a persistent X session that you can watch, and sign in through, over
VNC from your Mac. It is not headless and not a remote session into the Mac;
it is its own Copper with its own profile.

The setup is one idempotent script, [`integrations/copper-view/setup.sh`](../integrations/copper-view/setup.sh).
This page explains what it builds and what only the human can do.

## Is it already set up here?

```sh
systemctl --user is-active copper-view.target          # active
DISPLAY=:20 XAUTHORITY=~/.config/copper-view/Xauthority copper health
```

`copper health` should print `running: true (port 4123)`. If both pass, add the
MCP entry (below) if it is missing and use it. If they fail, run the script.

## Set it up (agent can do all of this)

Prerequisites: Ubuntu 24.04+ / Debian 13+ (WebKitGTK 6.0 in apt), passwordless
`sudo` or a human to type the sudo password, and Tailscale up on the box.

```sh
sh integrations/copper-view/setup.sh
# or, from anywhere:
# (setup.sh needs connect.py, connect.html and connect.js beside it)
d=$(mktemp -d) && (
  for f in setup.sh connect.py connect.html connect.js; do
    gh api -H 'Accept: application/vnd.github.raw+json' "repos/Exowatt-Labs/devbox/contents/integrations/copper-view/$f" > "$d/$f" &&
      test -s "$d/$f" || exit 1
  done
  sh "$d/setup.sh"
)
```

It:

1. Installs Copper with the upstream one-liner
   (`curl -fsSL https://github.com/copper-browser/copper-linux/releases/latest/download/install.sh | sh`;
   pulls WebKitGTK 6, GTK 4 and an AppArmor userns profile), then
   `tigervnc-standalone-server tigervnc-tools openbox x11-xserver-utils x11-utils wmctrl xauth gnome-keyring novnc websockify python3-cryptography jq`.
   Runs `sudo loginctl enable-linger $USER` so the session outlives logins.
2. Generates, once, a VNC password (`~/.config/copper-view/vncpasswd.txt`, 8
   characters, plus its obfuscated `vncpasswd`) and a keyring password
   (`keyring-pass`). All `chmod 600`, never printed. If a login keyring already
   exists, it stops and asks for that keyring's password in `keyring-pass`
   instead of generating one that could not unlock it.
3. Writes five systemd **user** units under `copper-view.target` (enabled
   under `default.target`, all `Restart=always`):

    | unit | runs |
    |---|---|
    | `copper-view-xvnc` | `Xvnc :20 -geometry 1920x1200 -rfbport 5900 -interface <tailnet IP> -SecurityTypes VncAuth …`. Waits for the tailnet address first (the user manager can't order after `tailscaled`). A fresh MIT cookie per start in `~/.config/copper-view/Xauthority`; exports `DISPLAY`/`XAUTHORITY`/`GDK_BACKEND` to the user manager and the D-Bus activation env. |
    | `copper-view-novnc` | `python3 ~/.local/share/copper-view/connect.py <tailnet IP>:6080 --web /usr/share/novnc --unix-target ~/.config/copper-view/rfb.sock --origins "<origins>" ...` (copied from `integrations/copper-view/`: websockify plus one-click Connect); waits for the tailnet IP and serves the browser viewer there only. Talks to Xvnc over a mode-600 unix socket (Xvnc `-rfbunixpath`), so each viewer isn't one shared source IP to Xvnc's failed-password blacklist. Accepts WebSockets only from its own page under the box's tailnet IP, MagicDNS short name and full name (other web pages get 403). Without a Connect ticket, the same VNC password as port 5900; with one, it logs the viewer in itself (see [One-click Connect](#one-click-connect-devboxes-app)). |
    | `copper-view-keyring` | `gnome-keyring-daemon --replace --foreground --components=secrets --unlock`, `Type=dbus`, stdin = `keyring-pass`, so the Secret Service is unlocked with no login. |
    | `copper-view-wm` | openbox with an `rc.xml` that has no global keybindings. The wm and Copper `Want` (not `Require`) Xvnc and wait for its socket, so a slow tailnet at boot can't leave them failed. |
    | `copper-view-copper` | `/usr/bin/copper` on `:20`, `GDK_BACKEND=x11`, **no `COPPER_WORLD`** (the real default profile), then `wmctrl` maximizes it. |

4. Sets `enabled: true` and `jev: true` in `~/.local/share/copper/agent.json`
   (the same switches as Settings › Agents › "Let agents drive this window"
   and Jev mode), so the human does not have to.
5. Points phi's `copper` MCP entry in `~/.pi/agent/mcp.json` at stdio (other
   servers untouched; `toolMode`/`eagerTools` kept; a backup is written), and
   adds a user-scope `copper` MCP to Claude Code if `claude` is installed.
   `COPPER_VIEW_SKIP_MCP=1` skips phi's file.
6. Refuses to run while a Copper started outside the unit is open (it would
   share the profile). Restarts `copper-view.target` and checks `copper health` and that VNC and noVNC listen on the tailnet IP only.

The phi entry it writes:

```json
"copper": {
  "type": "stdio",
  "command": "/usr/bin/copper",
  "args": ["--mcp-stdio"],
  "env": {"DISPLAY": ":20", "XAUTHORITY": "/home/<you>/.config/copper-view/Xauthority", "GDK_BACKEND": "x11",
          "XDG_DATA_HOME": "/home/<you>/.local/share"}
}
```

A Mac-copied `mcp.json` usually has an `http` `copper` entry with the Mac's
loopback token; that token is wrong on the box, which is why the script
rewrites the entry to stdio (no token needed: `--mcp-stdio` pipes to the
running window).

## One-click Connect (devboxes app)

On a box from https://devboxes.apps.exowatt.com, **My devbox → Shared screen →
Connect in browser** opens this viewer already logged in; **Open in Screen
Sharing** opens `vnc://<tailnet IP>:5900`. The box reports its tailnet IP to
the app itself (idle agent tag `devbox:tailnet`), so nothing is pasted.

How it stays tailnet-only and password-free:

- The app (SSO, owner only) signs a short-lived (2 min), single-use token for
  that box with its Ed25519 key and opens `http://<tailnet IP>:6080/connect#t=<token>`.
  The token rides in the URL fragment, which the browser never sends, and the
  page removes it from the address bar.
- `connect.py` checks it against the app's public key (pinned in
  `~/.config/copper-view/app-key.pub`, fetched from
  `https://devboxes.apps.exowatt.com/cli/screen-key` at setup and again when a
  token fails to verify), the box's id (instance tag `devbox:id`, read through
  IMDS; the hostname on a non-devboxes box), the expiry and the nonce, then
  gives the page a session ticket (12 h, kept in memory and the tab's
  `sessionStorage`).
- A WebSocket with a ticket gets security type None from the proxy, which
  answers Xvnc's VncAuth itself from `vncpasswd.txt`. The app never sees,
  stores or proxies the password, and nobody types it.
- The toolbar's **Copy VNC password** (ticket + same Origin) is for macOS Screen
  Sharing, which asks once; tick "Remember this password in my keychain".
- Still plain HTTP over WireGuard, bound to the tailnet IP; the Origin allowlist
  applies to every WebSocket and POST. `COPPER_VIEW_APP= sh setup.sh` turns
  Connect off (password prompt only): it removes the pinned key and starts the
  viewer with `--no-connect`, which refuses every token.
- Consumed token nonces are kept in `~/.config/copper-view/connect-used.json`
  until they expire, so a token stays single use across viewer restarts.

## One-time steps only the human can do

1. **Open the window.** On a devboxes box: My devbox → Shared screen →
   **Connect in browser** (above). Otherwise, on the Mac, either use `open vnc://<box tailnet IP>:5900`
   (macOS Screen Sharing), or open
   `http://<box tailnet IP>:6080/vnc.html?autoconnect=1&resize=scale&reconnect=1`
   in a browser and enter the VNC password when prompted. Password:
   `ssh <box> 'cat ~/.config/copper-view/vncpasswd.txt'` (quoted, so `~` is the box's home).
   Copy and paste work both ways.
2. **Pair Copper Cloud** (sync, and the Jev/router model keys). On the Mac's
   Copper: Settings › Cloud › Pair another device › Make a code (one use, 10
   minutes). In the VNC window: Settings › Cloud → enter it.
   (Over ssh instead: stop the unit, `copper cloud pair "<code or link>"`,
   start it again; see copper-linux `docs/headless.md`.)
3. **Check** Settings › Agents shows "Let agents drive this window" and Jev
   mode on (the script set them).
4. **Sign in by hand** to Google SSO and any other sites agents need. The
   cookies stay in the box's own profile, so each site needs this once per
   box (and again when the site's session expires), not once per agent. A
   sign-in on the Mac never carries over (see
   [What Copper Cloud syncs](#what-copper-cloud-syncs-and-what-it-never-does)).
5. **Optional: a vault agents can fill from**, so expired sessions don't wait
   for you ([Passwords and agents](#passwords-and-agents)).

## Gotchas

- **Bind VNC and noVNC to the tailnet IP only, never `0.0.0.0`.** Port
  6080 is plain HTTP over Tailscale (WireGuard). It is reachable from the box
  owner's tailnet and by anyone the box is shared with through Tailscale machine
  sharing (the password still applies), and it rejects WebSockets whose `Origin` isn't its own page (re-run
  `setup.sh` after renaming the box in Tailscale, so the new name is allowed); noVNC uses the same VncAuth password as port 5900. macOS Screen
  Sharing speaks only classic VncAuth, where just the first 8 password
  characters count.
- **Export `DISPLAY`/`XAUTHORITY` to the user manager and D-Bus activation
  env**, or `xdg-desktop-portal-gtk` stalls Copper's first window for ~50 s.
- **The keyring must be running and unlocked** (saved passwords live there).
- **Never start a second Copper without `COPPER_WORLD=<name>`**; it would
  share (and fight over) the real profile. The CLI (`copper tabs`, `copper
  health`) is fine: it talks to the running window.
- Don't run `copper <word>` for a subcommand that doesn't exist: an unknown
  argument is treated as an address and opens a search tab.
- **No WebAuthn in WebKitGTK**: do passkey steps (e.g. AWS SSO device
  approval) in the Mac's browser.
- **Clicks do nothing but hover works?** The openbox rc has a bare-Left
  `Frame` mousebind (setups before 2026-11-16). Frame bindings swallow the
  click instead of replaying it to the window; only `Client` may bind bare
  Left. Re-run `setup.sh` (or delete the `Frame` context from
  `~/.config/copper-view/openbox-rc.xml` and
  `systemctl --user restart copper-view-wm`). Agent clicks still work, since
  they go through WebKit, not X input.
- **Viewer says "Failed to connect to server" but 6080 answers?** Xvnc's
  failed-auth blacklist. All browser viewers share the one unix socket, and
  Xvnc counts every connection that doesn't finish auth (a closed password
  prompt) as a strike; `journalctl --user -u copper-view-xvnc` shows
  `Connections: blacklisted: …/rfb.sock`. The unit raises the limits
  (`-BlacklistThreshold 20 -BlacklistTimeout 2`; setups before 2026-11-21 use
  Xvnc's 5 / 10 s): re-run `setup.sh`, or wait a few seconds and log in once,
  since a successful login clears the strikes.
- **GTK4 on X11 ignores openbox maximize**; the unit's `wmctrl` post-step fixes it.
- `libEGL warning: DRI3 error` and ALSA errors in the journal are harmless
  (no GPU, no sound card).
- **Upgrade:** re-run the upstream one-liner, then
  `systemctl --user restart copper-view-copper`. Re-running `setup.sh` is safe
  and keeps the existing passwords.
- Fully headless (no display, FluxBots style) is a different recipe:
  copper-linux `docs/headless.md`.

## Passwords and agents

Copper on Linux keeps passwords in the Secret Service (the unlocked
gnome-keyring above) and can also fill from **Bitwarden** and **1Password**
through their CLIs, and from a paired **BotPass** server. Agents fill with
`browser_sign_in` / `browser_autofill`, which never return the secret; nothing
is shared until you allow it in Settings › Passwords › Agent access (items in a
Bitwarden folder or 1Password vault named `Agents` are shared automatically).
See copper-linux `docs/agents.md`.

**Bitwarden on the box.** Settings › Passwords › Bitwarden says "Install the
Bitwarden CLI (bw)" until `bw` is found. There is no `bw` snap for arm64
(devboxes are arm64), so install the npm build into `~/.local`, which Copper
searches even when it is not on the unit's `PATH`:

```sh
npm install -g --prefix ~/.local @bitwarden/cli   # ~/.local/bin/bw
systemctl --user restart copper-view-copper
```

The card then shows the sign-in form (server, email, master password, or
"Use a personal API key instead"). The human signs in there over VNC; the
master password never goes through an agent or a shell. Copper keeps its own
`bw` state in `~/.local/share/copper/bitwarden/`, separate from
`~/.config/Bitwarden CLI`. Put the logins agents need in a folder named
`Agents` (shared automatically) or share items in Agent access.

**1Password on the box.** "Unlock with the 1Password app" cannot work: it
needs the 1Password desktop app on the same machine, and there is none on a
devbox, so `op` falls back to prompting on a terminal and Copper shows
"inappropriate ioctl for device". The two paths that need no TTY are on the
same card: **Add a 1Password account** (sign-in address, email, Secret Key
and password, passed to `op` on stdin) or a **service account token**
(`ops_…`; have a 1Password admin grant it only `read_items` on the vaults
Copper needs). Copper keeps either in 0600 files under `~/.local/share/copper/1password/`.

**Saved keyring logins** (Settings › Passwords › Saved passwords, or saved
when you sign in by hand) fill for agents too, once Agent access shares them.

Agent fill gotchas:

- `browser_sign_in` uses a login saved for the page's exact origin (scheme,
  host, port). A keyring item saved as a bare host means `https://` on 443.
- On Google's email-first page (`accounts.google.com/…/identifier`) the Linux
  build answers "sign-in fields not found" (0.6.2, 2026-12-10): type the
  email, then call `browser_sign_in` on the password step. Google's 2-step
  prompt still needs a person (or a TOTP seed in the vault item) and passkey
  prompts always do (no WebAuthn).
- Sites behind Google SSO (claude.ai with Google, Zip) need only the Google
  session; keep it alive rather than saving a password per
  site.

## What Copper Cloud syncs, and what it never does

Copper Cloud syncs spaces and kept (pinned and Saved) tabs, a short settings
allowlist, bookmarks, history, the Personal canvas, and a read-only list of
each device's open tabs. Check a machine with `copper cloud status` (box) or
Settings › Cloud (Mac): both should show the same account with sync on.

It **never** syncs cookies, site data, passwords, passkeys, Bitwarden or
1Password connections, `agent.json` or extensions (copper-linux
`docs/cloud.md` › What syncs). A profile travels only as a name. So a site
signed in on the Mac is signed out on the box, and the same tab list on both
machines is not a sign that sessions are shared. Nothing is misconfigured
when that happens; it is the design.

What carries sign-ins across machines is a vault both Coppers read (the same
Bitwarden or 1Password account connected on each, with the `Agents` folder
or vault), plus a one-time sign-in by hand on each box for sites that only
accept SSO or passkeys. That is also how Felipe's devbox, the model for this
setup, works (his setup notes, 2026-11-11: "Sign in by hand to Google SSO and the
other sites you need. The sessions persist"). The Mac-only Flow import (Arc,
Chrome) can move cookies into a Mac's Copper, but it has no Linux or
cross-device equivalent.

## Troubleshooting

```sh
systemctl --user status copper-view.target 'copper-view-*'
journalctl --user -u copper-view-copper -n 50
ss -ltnp | grep -E ':(5900|6080)([[:space:]]|$)'  # both must show <tailnet IP> only
```

`copper health` says "isn't running (or Settings › Agents is off)": check
`enabled` in `~/.local/share/copper/agent.json`, and that `DISPLAY`/`XAUTHORITY`
match the session (`:20`, `~/.config/copper-view/Xauthority`).
