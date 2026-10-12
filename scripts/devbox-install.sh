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

# Map `uname -s` / `uname -m` to a release target (printed on stdout).
devbox_target() {
  case "$1:$2" in
    Darwin:arm64|Darwin:aarch64) echo darwin-arm64 ;;
    Darwin:x86_64|Darwin:amd64) echo darwin-x64 ;;
    Linux:x86_64|Linux:amd64) echo linux-x64 ;;
    Linux:arm64|Linux:aarch64) echo linux-arm64 ;;
    *) return 1 ;;
  esac
}

os=$(uname -s)
arch=$(uname -m)
if ! target=$(devbox_target "$os" "$arch"); then
  echo "devbox-install: unsupported platform ${os} ${arch} (targets: darwin-arm64, darwin-x64, linux-x64, linux-arm64)" >&2
  exit 1
fi

repo="Exowatt-Labs/devbox"
if [ -n "${DEVBOX_VERSION:-}" ]; then
  tag=$DEVBOX_VERSION
  release_base="https://github.com/${repo}/releases/download/${tag}"
  api_release_url="https://api.github.com/repos/${repo}/releases/tags/${tag}"
else
  tag=latest
  release_base="https://github.com/${repo}/releases/latest/download"
  api_release_url="https://api.github.com/repos/${repo}/releases/latest"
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
  # Private repo: the browser download URL rejects token auth, so resolve
  # asset ids through the GitHub API and download with Accept: octet-stream.
  # curl drops the Authorization header on the cross-host redirect to storage.
  release_json=$(curl --fail --proto '=https' --tlsv1.2 --silent --show-error \
    --header "Authorization: Bearer $gh_token" \
    --header "Accept: application/vnd.github+json" \
    "$api_release_url")
  asset_api_url() {
    # The API returns pretty-printed JSON; strip whitespace before scanning.
    # Asset names and URLs never contain spaces, so this is lossless here.
    printf '%s\n' "$release_json" | tr -d ' \n\t' | tr '{' '\n' |
      grep "\"name\":\"$1\"" |
      sed -n 's/.*"url":"\([^"]*\/releases\/assets\/[0-9]*\)".*/\1/p' | head -1
  }
  fetch_asset() {
    asset_url=$(asset_api_url "$1")
    if [ -z "$asset_url" ]; then
      echo "devbox-install: release $tag has no asset named $1" >&2
      exit 1
    fi
    curl --fail --location --proto '=https' --tlsv1.2 --silent --show-error \
      --header "Authorization: Bearer $gh_token" \
      --header "Accept: application/octet-stream" \
      "$asset_url" --output "$2"
  }
  fetch_asset "$archive_name" "$archive_path"
  fetch_asset "SHA256SUMS" "$checksums_path"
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
tar -xzf "$archive_path" -C "$tmp_dir" devbox
chmod +x "$tmp_dir/devbox"

# A script (or a file naming devboxes.apps.exowatt.com) at $install_dir/devbox is
# another tool — the AWS devboxes CLI (`ssh devbox`, `devbox proxy`). Never
# clobber it: install this binary as a real `db` file and leave `devbox` alone.
is_foreign_devbox() {
  [ -f "$1" ] || return 1
  [ "$(head -c 2 "$1" 2>/dev/null)" = '#!' ] && return 0
  grep -q 'devboxes.apps.exowatt.com' "$1" 2>/dev/null
}

# The pre-release stopgap wrapper (`exec node …/db.mjs`) left on arm64 boxes before
# a linux-arm64 release existed. Recognise exactly its marker so it is replaced.
stopgap_marker='Stopgap until a linux-arm64 Devbox release exists'
is_stopgap_db() {
  [ -f "$1" ] && [ ! -L "$1" ] && grep -qF "$stopgap_marker" "$1" 2>/dev/null
}

# Atomic replace: copy beside the target, then rename over it.
install_file() {
  cp "$tmp_dir/devbox" "$1.devbox-install.$$"
  chmod 755 "$1.devbox-install.$$"
  mv -f "$1.devbox-install.$$" "$1"
}

db_path="$install_dir/db"
if is_foreign_devbox "$install_dir/devbox"; then
  # A db symlink (an older Devbox install's `db -> devbox`) is replaced by the real file.
  if [ ! -L "$db_path" ] && ! is_stopgap_db "$db_path" && is_foreign_devbox "$db_path"; then
    echo "devbox-install: both $install_dir/devbox and $db_path belong to another tool; not installing" >&2
    exit 1
  fi
  install_file "$db_path"
  installed_path=$db_path
  echo "devbox-install: note: $install_dir/devbox is another tool (the devboxes.apps.exowatt.com CLI); left it alone and installed this release as $db_path — use 'db'" >&2
else
  install_file "$install_dir/devbox"
  installed_path="$install_dir/devbox"
  if [ ! -e "$db_path" ] && [ ! -L "$db_path" ]; then
    ln -s devbox "$db_path"
  elif [ -L "$db_path" ]; then
    db_target=$(readlink "$db_path" 2>/dev/null || true)
    case "$db_target" in
      devbox|./devbox|"$install_dir/devbox")
        ln -sfn devbox "$db_path"
        ;;
      *)
        echo "devbox-install: warning: leaving existing db at $db_path (not a devbox symlink)" >&2
        ;;
    esac
  elif is_stopgap_db "$db_path"; then
    rm -f "$db_path"
    ln -s devbox "$db_path"
    echo "devbox-install: replaced the stopgap db wrapper at $db_path with a db -> devbox symlink" >&2
  else
    echo "devbox-install: warning: leaving existing db at $db_path (not a symlink)" >&2
  fi
fi

echo "Installed Devbox ($target, $tag) to $installed_path"
case ":${PATH}:" in
  *":${install_dir}:"*)
    ;;
  *)
    echo "Add $install_dir to PATH, for example:"
    echo "  export PATH=\"$install_dir:\$PATH\""
    ;;
esac
