# Ubuntu developer-box bootstrap

This guide prepares a fresh Ubuntu developer box for remote engineering work. The
box is an execution host: a Mac remains the control surface for P3 Code or
Devbox. It is not a target for copying a laptop wholesale.

This procedure supports Ubuntu 22.04 and 24.04 on amd64 and arm64 (aarch64). It is intentionally
idempotent in shape so that a future Ansible role or cloud-init implementation
can use the same inputs, boundaries, and acceptance checks.

## Ownership and security boundary

Before making host changes, establish a reviewed access path:

- Verify the SSH host-key fingerprint through an independent channel before
  trusting it.
- Use a named engineering account with passwordless `sudo` only where the
  organization has reviewed that access.
- Prefer direct Tailscale connectivity with ordinary OpenSSH over the tailnet.
  If a temporary jump host or firewall exception is required, restrict it to
  the target and SSH port, record its owner, and remove it only after direct
  connectivity and P3 reconnection work.
- Decide who owns the tailnet before enrollment. A developer-owned personal
  tailnet is the default for a personal execution box; do not assume a
  corporate tailnet or corporate tailnet administrator exists merely because
  the login uses a company email address.
- Keep credentials host-local. Do not copy a laptop's `~/.pi`, `~/.t3`, SSH
  keys, OAuth token caches, `.env` files, or 1Password material to the box.

Installing `tailscaled` is not enrollment. Both machines must authenticate to
and actively select the same intended tailnet. Account and tailnet names are
not interchangeable: verify `CurrentTailnet.Name`, the active account, and peer
visibility on both ends instead of inferring ownership from a DNS suffix.

## Baseline operating-system prerequisites

Run the following through the verified SSH path. Re-running the package step is
safe:

```sh
sudo apt-get update -qq
DEBIAN_FRONTEND=noninteractive sudo apt-get install -y -qq \
  build-essential ca-certificates curl gh jq tmux
```

The host needs a supported Node runtime for P3's remote service. Use a supported
Node 22 release (`>=22.16`) and verify the vendor checksum before installing it
system-wide. A bootstrap implementation must install `node`, `npm`, `npx`, and
`corepack` on the normal login-shell `PATH`; it must not depend on an interactive
version-manager initialization.

Verify the baseline without printing credentials:

```sh
command -v git && git --version
command -v gh && gh --version
command -v node && node --version
command -v npm && npm --version
command -v tmux && tmux -V
sudo -n true
systemctl --user is-system-running
```

The user manager must be usable across remote reconnects. Enable user linger
when the box owner has approved it:

```sh
sudo loginctl enable-linger "$USER"
loginctl show-user "$USER" -p Linger
```

## Personal Tailscale enrollment

Keep the verified jump path working throughout this procedure. Tailscale 1.102
can retain multiple account profiles, but only one tailnet is active on a host
at a time. Retained profiles are a rollback mechanism, not simultaneous
connectivity. Switching the control surface can remove tailnet-provided routes
or DNS and interrupt every tool that depends on internal names.

Before any control-surface profile change, capture and test its network
contract. On macOS, record the full resolver configuration rather than assuming
one visible internal domain is the only dependency:

```sh
tailscale switch --list
tailscale status --json
scutil --dns > tailscale-dns-preflight.txt
dscacheutil -q host -a name <each-critical-internal-host>
```

Write the cutover trigger, critical host checks, and exact rollback profile down
before switching. Stop for the operator to choose the cutover window. If the
resolver inventory has an unscoped or supplemental corporate DNS server but no
explicit domain list, treat all internal DNS as dependent; do not infer that
only the first failing zone is affected.

For a work Mac that must remain on its existing tailnet, prefer Tailscale
[machine sharing](https://tailscale.com/kb/1084/sharing/) instead of switching
the Mac:

1. Choose a personal identity that the developer controls independently and
   create its personal tailnet in the Tailscale admin console. Keep the Mac's
   work profile active.
2. From the still-working jump-host SSH session, run the following on Ubuntu and
   open the displayed URL in a trusted browser. Authenticate with the personal
   identity:

   ```sh
   sudo tailscale login --hostname <developer-box-name> --operator "$USER"
   ```

3. In the personal tailnet's **Machines** page, share only the developer-box
   machine with the identity active on the Mac. Treat the single-use share URL
   like a password.
4. Accept the share as the Mac's active identity without switching its local
   profile. A shared machine can be reached by that recipient across the
   tailnet boundary but cannot initiate connections back into the recipient's
   tailnet.
5. Discover the shared machine's recipient-side name or address and validate
   routing plus ordinary OpenSSH while explicitly bypassing old SSH proxy and
   multiplexing state:

   ```sh
   tailscale ping --until-direct <shared-name-or-100.x-address>
   ssh -o ProxyCommand=none -o ProxyJump=none -o ControlMaster=no \
     -o ConnectTimeout=10 \
     <developer-box-user>@<shared-name-or-100.x-address> \
     'hostname; id; exit'
   ```

Ordinary OpenSSH over a Tailscale address does not require `tailscale up --ssh`.
The `--ssh` flag enables Tailscale's policy-controlled SSH server, which is a
separate access mode and should be enabled only deliberately.

After a fresh direct SSH connection works, point P3 at a direct-connection SSH
alias and prove a thread reconnect. Only then remove the jump-only firewall
suppression and retire the jump alias, or retain it under a clearly named
recovery alias. If personal enrollment or sharing fails, keep the Mac unchanged
and use the jump path to run `tailscale switch <old-profile-id>` on the box. Do
not `tailscale logout` unless the old node key should be expired.

## Phi on the execution host

P3 remote threads run Phi on the execution host, so install the internal
Exowatt build there instead of an upstream npm package:

```sh
curl -fsSL https://forca.apps.exowatt.com/downloads/phi-install.sh | sh
sh -lc 'command -v phi && phi --version'
```

The installer places `phi` and `pi` under `~/.local/bin`. Ensure that location
is available to a noninteractive login shell; P3's remote launcher must be able
to find it without an interactive terminal.

Configure the host's Phi state independently:

- Install only the required hub bundles.
- Use the host's own `~/.pi/agent/` state and its own `~/.mcp-auth/` OAuth
  cache.
- Materialize any secret environment file locally on the host with mode `0600`.
- Source that environment from the login-shell profile before Phi starts.
- Authenticate GitHub and Phi gateway access on the host as the intended user.

Do not write a personal gateway key, Slack user token, or an existing OAuth
cache into a tracked file or a shared automation variable.

## P3 Code remote environment

P3 desktop is the control surface. Once plain SSH works from the Mac, add the
host in **Settings → Connections → Remote Environments → Add environment →
SSH** using the verified SSH alias.

P3 uploads and manages its compatible remote service under `~/.t3/`. Do not
pre-copy the Mac's P3 server files or SQLite state. Validate the integration
with a disposable remote project and a short Phi thread before adding real
repositories. Reboot the box once and verify that the remote environment and
thread state reconnect normally.

### T3's headless browser (`html_preview`, previews)

On Ubuntu 23.10 and later, `kernel.apparmor_restrict_unprivileged_userns=1`
blocks the sandbox of the headless Chrome that P3's server downloads under
`~/.t3/tools/chrome-headless-shell/`. Every thread's `html_preview` then fails
with "This host blocks the sandbox T3's browser runs in". After the remote
service is installed, run P3's own setup once as root:

```sh
T3=$(ls -d ~/.t3/p3-server/versions/*/node_modules/t3/dist/bin.mjs | sort -V | tail -1)
node "$T3" browser setup --base-dir "$HOME/.t3"            # dry run: says what it would change
sudo -n env "PATH=$PATH" node "$T3" browser setup --base-dir "$HOME/.t3"
node "$T3" browser setup --base-dir "$HOME/.t3"            # prints "This host is ready for T3's browser."
```

It writes one AppArmor profile, `/etc/apparmor.d/t3-chrome-headless-shell`,
scoped to that browser binary (`userns` only), loads it with `apparmor_parser`,
and apt-installs any missing browser libraries and fonts. It does **not**
change the host-wide userns restriction (the sysctl stays `1`). Re-run it if a
P3 update ever reports the error again. Verify with `sudo aa-status | grep
t3-chrome` and by previewing a one-line page with `html_preview` from a thread.

## Copper browser (optional)

Agents on the box can drive a real, signed-in Copper browser through the
`copper` MCP, viewable over VNC from the Mac. Copper is not Mac-only. Setup is
one script, `sh integrations/copper-view/setup.sh`; the recipe and the
human-only sign-in steps are in [copper-view.md](copper-view.md).

## Repository and workspace policy

Use Git to seed source repositories on the execution host:

```sh
mkdir -p ~/github
cd ~/github
# Authenticate gh first, then clone only the repository required for the work.
```

Do not synchronize all of a developer's `~/github` directory. It commonly
contains many unrelated repositories, dirty worktrees, `.git` object stores,
virtual environments, dependency trees, and build outputs. Recreate generated
content on the execution host.

A narrow two-way synchronization pilot can be appropriate for a copied,
non-Git notes subtree after a backup and conflict test. Exclude at least:

- `.git/`, worktree metadata, and repository-specific runtime state;
- `.env` and `.env.*` files;
- `.t3/`, `.pi/`, `.mcp-auth/`, sockets, and databases;
- `node_modules/`, virtual environments, caches, and build outputs; and
- editor/Obsidian workspace state.

For Devbox-managed portable roots, follow the profile and root-class contracts
in [the quickstart](QUICKSTART.md) rather than creating an ad hoc global
Mutagen session.

## Validation and optional Devbox pairing

For P3, prove these facts after adding the remote environment:

```sh
ssh <verified-host> 'sh -lc "node --version && npm --version && phi --version"'
```

For a Devbox profile, use the normal read-only acceptance gate before pairing:

```sh
devbox preflight --profile <profile-id> --json
devbox pair --json
devbox status --json
```

Preflight must report `status: "ready"` with no blockers. It validates the
endpoint, pinned host key, supported Ubuntu version, noninteractive sudo, user
systemd/linger, required tools, capacity, and path safety. See
[the operator guide](devbox.md), [the interoperability contract](INTEROP.md),
and [recovery guidance](devbox-recovery.md) for the runtime-specific details.

## Automation contract

An eventual `devbox` Ansible role or cloud-init module must implement this guide
rather than becoming a competing source of truth. Its inputs should include:

- target account and approved sudo policy;
- pinned SSH fingerprint and connection method;
- supported Node/Phi release versions and checksum source;
- Tailscale ownership, identity, enrollment, and rollback policy; and
- explicitly selected repositories or portable workspace roots.

Its postconditions should be the validation commands in this document plus a
successful P3 remote smoke test or `devbox preflight` result. It must never
transfer credentials, global agent state, or generated dependencies as part of
host provisioning.
