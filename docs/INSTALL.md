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

## Manual verification

Download the archive and checksum manifest for your target from the private release,
then verify before extraction:

```sh
TARGET=darwin-arm64 # darwin-arm64, darwin-x64, or linux-x64
TAG=v0.1.0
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
