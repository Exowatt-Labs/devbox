#!/usr/bin/env bash
# The Roadrunner release (.woodpecker/release.yaml). Runs on any Linux x64/arm64 box:
#   bash config/scripts/release.sh build vX.Y.Z    # dist/publish: 4 archives, devbox-install.sh, SHA256SUMS
#   GH_TOKEN=... bash config/scripts/release.sh publish vX.Y.Z
# Tools are pinned by version + sha256 and kept under dist/tools; nothing is installed system-wide.
set -euo pipefail

NODE_VERSION=24.22.2     # the same Node as NODE_VERSION in build-sea.mjs
RCODESIGN_VERSION=0.29.0 # apple-codesign: ad-hoc signs the darwin executables on Linux
GH_VERSION=2.103.3

usage='usage: release.sh build|publish vX.Y.Z'
cmd=${1:?$usage}
tag=${2:?$usage}
cd "$(dirname "$0")/../.."
tools="$PWD/dist/tools"
mkdir -p "$tools"
# Keep corepack, pnpm's store and caches in the checkout, not in the agent's home.
export XDG_CACHE_HOME="$tools/cache" XDG_DATA_HOME="$tools/data" XDG_STATE_HOME="$tools/state"

case "$(uname -m)" in
  x86_64)
    arch=x64 rcs_arch=x86_64 gh_arch=amd64
    node_sha=361718c444e49af2ca5a110c83ba6a8901143f23ab285ebbef0341f391f482a9
    rcs_sha=dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002
    gh_sha=4c806978ffce1cec70853302a56d70ac6da4f19bae7adca4e1a8ab00633dd91d
    ;;
  aarch64)
    arch=arm64 rcs_arch=aarch64 gh_arch=arm64
    node_sha=95c264150aceb7f3437a29fd6984924f5f8d1511ea3cbd6c508b83f6c555dae2
    rcs_sha=4af92c87ddf52f5f2d1258a3b4e56c7dcb8f1b2468df744976c5f139e031961f
    gh_sha=ee32df2323c8847f5fac6cb6b4b69ca75828e9329a8f22f677021f7b3306ce63
    ;;
  *) echo "release.sh: unsupported machine $(uname -m)" >&2; exit 1 ;;
esac

# unpack <url> <sha256>: download into dist/tools, check the sha256, extract there.
unpack() {
  local file="$tools/${1##*/}"
  [ -f "$file" ] || curl -fsSL --retry 3 -o "$file" "$1"
  echo "$2  $file" | sha256sum -c --quiet -
  tar -xzf "$file" -C "$tools"
}

build() {
  local node=node-v$NODE_VERSION-linux-$arch
  local rcs=apple-codesign-$RCODESIGN_VERSION-$rcs_arch-unknown-linux-musl
  unpack "https://nodejs.org/dist/v$NODE_VERSION/$node.tar.gz" "$node_sha"
  unpack "https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F$RCODESIGN_VERSION/$rcs.tar.gz" "$rcs_sha"
  export PATH="$tools/$node/bin:$tools/$rcs:$PATH"

  node config/scripts/check-release-tag.mjs "$tag"
  # pnpm at package.json's packageManager version (sha512-pinned there).
  COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm install --frozen-lockfile

  rm -rf dist/release dist/publish
  mkdir -p dist/publish
  for target in darwin-arm64 darwin-x64 linux-x64 linux-arm64; do
    node config/scripts/build-sea.mjs --target "$target"
    node config/scripts/package-release-asset.mjs "$target"
    cp "dist/release/devbox-$target.tar.gz" dist/publish/
  done
  cp scripts/devbox-install.sh dist/publish/
  node config/scripts/write-checksums.mjs dist/publish
  cat dist/publish/SHA256SUMS
}

publish() {
  : "${GH_TOKEN:?GH_TOKEN must be set}"
  local gh=gh_${GH_VERSION}_linux_$gh_arch
  unpack "https://github.com/cli/cli/releases/download/v$GH_VERSION/$gh.tar.gz" "$gh_sha"
  GH_CONFIG_DIR="$tools/gh-config" GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1 \
    "$tools/$gh/bin/gh" release create "$tag" dist/publish/* \
    --repo Exowatt-Labs/devbox --verify-tag --title "Devbox $tag" --generate-notes
}

case "$cmd" in
  build) build ;;
  publish) publish ;;
  *) echo "$usage" >&2; exit 1 ;;
esac
