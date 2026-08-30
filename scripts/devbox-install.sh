#!/bin/sh
set -eu

# Devbox releases are private. Authenticate gh first (`gh auth login`) or export
# GH_TOKEN with releases:read access before running this installer.

if [ -z "${HOME:-}" ]; then
  echo "devbox-install: HOME must be set" >&2
  exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "devbox-install: curl is required" >&2
  exit 1
fi
if ! command -v tar >/dev/null 2>&1; then
  echo "devbox-install: tar is required" >&2
  exit 1
fi

os=$(uname -s)
arch=$(uname -m)
case "$os:$arch" in
  Darwin:arm64|Darwin:aarch64)
    target=darwin-arm64
    ;;
  Darwin:x86_64|Darwin:amd64)
    target=darwin-x64
    ;;
  Linux:x86_64|Linux:amd64)
    target=linux-x64
    ;;
  Linux:arm64|Linux:aarch64)
    echo "devbox-install: Linux arm64 is not published; available target is linux-x64" >&2
    exit 1
    ;;
  *)
    echo "devbox-install: unsupported platform ${os} ${arch}" >&2
    exit 1
    ;;
esac

if [ -n "${DEVBOX_VERSION:-}" ]; then
  tag=$DEVBOX_VERSION
  release_base="https://github.com/Exowatt-Labs/devbox/releases/download/${tag}"
else
  tag=latest
  release_base="https://github.com/Exowatt-Labs/devbox/releases/latest/download"
fi

# A private GitHub release requires a bearer token. Prefer an explicit token,
# then use the token from the authenticated gh CLI when it is available.
gh_token=${GH_TOKEN:-}
if [ -z "$gh_token" ] && command -v gh >/dev/null 2>&1; then
  gh_token=$(gh auth token 2>/dev/null || true)
fi
if [ -z "$gh_token" ]; then
  echo "devbox-install: private release; run 'gh auth login' or set GH_TOKEN" >&2
fi

install_dir=${DEVBOX_INSTALL_DIR:-$HOME/.local/bin}
tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/devbox-install.XXXXXX")
trap 'rm -rf "$tmp_dir"' 0 HUP INT TERM

archive_name="devbox-${target}.tar.gz"
archive_path="$tmp_dir/$archive_name"
checksums_path="$tmp_dir/SHA256SUMS"

if [ -n "$gh_token" ]; then
  curl --fail --location --proto '=https' --tlsv1.2 --silent --show-error \
    --header "Authorization: Bearer $gh_token" \
    "$release_base/$archive_name" --output "$archive_path"
  curl --fail --location --proto '=https' --tlsv1.2 --silent --show-error \
    --header "Authorization: Bearer $gh_token" \
    "$release_base/SHA256SUMS" --output "$checksums_path"
else
  curl --fail --location --proto '=https' --tlsv1.2 --silent --show-error \
    "$release_base/$archive_name" --output "$archive_path"
  curl --fail --location --proto '=https' --tlsv1.2 --silent --show-error \
    "$release_base/SHA256SUMS" --output "$checksums_path"
fi

expected=$(awk -v filename="$archive_name" '$2 == filename { print $1; exit }' "$checksums_path")
if [ -z "$expected" ]; then
  echo "devbox-install: SHA256SUMS has no entry for $archive_name" >&2
  exit 1
fi

if command -v shasum >/dev/null 2>&1; then
  actual=$(shasum -a 256 "$archive_path" | awk '{ print $1 }')
elif command -v sha256sum >/dev/null 2>&1; then
  actual=$(sha256sum "$archive_path" | awk '{ print $1 }')
else
  echo "devbox-install: shasum or sha256sum is required for verification" >&2
  exit 1
fi

if [ "$actual" != "$expected" ]; then
  echo "devbox-install: checksum mismatch for $archive_name" >&2
  exit 1
fi

mkdir -p "$install_dir"
tar -xzf "$archive_path" -C "$install_dir" devbox
chmod +x "$install_dir/devbox"

echo "Installed Devbox ($target, $tag) to $install_dir/devbox"
case ":${PATH}:" in
  *":${install_dir}:"*)
    ;;
  *)
    echo "Add $install_dir to PATH, for example:"
    echo "  export PATH=\"$install_dir:\$PATH\""
    ;;
esac
