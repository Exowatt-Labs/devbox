#!/bin/sh
# copper-view: run the real Linux Copper browser on a devbox in a persistent,
# VNC-viewable X session, driven by agents through `copper --mcp-stdio`.
#
# Idempotent. Safe to re-run (it is also the upgrade path for the unit files).
# Never prints a secret. Recipe and rationale: docs/copper-view.md.
#
#   sh integrations/copper-view/setup.sh            # install + start
#   COPPER_VIEW_IP=100.x.y.z sh .../setup.sh        # bind VNC to this IP
#   COPPER_VIEW_SKIP_MCP=1 sh .../setup.sh          # leave ~/.pi/agent/mcp.json alone
#   COPPER_VIEW_APP= sh .../setup.sh                # no one-click Connect (password prompt only)
set -eu

say() { printf 'copper-view: %s\n' "$*" >&2; }
die() { say "error: $*"; exit 1; }

[ "$(id -u)" != 0 ] || die "run as your own user, not root (it uses sudo where needed)"
command -v sudo >/dev/null 2>&1 || die "needs sudo"

CFG="$HOME/.config/copper-view"
UNITS="$HOME/.config/systemd/user"
# One fixed data dir: the units and the MCP entry pin XDG_DATA_HOME to match.
DATA="$HOME/.local/share/copper"
XAUTH="$CFG/Xauthority"
# The browser viewer (connect.py) and its page, copied from this directory.
SHARE="$HOME/.local/share/copper-view"
HERE=$(cd "$(dirname "$0")" && pwd)
# The devboxes app signs one-click Connect tokens; the viewer pins its public key.
APP="${COPPER_VIEW_APP-https://devboxes.apps.exowatt.com}"

# --- 1. The VNC bind address: the tailnet IP, never 0.0.0.0 ------------------
IP="${COPPER_VIEW_IP:-}"
if [ -z "$IP" ] && command -v tailscale >/dev/null 2>&1; then
	IP=$(tailscale ip -4 2>/dev/null | head -n1 || true)
fi
[ -n "$IP" ] || die "no tailscale IPv4 found; set COPPER_VIEW_IP=<tailnet IP> (never 0.0.0.0: macOS Screen Sharing only does 8-char VncAuth)"
case "$IP" in 0.0.0.0|'*'|::) die "refusing to bind VNC to $IP" ;; esac

# --- 2. Packages -------------------------------------------------------------
if ! command -v copper >/dev/null 2>&1; then
	say "installing Copper (.deb, WebKitGTK 6, GTK4, AppArmor userns profile)"
	inst=$(mktemp)
	curl -fsSL -o "$inst" https://github.com/copper-browser/copper-linux/releases/latest/download/install.sh ||
		die "could not download the Copper installer"
	sh "$inst" || die "the Copper installer failed"
	rm -f "$inst"
	command -v copper >/dev/null 2>&1 || die "copper is still not on PATH after installing"
fi
need=""
for p in tigervnc-standalone-server tigervnc-tools openbox x11-xserver-utils x11-utils wmctrl xauth gnome-keyring novnc websockify python3-cryptography jq; do
	dpkg-query -W -f='${db:Status-Abbrev}' "$p" 2>/dev/null | grep -q '^ii' || need="$need $p"
done
if [ -n "$need" ]; then
	say "apt install:$need"
	# shellcheck disable=SC2086
	sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends $need >/dev/null
fi
loginctl show-user "$USER" -p Linger 2>/dev/null | grep -q 'Linger=yes' || sudo loginctl enable-linger "$USER"

# The browser viewer only accepts WebSockets from its own page, under the names
# people open it by: the tailnet IP, the MagicDNS short name and the full name.
ORIGINS="http://$IP:6080"
if command -v tailscale >/dev/null 2>&1 && command -v jq >/dev/null 2>&1; then
	for n in $(tailscale status --self --json 2>/dev/null | jq -r '.Self.HostName // empty, (.Self.DNSName // "" | rtrimstr(".")) | select(. != "")' | sort -u); do
		ORIGINS="$ORIGINS http://$n:6080"
	done
fi
case "$ORIGINS" in *[!A-Za-z0-9.:/\ -]*) die "unexpected characters in the viewer origins: $ORIGINS" ;; esac

# --- 3. Secrets: generated once, chmod 600, never printed --------------------
umask 077
mkdir -p "$CFG" "$UNITS"
chmod 700 "$CFG"
rand() { head -c 256 /dev/urandom | tr -dc 'A-Za-z0-9' | head -c "$1"; }
if [ ! -s "$CFG/vncpasswd.txt" ]; then
	# 8 characters: classic VncAuth (all macOS Screen Sharing speaks) ignores the rest.
	rand 8 >"$CFG/vncpasswd.txt"
	say "generated a VNC password in $CFG/vncpasswd.txt"
fi
vncpasswd -f <"$CFG/vncpasswd.txt" >"$CFG/vncpasswd"
if [ ! -s "$CFG/keyring-pass" ]; then
	# An existing login keyring has its own password; a new random one would not unlock it.
	if [ -e "${XDG_DATA_HOME:-$HOME/.local/share}/keyrings/login.keyring" ]; then
		die "a login keyring already exists; write its password to $CFG/keyring-pass (chmod 600) and re-run"
	fi
	rand 32 >"$CFG/keyring-pass"
fi
chmod 600 "$CFG/vncpasswd.txt" "$CFG/vncpasswd" "$CFG/keyring-pass"

# --- 3b. The browser viewer: noVNC + one-click Connect (connect.py) -----------
mkdir -p "$SHARE"
for f in connect.py connect.html connect.js; do
	[ -f "$HERE/$f" ] || die "missing $HERE/$f (run this script from a checkout of Exowatt-Labs/devbox)"
	install -m 644 "$HERE/$f" "$SHARE/$f"
done
KEY_URL="" NO_CONNECT=""
if [ -z "$APP" ]; then
	# Password prompt only: no pinned key, and the viewer refuses Connect tokens outright.
	rm -f "$CFG/app-key.pub" "$CFG/connect-used.json"
	NO_CONNECT=--no-connect
else
	KEY_URL="$APP/cli/screen-key"
	if key=$(curl -fsS -m 10 "$KEY_URL" 2>/dev/null) && printf '%s\n' "$key" | grep -Eq '^ed25519 [A-Za-z0-9+/=]{40,}$'; then
		printf '%s\n' "$key" >"$CFG/app-key.pub"
		chmod 600 "$CFG/app-key.pub"
	else
		say "warning: could not fetch $KEY_URL; Connect starts working once the viewer can (it retries)"
	fi
fi

# --- 4. openbox with no global keybindings (every key reaches Copper) --------
cat >"$CFG/openbox-rc.xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!-- copper-view: no global keybindings, so every key reaches Copper.
     No bare-Left "Frame" binding: Frame bindings grab clicks without replaying
     them to the client, so VNC clicks would never reach Copper (hover still works). -->
<openbox_config xmlns="http://openbox.org/3.4/rc">
  <focus><focusNew>yes</focusNew><followMouse>no</followMouse></focus>
  <placement><policy>Smart</policy></placement>
  <desktops><number>1</number></desktops>
  <keyboard></keyboard>
  <mouse><dragThreshold>8</dragThreshold><doubleClickTime>200</doubleClickTime>
    <context name="Titlebar">
      <mousebind button="Left" action="Drag"><action name="Move"/></mousebind>
      <mousebind button="Left" action="DoubleClick"><action name="ToggleMaximize"/></mousebind>
    </context>
    <context name="Client">
      <mousebind button="Left" action="Press"><action name="Focus"/><action name="Raise"/></mousebind>
    </context>
  </mouse>
  <applications><application class="*"><maximized>yes</maximized><decor>no</decor></application></applications>
</openbox_config>
EOF

# --- 5. systemd user units under copper-view.target --------------------------
cat >"$UNITS/copper-view.target" <<'EOF'
[Unit]
Description=Copper view: persistent X session (Xvnc :20) running the real Copper profile
Wants=copper-view-xvnc.service copper-view-novnc.service copper-view-keyring.service copper-view-wm.service copper-view-copper.service

[Install]
WantedBy=default.target
EOF

cat >"$UNITS/copper-view-xvnc.service" <<'EOF'
[Unit]
Description=Copper view: Xvnc :20 on the tailnet IP only
PartOf=copper-view.target

[Service]
Type=simple
# The user manager can't order after tailscaled; wait for the tailnet address instead.
ExecStartPre=/bin/sh -c 'for i in $(seq 180); do ip -4 -o addr show | grep -qw "@IP@" && exit 0; sleep 1; done; echo "@IP@ never appeared" >&2; exit 1'
# A fresh MIT cookie every start.
ExecStartPre=/bin/sh -c 'rm -f %h/.config/copper-view/Xauthority; touch %h/.config/copper-view/Xauthority; chmod 600 %h/.config/copper-view/Xauthority; xauth -f %h/.config/copper-view/Xauthority add :20 MIT-MAGIC-COOKIE-1 $(od -An -N16 -tx1 /dev/urandom | tr -d " \\n")'
# Every browser viewer reaches Xvnc through one unix socket, so they share one blacklist entry, and
# Xvnc counts any connection that doesn't finish auth (an abandoned password prompt) as a strike.
# The default (5 strikes, 10 s) locks the viewer out for everyone; 20 / 2 s still doubles the block on
# every further strike, so guessing the password stays impractical.
ExecStart=/usr/bin/Xvnc :20 -geometry 1920x1200 -depth 24 -rfbport 5900 -interface @IP@ -SecurityTypes VncAuth -rfbauth %h/.config/copper-view/vncpasswd -nolisten tcp -auth %h/.config/copper-view/Xauthority -AlwaysShared -rfbunixpath %h/.config/copper-view/rfb.sock -rfbunixmode 384 -BlacklistThreshold 20 -BlacklistTimeout 2
ExecStartPost=/bin/sh -c 'for i in $(seq 50); do [ -S /tmp/.X11-unix/X20 ] && break; sleep 0.1; done'
# Without these two, xdg-desktop-portal-gtk stalls Copper's first window ~50 s.
ExecStartPost=/usr/bin/systemctl --user set-environment DISPLAY=:20 XAUTHORITY=%h/.config/copper-view/Xauthority GDK_BACKEND=x11
ExecStartPost=/usr/bin/dbus-update-activation-environment --systemd DISPLAY=:20 XAUTHORITY=%h/.config/copper-view/Xauthority GDK_BACKEND=x11
Restart=always
RestartSec=2

[Install]
WantedBy=copper-view.target
EOF
sed -i "s/@IP@/$IP/g" "$UNITS/copper-view-xvnc.service"

cat >"$UNITS/copper-view-novnc.service" <<'EOF'
[Unit]
Description=Copper view: noVNC browser viewer on the tailnet IP only
PartOf=copper-view.target
Wants=copper-view-xvnc.service
After=copper-view-xvnc.service

[Service]
Type=simple
# The user manager can't order after tailscaled; wait for the tailnet address instead.
ExecStartPre=/bin/sh -c 'for i in $(seq 180); do ip -4 -o addr show | grep -qw "@IP@" && exit 0; sleep 1; done; echo "@IP@ never appeared" >&2; exit 1'
# connect.py = websockify + one-click Connect. Unix target: every viewer session is not one
# source IP to Xvnc's failed-auth blacklist; Origin is checked so another web page can't
# script the socket; a Connect ticket from the devboxes app logs the viewer in for you.
ExecStart=/usr/bin/python3 %h/.local/share/copper-view/connect.py @IP@:6080 --web /usr/share/novnc --unix-target %h/.config/copper-view/rfb.sock --origins "@ORIGINS@" --password-file %h/.config/copper-view/vncpasswd.txt --key-file %h/.config/copper-view/app-key.pub --key-url "@KEY_URL@" @NO_CONNECT@
Restart=always
RestartSec=2

[Install]
WantedBy=copper-view.target
EOF
case "$KEY_URL" in *[!A-Za-z0-9.:/_-]*) die "unexpected characters in COPPER_VIEW_APP: $APP" ;; esac
sed -i "s/@IP@/$IP/g; s#@ORIGINS@#$ORIGINS#g; s#@KEY_URL@#$KEY_URL#g; s#@NO_CONNECT@#$NO_CONNECT#g" "$UNITS/copper-view-novnc.service"

cat >"$UNITS/copper-view-keyring.service" <<'EOF'
[Unit]
Description=Copper view: gnome-keyring Secret Service, unlocked from a local password file
PartOf=copper-view.target

[Service]
Type=dbus
BusName=org.freedesktop.secrets
StandardInput=file:%h/.config/copper-view/keyring-pass
ExecStart=/usr/bin/gnome-keyring-daemon --replace --foreground --components=secrets --unlock
Restart=always
RestartSec=2

[Install]
WantedBy=copper-view.target
EOF

cat >"$UNITS/copper-view-wm.service" <<'EOF'
[Unit]
Description=Copper view: openbox (no global keybindings)
PartOf=copper-view.target
# Wants, not Requires: if Xvnc's first start fails at boot, this unit must not be
# left failed; it just restarts until the display exists.
Wants=copper-view-xvnc.service
After=copper-view-xvnc.service

[Service]
Environment=DISPLAY=:20 XAUTHORITY=%h/.config/copper-view/Xauthority
ExecStartPre=/bin/sh -c 'until [ -S /tmp/.X11-unix/X20 ]; do sleep 1; done'
ExecStart=/usr/bin/openbox --config-file %h/.config/copper-view/openbox-rc.xml
Restart=always
RestartSec=2

[Install]
WantedBy=copper-view.target
EOF

cat >"$UNITS/copper-view-copper.service" <<'EOF'
[Unit]
Description=Copper view: Copper on :20 (real default profile; never set COPPER_WORLD here)
PartOf=copper-view.target
After=copper-view-xvnc.service copper-view-wm.service copper-view-keyring.service
Wants=copper-view-xvnc.service copper-view-wm.service copper-view-keyring.service

[Service]
Environment=DISPLAY=:20 XAUTHORITY=%h/.config/copper-view/Xauthority GDK_BACKEND=x11 XDG_DATA_HOME=%h/.local/share
UnsetEnvironment=COPPER_WORLD
ExecStartPre=/bin/sh -c 'until [ -S /tmp/.X11-unix/X20 ]; do sleep 1; done'
ExecStart=/usr/bin/copper
# GTK4 on X11 ignores openbox's maximize; force it.
ExecStartPost=-/bin/sh -c 'for i in $(seq 60); do wmctrl -x -r copper -b add,maximized_vert,maximized_horz 2>/dev/null && exit 0; sleep 1; done'
Restart=always
RestartSec=3

[Install]
WantedBy=copper-view.target
EOF

# --- 6. Pre-enable the agent server (= Settings > Agents > "Let agents drive
#        this window", plus Jev mode) so the human doesn't have to. -----------
systemctl --user daemon-reload
systemctl --user stop copper-view-copper.service 2>/dev/null || true
# A Copper started by hand (or another unit) would fight this one over the real profile.
# (`copper --mcp-stdio` pipes held by agent sessions are clients, not browsers.)
others=$(pgrep -u "$(id -u)" -a -x copper 2>/dev/null | grep -v -- '--mcp-stdio' | cut -d' ' -f1 | tr '\n' ' ' || true)
[ -z "$others" ] || die "a Copper is already running outside copper-view (pids: $others); quit it, then re-run"
mkdir -p "$DATA"; chmod 700 "$DATA"
python3 - "$DATA/agent.json" <<'EOF'
import json, os, sys
p = sys.argv[1]
d = json.load(open(p)) if os.path.exists(p) else {}
d.update(enabled=True, jev=True)          # token/port: Copper mints/keeps them
fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w") as f: json.dump(d, f, indent=2)
EOF

systemctl --user enable copper-view.target copper-view-xvnc.service copper-view-novnc.service copper-view-keyring.service \
	copper-view-wm.service copper-view-copper.service >/dev/null 2>&1
systemctl --user restart copper-view.target

# --- 7. phi MCP entry (merge; other servers untouched) -----------------------
MCP="$HOME/.pi/agent/mcp.json"
if [ "${COPPER_VIEW_SKIP_MCP:-}" != 1 ]; then
	mkdir -p "$(dirname "$MCP")"
	if [ -f "$MCP" ]; then cp -p "$MCP" "$MCP.bak-copper-view"; else printf '{"mcpServers": {}}\n' >"$MCP"; fi
	python3 - "$MCP" "$XAUTH" <<'EOF'
import json, os, sys
p, xauth = sys.argv[1], sys.argv[2]
d = json.load(open(p))
old = d.setdefault("mcpServers", {}).get("copper", {})
new = {"type": "stdio", "command": "/usr/bin/copper", "args": ["--mcp-stdio"],
       "env": {"DISPLAY": ":20", "XAUTHORITY": xauth, "GDK_BACKEND": "x11",
               "XDG_DATA_HOME": os.path.expanduser("~/.local/share")}}
for k in ("toolMode", "eagerTools"):          # keep the user's tool-loading choices
    if k in old: new[k] = old[k]
d["mcpServers"]["copper"] = new
fd = os.open(p + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w") as f: f.write(json.dumps(d, indent=2) + "\n")
os.replace(p + ".tmp", p)
EOF
	say "phi: mcp.json 'copper' -> stdio (backup: $MCP.bak-copper-view)"
fi
if command -v claude >/dev/null 2>&1 && ! claude mcp get copper >/dev/null 2>&1; then
	claude mcp add -s user copper -e DISPLAY=:20 -e "XAUTHORITY=$XAUTH" -e GDK_BACKEND=x11 -e "XDG_DATA_HOME=$HOME/.local/share" -- /usr/bin/copper --mcp-stdio >/dev/null
	say "Claude Code: added user-scope 'copper' MCP"
fi

# --- 8. Verify ---------------------------------------------------------------
export DISPLAY=:20 XAUTHORITY="$XAUTH" XDG_DATA_HOME="$HOME/.local/share"
i=0; until copper health >/dev/null 2>&1; do i=$((i + 1)); [ $i -lt 120 ] || die "copper health never passed (journalctl --user -u copper-view-copper)"; sleep 0.5; done
copper health >&2
ss -ltn "sport = :5900" | grep -q "$IP:5900" || die "Xvnc is not listening on $IP:5900"
i=0
while :; do
	listeners=$(ss -H -ltn "sport = :6080" | awk '{print $4}')
	[ "$listeners" = "$IP:6080" ] && break
	[ -z "$listeners" ] || die "noVNC is not listening only on $IP:6080 (found: $listeners)"
	i=$((i + 1))
	[ "$i" -lt 120 ] || die "noVNC is not listening on $IP:6080 (found: none)"
	sleep 0.5
done
locked=$(busctl --user get-property org.freedesktop.secrets /org/freedesktop/secrets/aliases/default \
	org.freedesktop.Secret.Collection Locked 2>/dev/null || echo "b unknown")
[ "$locked" = "b false" ] || say "warning: the default keyring is not unlocked ($locked); saved passwords won't work. Check $CFG/keyring-pass matches it."
say "ready. VNC: vnc://$IP:5900; browser: http://$IP:6080/vnc.html?autoconnect=1&resize=scale&reconnect=1"
[ -z "$APP" ] || say "one-click: $APP -> My devbox -> Shared screen -> Connect in browser (no password to type)"
say "VNC password: ssh <this box> 'cat ~/.config/copper-view/vncpasswd.txt'"
say "one-time, in the VNC window: Settings > Cloud (pair), sign in to Google SSO and other sites."
