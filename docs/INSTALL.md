# Install Devbox

> First-time local + remote setup: [AGENT-SETUP.md](../AGENT-SETUP.md).

Devbox releases are published as private GitHub Releases in
`Exowatt-Labs/devbox`. Authenticate before downloading:

```sh
gh auth login
```

## Installer one-liner

With `gh` authenticated, install the latest release for the current macOS or Linux
architecture:

```sh
gh release download --repo Exowatt-Labs/devbox --pattern devbox-install.sh --output - | sh
```

Without GitHub CLI, use an authenticated GitHub browser/API client to download the
private `devbox-install.sh` release asset and save it as `./devbox-install.sh`. A bare
private-release URL, including one sent with a token header, returns 404. Then run the
downloaded installer with an explicit release-read token:

```sh
export GH_TOKEN='<release-read-token>'
sh ./devbox-install.sh
```

To install a specific tag, include the tag before the flags and pass it to the
installer:

```sh
gh release download vX.Y.Z --repo Exowatt-Labs/devbox --pattern devbox-install.sh --output - | DEVBOX_VERSION=vX.Y.Z sh
```

Set `DEVBOX_INSTALL_DIR=/path/to/bin` to choose the destination. The default
destination is `$HOME/.local/bin`. The installer also creates or updates
`$HOME/.local/bin/db` as a symlink to `devbox`. It never overwrites a regular file or a
symlink pointing at a different target; those cases emit a warning and leave `db`
untouched. Exception: when `$INSTALL_DIR/devbox` is another tool (a script, e.g. the
devboxes.apps.exowatt.com CLI that serves `ssh devbox`), the installer leaves it alone
and installs this binary as a real `$INSTALL_DIR/db` file instead (replacing a stale
`db -> devbox` symlink), printing a note. A `db` left by the pre-release arm64 stopgap
(a wrapper script containing `Stopgap until a linux-arm64 Devbox release exists`) is
recognised by that exact marker and replaced; any other regular `db` file is still kept.

## Upgrade

To upgrade an existing installation, authenticate the private GitHub release request
and run the latest-release installer. This is intentionally one command and follows the
latest published tag (`v0.2.17` at the time of the upcoming `v0.3.0` cut):

```sh
gh release download --repo Exowatt-Labs/devbox --pattern devbox-install.sh --output - | sh
```

The installer obtains the bearer token from `gh auth token`, verifies the downloaded
archive against `SHA256SUMS`, and refreshes the `db` symlink when it already points to
Devbox. Verify both names after the upgrade:

```sh
devbox --version
db --version
```

Both commands must report the same version. For the first local/remote setup after
installation, follow the literal [agent setup runbook](../AGENT-SETUP.md). If GitHub CLI is
not available, use an authenticated GitHub browser/API client to download the private
`devbox-install.sh` release asset and save it as `./devbox-install.sh`. A bare
private-release URL, including one sent with a token header, returns 404:

```sh
export GH_TOKEN='<release-read-token>'
sh ./devbox-install.sh
```

## Human output

Non-JSON output is designed for people at the terminal: it has semantic titles and
status lines, aligned key/value sections, and adaptive whitespace tables. Tables use
the terminal width, remove low-priority optional columns before narrowing required
columns, and truncate long cells at the remaining width. JSON output is stable and
never contains ANSI escape sequences. In automatic mode colour is used only for a
TTY; the presence of `NO_COLOR` (including an empty value) or `TERM=dumb` disables
colour, and dumb/non-UTF-8 environments use ASCII status symbols. `FORCE_COLOR=1`
can explicitly enable colour; `FORCE_COLOR=0`, `false`, or `no` disables it.

## Manual verification

Download the archive and checksum manifest for your target from the private release,
then verify before extraction:

```sh
TARGET=darwin-arm64 # darwin-arm64, darwin-x64, linux-x64, or linux-arm64
TAG=v0.2.17 # latest published tag; the next cut is v0.3.0
mkdir -p /tmp/devbox-install
cd /tmp/devbox-install
gh release download "$TAG" --repo Exowatt-Labs/devbox \
  --pattern "devbox-$TARGET.tar.gz" --output "devbox-$TARGET.tar.gz"
gh release download "$TAG" --repo Exowatt-Labs/devbox \
  --pattern SHA256SUMS --output SHA256SUMS

grep "  devbox-$TARGET.tar.gz$" SHA256SUMS
shasum -a 256 "devbox-$TARGET.tar.gz" # use sha256sum when shasum is unavailable
```

Compare the computed digest with the matching line in `SHA256SUMS`. Only after the
values match, extract the archive and verify the executable:

```sh
mkdir -p "$HOME/.local/bin"
tar -xzf "devbox-$TARGET.tar.gz" -C "$HOME/.local/bin" devbox
chmod +x "$HOME/.local/bin/devbox"
"$HOME/.local/bin/devbox" --version
```

Installing the executable is the opt-in. All profile, sync, job, SSH, and shell
commands operate with zero required environment variables. The repository has no shell
installer-test harness; manually verify the alias behavior in an isolated directory by
installing once, checking `test -L "$DEVBOX_INSTALL_DIR/db"` and
`readlink "$DEVBOX_INSTALL_DIR/db"`, then repeating with a regular `db` file and a
symlink to another executable to confirm both are preserved with a warning.

On first use Devbox resolves
and, when needed, downloads Mutagen v0.18.1 into its managed cache, verifying the
official asset against a pinned SHA-256. `DEVBOX_MUTAGEN_BINARY` remains available only
as an optional absolute-path override.
