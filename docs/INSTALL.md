# Install Devbox

Devbox releases are published as private GitHub Releases in
`Exowatt-Labs/devbox`. Authenticate before downloading:

```sh
gh auth login
```

## Installer one-liner

With `gh` authenticated, install the latest release for the current macOS or Linux
architecture:

```sh
curl --fail --location --proto '=https' --tlsv1.2 https://github.com/Exowatt-Labs/devbox/releases/latest/download/devbox-install.sh | sh
```

The installer also accepts a release-read token in `GH_TOKEN` and sends it as an
`Authorization: Bearer` header. To pass an explicit token to the piped shell:

```sh
export GH_TOKEN='<release-read-token>'
curl --fail --location --proto '=https' --tlsv1.2 https://github.com/Exowatt-Labs/devbox/releases/latest/download/devbox-install.sh | sh
```

Set `DEVBOX_VERSION=vX.Y.Z` to install a specific tag, or
`DEVBOX_INSTALL_DIR=/path/to/bin` to choose the destination. The default destination is `$HOME/.local/bin`. The installer also creates or updates
`$HOME/.local/bin/db` as a symlink to `devbox`. It never overwrites a regular file or a
symlink pointing at a different target; those cases emit a warning and leave `db`
untouched.

## Upgrade

To upgrade an existing installation, authenticate the private GitHub release request
and run the latest-release installer. This is intentionally one command and always
follows the latest published tag (v0.2.6 at the time of the v0.2.7 cut):

```sh
gh auth status >/dev/null 2>&1 && curl --fail --location --proto '=https' --tlsv1.2 https://github.com/Exowatt-Labs/devbox/releases/latest/download/devbox-install.sh | sh
```

The installer obtains the bearer token from `gh auth token`, verifies the downloaded
archive against `SHA256SUMS`, and refreshes the `db` symlink when it already points to
Devbox. Verify both names after the upgrade:

```sh
devbox --version
db --version
```

Both commands must report the same version. If GitHub CLI is not available, export
`GH_TOKEN` with permission to read `Exowatt-Labs/devbox` releases and run the installer
without the `gh auth status` guard:

```sh
export GH_TOKEN='<release-read-token>'
curl --fail --location --proto '=https' --tlsv1.2 https://github.com/Exowatt-Labs/devbox/releases/latest/download/devbox-install.sh | sh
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
TARGET=darwin-arm64 # darwin-arm64, darwin-x64, or linux-x64
TAG=v0.2.6 # latest published tag at the time of the v0.2.7 cut
mkdir -p /tmp/devbox-install
cd /tmp/devbox-install
curl --fail --location --proto '=https' --tlsv1.2 \
  "https://github.com/Exowatt-Labs/devbox/releases/download/$TAG/devbox-$TARGET.tar.gz" \
  --output "devbox-$TARGET.tar.gz"
curl --fail --location --proto '=https' --tlsv1.2 \
  "https://github.com/Exowatt-Labs/devbox/releases/download/$TAG/SHA256SUMS" \
  --output SHA256SUMS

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
